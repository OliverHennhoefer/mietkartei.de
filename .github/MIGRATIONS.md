# Database migrations

From 2 November 2026 on, every migration keeps the existing data: app.mietkartei.de, the self-hosted copies on Cloudflare and the Docker installations all upgrade their databases in place. This guide describes how to change the schema without losing data and how to recover when something goes wrong anyway.

## How migrations run

The schema lives in [`app/src/lib/server/db/schema.ts`](../app/src/lib/server/db/schema.ts). `npm run db:generate` in `app/` writes the difference as a new SQL file to `app/drizzle/` and records it in `app/drizzle/meta/_journal.json`. Both targets apply the same files:

- **Cloudflare (D1):** `wrangler d1 migrations apply DB --remote` in the deploy job (and in `npm run deploy` of a self-hosted copy) runs every file not yet listed in the database's `d1_migrations` table, by file name, before the new Worker goes live.
- **Node (Docker):** the app runs Drizzle's migrator when it opens the database. It records applied migrations in `__drizzle_migrations` by the journal timestamp and runs every migration newer than the last one applied, all in one transaction.

D1 always enforces foreign keys, and SQLite ignores `PRAGMA foreign_keys=OFF` inside a transaction. The `PRAGMA foreign_keys=OFF` lines that drizzle-kit writes therefore do nothing on either target.

## Rules

1. **Never change or delete a merged migration.** Deployed databases record it as applied and never run it again; a fix goes into a new migration. CI fails a pull request that changes or removes one.
2. **Only add.** New tables, new nullable columns or columns with a constant default, new indexes and data backfills are safe. The running Worker uses the new schema for a few seconds before the new code is live, so the old code must keep working with it.
3. **Remove in two steps (expand and contract).** To rename, retype or drop a column: add the new column and backfill it, release code that uses only the new column, and drop the old column in a later pull request. `ALTER TABLE … RENAME COLUMN` and `DROP COLUMN` work in place on both targets; `DROP COLUMN` needs the column's indexes dropped first.
4. **Rewrite every table rebuild drizzle-kit generates.** Changing a default, `NOT NULL`, a foreign key or a column type makes drizzle-kit create `__new_<table>`, copy the rows, `DROP TABLE` the old one and rename the copy. Dropping a table deletes its rows first. No foreign key has a delete action since `0068`, so that delete takes no rows of other tables along, but it leaves the rows pointing at the table without their parent, and the rename does not settle that: the migration fails on commit. Run `node scripts/rebuild-in-place.ts drizzle/<migration>.sql` in `app/` on the generated file. It copies the rows aside, drops the table, creates it under its own name and copies the rows back, which keeps every reference intact. The migration test fails until you do.
5. **Write data backfills in SQL in the migration**, not in app code at startup, so they run exactly once and in the same transaction as the schema change.

## Foreign keys and deletes

Before `0068`, most foreign keys deleted their rows along with the parent (`ON DELETE CASCADE`) or cleared the column (`SET NULL`). A rebuild of a parent table then deleted every row of its children, recursively; rebuilding `accounts` deleted everything. Since `0068`, no foreign key has a delete action, and the app decides what goes with a deleted row:

- [`dependents.ts`](../app/src/lib/server/db/dependents.ts) lists, per table, the keys whose rows go with a deleted row (`delete`) or lose the link (`clear`). `deleteWithDependents` builds the statements for that. A new foreign key goes into that list or into `blocking` in [`dependents.spec.ts`](../app/src/lib/server/db/dependents.spec.ts), which fails until it is in one of them.
- `runBatch` checks the foreign keys once at the end of the batch (`PRAGMA defer_foreign_keys`), so a batch may delete in any order. A reference still broken at the end fails the whole batch.
- Deleting an account deletes its tables one by one ([`accounts.ts`](../app/src/lib/server/accounts.ts)); they are not in `dependents`.

## Exports from older versions

`export.json` records the last migration of the instance that wrote it (`schema`), and a landlord may restore it into a newer instance months later. A restore runs the upgrades in [`export-upgrades.ts`](../app/src/lib/server/export-upgrades.ts) for every migration the export does not have, so the rows of an old export change the way the migrations changed the databases. A migration that updates, deletes, inserts, renames or drops data therefore needs an entry in `exportUpgrades`: a function that does the same to the rows of an export (keyed by table name, with the schema's property names), or `null` with a comment when the export needs no change, for example because the table is not exported. An upgrade only changes rows that still have the old shape, because exports written before they recorded `schema` get every upgrade since `0056`. [`export-upgrades.spec.ts`](../app/src/lib/server/export-upgrades.spec.ts) fails when such a migration has no entry. What an upgraded export still holds that the schema has no column or table for makes the restore refuse the export and name it, so nothing is dropped silently.

## What CI checks

[`migrations.spec.ts`](../app/src/lib/server/db/migrations.spec.ts) applies all migrations one after the other to a database that has rows in every table, adding a row to each table before every step. It fails when a migration loses a row or a value in a column that still exists, or leaves a broken foreign key, so a rebuild of rule 4 that was not rewritten fails before the merge. It also checks that the journal lists every file in order with increasing timestamps (the node migrator skips an older one) and that every foreign key column leads an index, so deleting a parent row does not scan the whole child table.

A migration that is meant to delete data is not allowed after 2 November 2026. Before that date, such migrations are listed in `intendedLosses` in the test.

Add a focused test to `migrations.spec.ts` for every migration that moves data, like the existing ones for `0028` and `0052`: realistic rows before, the expected rows after.

## Backups and restore

- **app.mietkartei.de and the demo:** D1 Time Travel restores a database to any minute of the last 30 days (7 days on the Workers Free plan). The deploy job writes the time before it applies migrations into its summary, with the command to return to it:

  ```sh
  npx wrangler d1 time-travel restore mietkartei --timestamp=<time from the job summary>
  ```

  A restore replaces the whole database, including what users entered after that time. Deploy the previous app version afterwards, as `d1_migrations` is restored as well and the next deploy applies the migration again.

  Beyond those 30 days, the workflow **Back up database** ([backup.yml](workflows/backup.yml)) exports the database every Sunday as gzipped SQL to the R2 bucket `mietkartei-backups` (EU), which keeps each copy for 12 weeks. To restore one into a new, empty D1 database:

  ```sh
  npx wrangler r2 object get mietkartei-backups/<file> --file backup.sql.gz --jurisdiction eu --remote
  gunzip backup.sql.gz
  npx wrangler d1 create mietkartei-restore --jurisdiction eu
  npx wrangler d1 execute mietkartei-restore --remote --file backup.sql
  ```

  Then point `database_id` in `app/wrangler.jsonc` at the restored database and deploy. The copies leave out the rows of `lettings` and `applicants` and the log lines of applicants (see [filter-backup.ts](../app/scripts/filter-backup.ts)): Mietinteressenten must be deleted at most six months after the Absage, so only Time Travel holds them.

  **Accounts deleted since then.** Either restore brings back the accounts deleted after its point in time. Their ids are in `deleted_accounts`, and the hourly job deletes every account listed there again. So before a restore, save the ids of the current database, and add them to the restored one afterwards:

  ```sh
  npx wrangler d1 export mietkartei --remote --table deleted_accounts --no-schema --output deleted-accounts.sql
  sed -i 's/^INSERT INTO/INSERT OR IGNORE INTO/' deleted-accounts.sql
  # after the restore, into the restored database:
  npx wrangler d1 execute mietkartei --remote --file deleted-accounts.sql
  ```

  If the current database is gone, take the lines `INSERT INTO "deleted_accounts"` from the newest copy in R2 instead.

- **Self-hosted on Cloudflare:** the same command with the copy's database name, in the copy's repository.

- **Docker:** before the app applies new migrations, it writes a snapshot of the database to `backups/mietkartei-before-<first new migration>.db` next to the database file (in the image: `/data/backups/`) and keeps the last three. To restore, stop the container, copy the snapshot over `mietkartei.db`, remove `mietkartei.db-wal` and `mietkartei.db-shm`, and start the previous image version. See [SELF_HOSTING.md](SELF_HOSTING.md#backups) for regular backups.
