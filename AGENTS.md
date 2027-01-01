# Repository guidelines for AI coding agents

This file provides provider-agnostic project rules for any coding agent working in this repository. Keep personal or machine-local instructions in `AGENTS.override.md` (gitignored).

## Languages and contributions

Read [CONTRIBUTING.md](CONTRIBUTING.md) before making changes:

- **English:** code, identifiers, comments, commit messages, pull requests, reviews, CI messages, workflow names and maintainer guides in `.github/`.
- **German:** app UI, website, user documentation, `README.md`, `CHANGELOG.md` and release notes.
- Use the established domain vocabulary in [CONTRIBUTING.md](CONTRIBUTING.md#sprachen-und-fachbegriffe) (`property`, `unit`, `lease`, `operatingCostStatement`, etc.).
- Every file in `.github/` must have an entry in the table at the top of [.github/MAINTENANCE.md](.github/MAINTENANCE.md) (`scripts/check_references.py` enforces this).
- Keep GitHub Actions pinned to full commit SHAs and keep `ignore-scripts=true` in `app/.npmrc`.

## Database migrations, exports and domain math

Since the go-live on 2 November 2026, `app.mietkartei.de`, self-hosted Cloudflare copies and Docker installations upgrade their databases in place. Read [.github/MIGRATIONS.md](.github/MIGRATIONS.md) before changing `app/src/lib/server/db/schema.ts`, `app/drizzle/**`, or `app/src/lib/server/export-upgrades.ts`:

- Never change or delete a merged migration in `app/drizzle/`; CI rejects it. Always add a new migration.
- Only add: new tables, nullable columns or columns with a constant default, indexes, and SQL backfills. Rename, retype or drop in two pull requests (expand and contract).
- Check generated SQL for `__new_<table>`. `drizzle-kit` rebuilds a table when a default, `NOT NULL`, a foreign key or a column type changes. Run `node scripts/rebuild-in-place.ts drizzle/<migration>.sql` in `app/` on it, or the migration fails on commit when rows reference the table.
- No foreign key has a delete action. Cascade/unlink logic lives in `app/src/lib/server/db/dependents.ts` (`deleteWithDependents` / `runBatch`). New foreign keys belong in `dependents` or `blocking` in `dependents.spec.ts`.
- Data-changing migrations need an entry in `exportUpgrades` (`app/src/lib/server/export-upgrades.ts`) and a focused fixture test in `migrations.spec.ts`.
- After a schema or export change, regenerate `.github/EXPORT_FORMAT.md` in `app/` with `UPDATE_EXPORT_FORMAT=1 npx vitest run src/lib/server/export-format.spec.ts`.

Fast verification in `app/` after schema, migration, export or statement-math edits:

```sh
npx drizzle-kit generate --name schema-check   # must create nothing; remove any stray output
npx vitest run src/lib/server/db/migrations.spec.ts src/lib/server/export.spec.ts src/lib/server/export-upgrades.spec.ts src/lib/server/restore.spec.ts src/lib/server/export-format.spec.ts
npx vitest run src/lib/domain/statement.spec.ts src/lib/domain/operating-costs.spec.ts
```

## Preparing a release PR

Read [.github/MAINTENANCE.md](.github/MAINTENANCE.md#publishing-a-release) before preparing a release. A release PR updates **only these four files** (plus `SECURITY.md` if security guidance changed):

1. `app/package.json` — set `"version"` to `X.Y.Z` without a leading `v`.
2. `app/package-lock.json` — update both root `"version"` and `packages[""].version` (run `npm install --package-lock-only` in `app/` and check that only the version fields changed).
3. `CHANGELOG.md` — keep an empty `## [Unveröffentlicht]` heading at the top, add `## [X.Y.Z] - YYYY-MM-DD` directly below it, and update the `[Unveröffentlicht]` and `[X.Y.Z]` comparison links at the bottom.
4. `.github/release/notes.md` — replace its content using [.github/RELEASE_TEMPLATE.md](.github/RELEASE_TEMPLATE.md). Line 1 must be `# vX.Y.Z`; the rest is the reviewed German release description published to GitHub.

**Never** run `gh release create`, `gh release edit`, `gh release upload`, or create/push `v*` Git tags manually. The `Release` workflow creates the pinned draft from `.github/release/notes.md`, deploys and verifies production, promotes the tested Docker digest to `X.Y.Z` / `X.Y` / `stable`, attaches `releases.json` last, and publishes the release.

## Verification before opening a PR

Run the checks relevant to the touched files:

```sh
# Release metadata and checks (repo root)
node --test .github/release/*.test.mjs
python3 scripts/check_references.py
python3 scripts/build_homepage.py

# App checks (in app/)
npm run lint
npm run check
npm run test:unit -- --run
```
