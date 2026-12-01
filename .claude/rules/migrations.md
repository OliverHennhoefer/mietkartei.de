---
paths:
  - "app/drizzle/**"
  - "app/src/lib/server/db/schema.ts"
  - "app/src/lib/server/export-upgrades.ts"
---

# Migrations keep existing data

Since the go-live on 2 November 2026, app.mietkartei.de, the self-hosted copies and the Docker installations upgrade their databases in place. Read [.github/MIGRATIONS.md](../../.github/MIGRATIONS.md) before changing the schema or a migration. In short:

- Never change or delete a merged migration in `app/drizzle/`; CI fails the pull request. A fix is a new migration.
- Only add: new tables, nullable columns or columns with a constant default, indexes, backfills in SQL. Rename, retype or drop in two pull requests (expand and contract).
- Check the generated SQL for `__new_<table>`. drizzle-kit rebuilds a table when a default, `NOT NULL`, a foreign key or a column type changes. Run `node scripts/rebuild-in-place.ts drizzle/<migration>.sql` on it, or the migration fails on commit for every table that has rows pointing at it.
- No foreign key has a delete action. What a deleted row takes along or unlinks is in `app/src/lib/server/db/dependents.ts`; delete through `deleteWithDependents` and `runBatch`. A new foreign key goes into `dependents` or into `blocking` in `dependents.spec.ts`.
- A migration that updates, deletes, inserts, renames or drops data needs an entry in `exportUpgrades` in `app/src/lib/server/export-upgrades.ts`, so older exports still restore.
- A migration that moves data gets a focused test in `migrations.spec.ts` with realistic rows before and the expected rows after, like the ones for `0028` and `0052`.

Check that existing data still loads, in `app/` (about 15 seconds):

```sh
npx drizzle-kit generate --name schema-check   # must create nothing; delete what it creates
npx vitest run src/lib/server/db/migrations.spec.ts src/lib/server/export-upgrades.spec.ts src/lib/server/restore.spec.ts
```

`migrations.spec.ts` is the old-version fixture: it applies every migration in order to a database with rows in every table and fails when a step loses a row or a value, or breaks a foreign key. `restore.spec.ts` restores an export of an older schema through the upgrades.
