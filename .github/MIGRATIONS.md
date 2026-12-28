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
3. **Remove in two steps (expand and contract).** To rename, retype or drop a column: add the new column and backfill it, release code that uses only the new column, and drop the old column only after that release is live on production. `ALTER TABLE … RENAME COLUMN` and `DROP COLUMN` work in place on both targets; `DROP COLUMN` needs the column's indexes dropped first.
4. **Rewrite every table rebuild drizzle-kit generates.** Changing a default, `NOT NULL`, a foreign key or a column type makes drizzle-kit create `__new_<table>`, copy the rows, `DROP TABLE` the old one and rename the copy. Dropping a table deletes its rows first. No foreign key has a delete action since `0069`, so that delete takes no rows of other tables along, but it leaves the rows pointing at the table without their parent, and the rename does not settle that: the migration fails on commit. Run `node scripts/rebuild-in-place.ts drizzle/<migration>.sql` in `app/` on the generated file. It copies the rows aside, drops the table, creates it under its own name and copies the rows back, which keeps every reference intact. The migration test fails until you do.
5. **Write data backfills in SQL in the migration**, not in app code at startup, so they run exactly once and in the same transaction as the schema change.

## Foreign keys and deletes

Before `0069`, most foreign keys deleted their rows along with the parent (`ON DELETE CASCADE`) or cleared the column (`SET NULL`). A rebuild of a parent table then deleted every row of its children, recursively; rebuilding `accounts` deleted everything. Since `0069`, no foreign key has a delete action, and the app decides what goes with a deleted row:

- [`dependents.ts`](../app/src/lib/server/db/dependents.ts) lists, per table, the keys whose rows go with a deleted row (`delete`) or lose the link (`clear`). `deleteWithDependents` builds the statements for that. A new foreign key goes into that list or into `blocking` in [`dependents.spec.ts`](../app/src/lib/server/db/dependents.spec.ts), which fails until it is in one of them.
- `runBatch` checks the foreign keys once at the end of the batch (`PRAGMA defer_foreign_keys`), so a batch may delete in any order. A reference still broken at the end fails the whole batch.
- Deleting an account deletes its tables one by one ([`accounts.ts`](../app/src/lib/server/accounts.ts)); they are not in `dependents`.

## Exports from older versions

`export.json` records the last migration of the instance that wrote it (`schema`), and a landlord may restore it into a newer instance months later. A restore runs the upgrades in [`export-upgrades.ts`](../app/src/lib/server/export-upgrades.ts) for every migration the export does not have, so the rows of an old export change the way the migrations changed the databases. A migration that updates, deletes, inserts, renames or drops data therefore needs an entry in `exportUpgrades`: a function that does the same to the rows of an export (keyed by table name, with the schema's property names), or `null` with a comment when the export needs no change, for example because the table is not exported. An upgrade only changes rows that still have the old shape, because exports written before they recorded `schema` get every upgrade since `0056`. [`export-upgrades.spec.ts`](../app/src/lib/server/export-upgrades.spec.ts) fails when such a migration has no entry. What an upgraded export still holds that the schema has no column or table for makes the restore refuse the export and name it, so nothing is dropped silently.

## What CI checks

[`migrations.spec.ts`](../app/src/lib/server/db/migrations.spec.ts) applies all migrations one after the other to a database that has rows in every table, adding a row to each table before every step. It fails when a migration loses a row, a value in a column that still exists or a whole column (unless listed in `intendedLosses`, see rule 3), or leaves a broken foreign key, so a rebuild of rule 4 that was not rewritten fails before the merge. It also checks that the journal lists every file in order with increasing timestamps (the node migrator skips an older one) and that every foreign key column leads an index, so deleting a parent row does not scan the whole child table.

A migration that is meant to delete data is not allowed after 2 November 2026. Before that date, such migrations are listed in `intendedLosses` in the test.

When a push to `main` changes migrations, rehearsal settings or integrity rules—and again before a release migrates the hosted database—**Rehearse migrations** ([rehearse.yml](workflows/rehearse.yml)) exports the hosted database, loads the copy into a local D1 on the runner, applies the pending migrations there and fails when one of them fails, loses a row or a value, drops a column that `rehearsal-intended.json` does not name, or breaks a rule of [`integrity.ts`](../app/src/lib/server/integrity.ts) that held before ([`rehearse-migrations.ts`](../app/scripts/rehearse-migrations.ts)). Unlike `migrations.spec.ts`, it meets the real data: duplicates a new unique index refuses, shapes a backfill misses, rows a new `CHECK` rejects. The production deploy job waits for it. To rehearse the migrations of a branch before merging, run the workflow by hand under Actions with the branch name. A migration that is meant to change existing values (not to lose them) names the tables or columns under its file name in [`rehearsal-intended.json`](../app/scripts/rehearsal-intended.json), for example `{"0070_backfill.sql": ["leases.end_date"]}`. The copy holds personal data: it never leaves the runner, is deleted after the rehearsal, and the log gets names and counts only. An automatic rehearsal checks out the verified commit from `main` or the release. A manual rehearsal uses code from `main` and takes only the migrations and that file from the branch. A rule on `main` may read a table or column the branch moves. Such a rule cannot run on the migrated copy; when the table or column is listed in `rehearsal-intended.json` (as `table` or `table.column`), the rehearsal logs that as a note and still runs every other rule, otherwise it fails. The rules then follow in `main` with the merge.

[App](workflows/app.yml) applies migrations to the demo database with `--env demo` on pushes to `main`. [Production](workflows/production.yml) applies only the migrations in the verified release to the hosted database after rehearsal. The two schemas can differ between releases. Each Worker briefly runs the previous code on the new schema until its deploy finishes, which is why rules 2 and 3 matter. Each deployment runs [`check-integrity.ts`](../app/scripts/check-integrity.ts) on its own database afterwards.

Every pull request also updates a Docker installation of the newest release, filled with the demo data, to the image of the pull request ([docker-upgrade.sh](../app/scripts/docker-upgrade.sh), job **Docker image** in [app.yml](workflows/app.yml)): it fails when the new image does not start, the session is lost, a table loses rows or an integrity rule breaks. That is the path of the self-hosted installations, whose migrations the rehearsal on D1 does not run.

Add a focused test to `migrations.spec.ts` for every migration that moves data, like the existing ones for `0028` and `0052`: realistic rows before, the expected rows after.

## Integrity checks

[`integrity.ts`](../app/src/lib/server/integrity.ts) holds the rules of the data that the schema cannot express: foreign keys (D1 enforces them, but a restore or a rebuild can still leave some broken), references that stay within one account, and domain rules such as no two leases of one unit at once. They run

- in the unit tests after deleting and changing records, on the demo data and after a restore,
- after each deploy on the database of the deployed Worker,
- every night on both databases (**Check database integrity**, [integrity.yml](workflows/integrity.yml)).

The nightly production check reads `d1_migrations`. If migrations on `main` are still pending, it uses the checks from the commit on `main` just before the first pending migration. The migration list must match the database exactly.

A finding makes the run fail, and GitHub mails the failure. The log names the rule and how many rows break it, never the rows, since the logs of this repository are public. To find the rows, run the rule's query from `integrity.ts` with `select *` in the D1 console. `npx tsx scripts/check-integrity.ts --file <db.sqlite>` in `app/` checks a Docker database or a restored copy.

A new rule goes into `integrityChecks` as a query that counts the rows breaking it, without parameters.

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

  A copy holds the whole schema first and the rows after it, since D1 checks foreign keys on import and refuses the rows of a table that refers to one created later (a table rebuilt by a migration, such as `tenants` or `users`, comes after the tables that refer to it in the export). Copies written before 5 December 2026 have the rows in between and fail with `no such table`, for example `main.tenants` or `main.users`; put them in order first with `node scripts/filter-backup.ts backup.sql ordered.sql` in `app/` and import `ordered.sql`.

  Then point `database_id` in `app/wrangler.jsonc` at the restored database and deploy. The copies leave out the rows of `lettings` and `applicants` and the log lines of applicants (see [filter-backup.ts](../app/scripts/filter-backup.ts)): Mietinteressenten must be deleted at most six months after the Absage, so only Time Travel holds them. Right after writing a copy, the workflow fetches it back from R2, matches its checkout to the migrations applied in `d1_migrations` on production, imports the copy into a local D1 with the same `wrangler d1 execute --file` as above, checks the migrations and runs every integrity rule on it ([restore-drill.ts](../app/scripts/restore-drill.ts)), so a copy that cannot be restored fails the run and GitHub mails it without false alarms from unreleased changes on `main`.

  **Accounts deleted since then.** Either restore brings back the accounts deleted after its point in time. Their ids are in `deleted_accounts`, and the hourly job deletes every account listed there again. So before a restore, save the ids of the current database, and add them to the restored one afterwards:

  ```sh
  npx wrangler d1 export mietkartei --remote --table deleted_accounts --no-schema --output deleted-accounts.sql
  sed -i 's/^INSERT INTO/INSERT OR IGNORE INTO/' deleted-accounts.sql
  # after the restore, into the restored database:
  npx wrangler d1 execute mietkartei --remote --file deleted-accounts.sql
  ```

  If the current database is gone, take the lines `INSERT INTO "deleted_accounts"` from the newest copy in R2 instead.

  **Files since then.** The restored database does not know the files of documents uploaded or deleted after its point in time, and the hourly job finds files only through `discarded_files`. So before a restore, also note every current document as discarded and save that table, and add it to the restored one afterwards. Keys a restored document uses keep their file; the others are deleted 30 days after the restore:

  ```sh
  npx wrangler d1 execute mietkartei --remote --command "INSERT INTO discarded_files (storage_key) SELECT storage_key FROM documents WHERE true ON CONFLICT DO NOTHING"
  npx wrangler d1 export mietkartei --remote --table discarded_files --no-schema --output discarded-files.sql
  sed -i 's/^INSERT INTO/INSERT OR IGNORE INTO/' discarded-files.sql
  # after the restore, into the restored database:
  npx wrangler d1 execute mietkartei --remote --file discarded-files.sql
  ```

  Noting the current documents changes nothing for them: the job deletes no file a document uses and only forgets its row.

  **Documents.** A deleted document's file is not deleted at once. It stays under its key in `mietkartei-documents`, and the key goes into `discarded_files` in the same batch that deletes the row; resetting an account and restoring one (below) do the same for all of its documents in one statement. The hourly job ([document-safety.ts](../app/src/lib/server/document-safety.ts)) deletes a file 30 days after it was discarded, as long as Time Travel reaches, unless a document uses the key again by then. So a database restore within 30 days finds the files of the documents it brings back where they were, with nothing to move. Files that version 0.4.0 moved to `trash/<key>` are deleted by the same job after 30 days; within them, move one back with:

  ```sh
  npx wrangler r2 object get mietkartei-documents/trash/<key> --file doc --jurisdiction eu --remote
  npx wrangler r2 object put mietkartei-documents/<key> --file doc --jurisdiction eu --remote
  ```

  Deleting an account deletes its files, that trash and its copies at once. The hourly job also copies documents into `mietkartei-document-backups` (EU), up to 200 per run, and notes each copy in `document_backups`: documents without a copy first, then those whose copy is older than 70 days or has another size. It reads that from the database and lists no bucket, so a run costs the same however many files there are. A lifecycle rule deletes each copy 12 weeks after it was written, so a file lost in `mietkartei-documents` is in the backup for at least 12 weeks; take it with `r2 object get mietkartei-document-backups/<key>` and put it back as above. The deploy job creates the bucket and its rule. Self-hosted copies and the demo have no backup bucket; the Docker target discards files the same way in its documents directory.

- **Self-hosted on Cloudflare:** the same command with the copy's database name, in the copy's repository.

### Restoring one account

Time Travel and the weekly copies restore the whole database, so everyone loses what they entered since. When one landlord needs their data back, for example after deleting a property by mistake, restore only their account from the newest weekly copy before the mistake:

1. Note the current time as a Time Travel restore point, and export the account under **Einstellungen → Export** (as its owner, or ask them). Whatever they entered after the copy is replaced.
2. Fetch the copy and write the SQL for the account, in `app/` (the account id is in `accounts`, found by the owner's e-mail address in `users` and their row in `memberships`):

   ```sh
   npx wrangler r2 object get mietkartei-backups/<file> --file copy.sql.gz --jurisdiction eu --remote
   gunzip copy.sql.gz
   npx tsx scripts/restore-account.ts copy.sql <account id> restore.sql
   ```

   [`restore-account.ts`](../app/scripts/restore-account.ts) loads the copy into a local D1 on your machine, migrates it to the current schema and writes `restore.sql` with [`account-restore.ts`](../app/src/lib/server/account-restore.ts): it deletes the account's rows and inserts the copy's with their ids, so documents, links and Mieterportal codes stay valid. Logins, API keys, calendar feeds and the Hinweise stay as they are now; the copy's references to users who are gone become empty. A weekly copy holds no Mietinteressenten, so the account keeps its current ones; a Neuvermietung of a unit the copy lacks goes with its applicants, and a link to a tenant the copy lacks is cleared, as if the unit or tenant had been deleted.

3. Read `restore.sql` if in doubt, then run it and check the result:

   ```sh
   npx wrangler d1 execute mietkartei --remote --file restore.sql
   npx tsx scripts/check-integrity.ts --d1
   ```

   If it fails partway, return to the restore point of step 1 with Time Travel (which also rolls back everyone else since then) or run it again.

4. Delete `copy.sql` and `restore.sql`: they hold personal data.

Documents deleted since the copy keep their file for 30 days (see above), so within that time they come back with it. The files of documents uploaded after the copy are discarded like deleted ones.

- **Docker:** once a day the app copies the database and mirrors the documents into `BACKUP_DIR` (default `/data/backups/`) and keeps seven daily copies, see [SELF_HOSTING.md](SELF_HOSTING.md#backups). Before the app applies new migrations, it writes a snapshot of the database to `backups/mietkartei-before-<first new migration>.db` next to the database file (in the image: `/data/backups/`) and keeps the last three. To restore, stop the container, copy the snapshot over `mietkartei.db`, remove `mietkartei.db-wal` and `mietkartei.db-shm`, and start the previous image version. See [SELF_HOSTING.md](SELF_HOSTING.md#backups) for regular backups.
