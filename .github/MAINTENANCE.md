# GitHub templates and project maintenance

## Enabling the templates

GitHub uses the issue and pull request templates from the default branch `main`. Once these files are merged, the four issue forms and the pull request template are available there. The supported locations are described in [GitHub's documentation on templates](https://docs.github.com/en/communities/using-templates-to-encourage-useful-issues-and-pull-requests/about-issue-and-pull-request-templates).

| File                                    | Purpose                                                                                     |
| --------------------------------------- | ------------------------------------------------------------------------------------------- |
| `ISSUE_TEMPLATE/01-fehler.yml`          | Bug reports with steps to reproduce                                                         |
| `ISSUE_TEMPLATE/02-funktionswunsch.yml` | Feature requests with problem and desired outcome                                           |
| `ISSUE_TEMPLATE/03-dokumentation.yml`   | Reports of missing or unclear documentation                                                 |
| `ISSUE_TEMPLATE/04-frage.yml`           | Questions about usage, setup and contributing                                               |
| `ISSUE_TEMPLATE/config.yml`             | Form chooser and confidential reporting channels                                            |
| `PULL_REQUEST_TEMPLATE.md`              | Description, verification and notes for a contribution                                      |
| `CODEOWNERS`                            | Review ownership                                                                            |
| `labels.json`                           | German labels and their descriptions                                                        |
| `workflows/labels.yml`                  | Creates and updates the labels                                                              |
| `workflows/app.yml`                     | Checks the app, deploys the demo from main and publishes the Docker image                   |
| `workflows/journeys.yml`                | Checks three user journeys and accessibility across browsers on relevant pull requests      |
| `workflows/verification.yml`            | Proves financial rules with Z3 and checks TypeScript examples against the same rules         |
| `workflows/websites.yml`                | Checks and deploys homepage and documentation                                               |
| `workflows/scorecard.yml`               | Rates the repository's security practices with OpenSSF Scorecard                            |
| `workflows/release.yml`                 | Promotes a tested App build, publishes the draft and refreshes the update feed              |
| `release/action.yml`                    | Installs Node.js and the locked Wrangler SDK for release checks                            |
| `release/checks.mjs`                    | Verifies the candidate, Cloudflare deployment, update feeds and image digests               |
| `release/checks.test.mjs`               | Regression tests for release checks and update feeds                                       |
| `release/release.mjs`                   | Checks and promotes the candidate and filters the update feed                              |
| `workflows/municipalities.yml`          | Monthly update of the bundled Gemeinde table from Destatis                                  |
| `workflows/registry-cleanup.yml`        | Weekly deletion of stale image versions in GHCR                                             |
| `workflows/backup.yml`                  | Weekly export of the app database to the R2 bucket `mietkartei-backups`                     |
| `workflows/integrity.yml`               | Nightly integrity check of the app and demo databases                                       |
| `workflows/rehearse.yml`                | Rehearses pending migrations on a copy of the app database, on migration pushes to main, before a release and by hand |
| `workflows/map.yml`                     | Monthly upload of the street map of Germany to the R2 bucket `mietkartei-map`               |
| `workflows/selfhost-update.yml`         | Manual update of a self-hosted copy on Cloudflare to the newest release of this repository  |
| `HOMEPAGE.md`                           | Preview, build and deployment of the homepage                                               |
| `ARCHITECTURE.md`                       | Structure, runtime behaviour and decisions of the app, after arc42                          |
| `DOCUMENTATION.md`                      | Preview, build and deployment of the documentation                                          |
| `DEPLOYMENT.md`                         | Cloudflare access, domains and hosting migration                                            |
| `MIGRATIONS.md`                         | Data-preserving database migrations, backups and restore                                    |
| `EXPORT_FORMAT.md`                      | The files of the account export and every field of `export.json`, generated from the schema |
| `SELF_HOSTING.md`                       | Running the app as a Docker container on a small server                                     |
| `dependabot.yml`                        | Weekly dependency update proposals                                                          |
| `release.yml`                           | Categories for automatically generated release notes                                        |
| `RELEASE_TEMPLATE.md`                   | Template for a release description, used manually                                           |

Every file in `.github/` needs a row in this table. [`scripts/check_references.py`](../scripts/check_references.py) fails in the check **Check websites** when one is missing.

[CONTRIBUTING.md](../CONTRIBUTING.md), [CODE_OF_CONDUCT.md](../CODE_OF_CONDUCT.md), [SECURITY.md](../SECURITY.md) and [SUPPORT.md](../SUPPORT.md) describe contributing, conduct, security reports and support.

## Languages

Everything close to code is written in English: code, comments, commits, pull requests, reviews, CI messages, workflow names and the maintainer guides in `.github/`. Everything aimed at users and the community is written in German: the app, website, user documentation, README, CONTRIBUTING, code of conduct, support and security policy, issue forms, labels and release notes.

## Updating the Gemeinde data

The "Lage" tab of a property reads a bundled table of all Gemeinden (`app/src/lib/server/municipalities-data.ts`): name and centre from the Destatis Gemeindeverzeichnis, the average Nettokaltmiete of the Zensus 2022 and the Hebesatz of the Grundsteuer B. [`app/scripts/municipalities.py`](../app/scripts/municipalities.py) downloads the newest published editions (plain HTTP, no account) and rewrites the table.

The workflow "Update Gemeinde data" ([municipalities.yml](workflows/municipalities.yml)) runs the script on the 3rd of every month and can be started manually under "Actions". When the table changed, it pushes the branch `data/municipalities` and opens a pull request. It needs **Settings → Actions → General → Allow GitHub Actions to create and approve pull requests**. A pull request opened with the workflow token starts no workflows on its own, so the workflow starts "App" and "Websites" on the branch itself; their checks show on the pull request.

## Managing labels

Change names, colors and descriptions in [labels.json](labels.json). The workflow "Sync labels" ([labels.yml](workflows/labels.yml)) runs on `main` when this configuration or the workflow itself changes. It can also be started manually under "Actions". GitHub Actions must be enabled in the repository.

The workflow creates missing labels and updates differing entries. Other labels are not deleted. It uses the repository token provided by GitHub and needs read access to contents and write access to issues. The action it uses is pinned to a specific commit.

Keep label names used in the issue forms or in `release.yml` consistent with the configuration. Use "guter einstieg" for well-scoped tasks and "hilfe gesucht" when help is explicitly welcome.

## Keeping GitHub Actions up to date

[dependabot.yml](dependabot.yml) checks the listed dependencies for new versions on Mondays at 07:00 in the Europe/Berlin time zone and opens pull requests when needed. The proposals are labeled "abhängigkeiten" and "wartung". The supported options are listed in the [Dependabot documentation](https://docs.github.com/en/code-security/reference/supply-chain-security/dependabot-options-reference).

Before merging such changes, check them for new permissions and effects on the workflow. Keep the actions in use pinned to specific commit IDs, the Docker base image in `app/Dockerfile` to its digest, and the docs build dependencies to hashes. To change the Zensical version, edit `docs/requirements.in` and regenerate the locked file in `docs/` with `pip-compile --generate-hashes --allow-unsafe --strip-extras -o requirements.txt requirements.in` (pip-tools); CI installs it with `--require-hashes`. Dependabot updates the digest and the hashes along with the versions.

## Supply-chain and security checks

`app/.npmrc` sets `ignore-scripts=true`, so no package runs code while it is installed. The native parts the app needs (better-sqlite3, esbuild, workerd) ship prebuilt binaries. A new dependency that only works with its install script needs a deliberate exception, not a change of this setting.

The **Lint, type check, dependencies and migrations** job of [app.yml](workflows/app.yml) fails on any advisory for a production dependency, on high or critical advisories for dev tooling, and on packages whose registry signature does not verify. It also refuses an `E2E` variable in `app/wrangler.jsonc`, which would open the seeding routes in production. In each deployment job, only the steps that call Cloudflare receive the token.

These repository settings complement the workflow (Settings → Code security):

- Secret scanning with push protection
- Code scanning with CodeQL in the default setup
- Dependabot alerts and Dependabot security updates
- Private vulnerability reporting, as a second channel next to the email address in [SECURITY.md](../SECURITY.md)

[scorecard.yml](workflows/scorecard.yml) runs [OpenSSF Scorecard](https://github.com/ossf/scorecard) after every push to `main`, on Mondays and when branch protection changes. It uploads its findings to code scanning (Security → Code scanning) and publishes the score to the public Scorecard API, which the badge at `https://api.scorecard.dev/projects/github.com/OliverHennhoefer/mietkartei.de/badge` reads. The results are public as soon as the workflow runs.

## Deploying the websites

The workflow [websites.yml](workflows/websites.yml) reports the required check **Check websites** for every pull request. It checks changed files for whitespace errors, runs [`scripts/check_references.py`](../scripts/check_references.py) and builds the affected websites. The script needs no build and runs whatever the pull request changes: it fails when an address of the app or the documentation in the texts leads to no page, when a page of the documentation is missing from one of the two `llms.txt`, when a note box has no text, when a file in `docs/` would be published by accident, and when a file in `.github/` is missing from the table above. Changes to the shared brand assets or the workflow file affect both sites. Before the Zensical build, the selected symbols, wordmark combinations and favicon are copied from the shared brand assets.

After relevant changes on `main`, the workflow deploys the homepage and the documentation as separate Cloudflare Workers in the shared GitHub environment **production**. The environment holds the deployment token and the restriction to `main`. A manual run on `main` deploys both sites. The [deployment guide](DEPLOYMENT.md) describes secrets, domains and the migration from GitHub Pages and Cloudflare Workers Builds. The [documentation guide](DOCUMENTATION.md) describes the local preview and the Zensical build.

## Protecting the default branch

Pull requests are required for `main`, including for administrators. With the current single maintainer, no additional approval is required. Before merging, the checks "Check websites" and "App checks" must pass against the current state of `main`, and all review conversations must be resolved. GitHub Actions is set as the source of both required checks. Direct pushes, force pushes and deleting `main` stay blocked.

Both required checks run on every pull request without a path filter, so contributions that change neither the websites nor the app are not blocked by a missing status. "App checks" in [app.yml](workflows/app.yml) always requires both [financial verification](../verification/README.md) jobs to pass, and also requires static checks, unit tests with coverage, both Node and Cloudflare browser test groups and the Docker checks to pass. It accepts skipped app jobs only after change detection confirms that a pull request leaves the app unchanged. Add each new required job to its `needs` and check the dependencies of rehearsal, demo deployment and publication.

[Financial verification](workflows/verification.yml) can also run on its own under Actions. It receives no deployment secrets. The workflow pins the Z3 CLI via the Linux x86-64 wheel in [verification/requirements.txt](../verification/requirements.txt). Check the wheel hash when updating it. Demo deployment, image publication and release verification for production also depend on it. On pull requests that only touch verification, the other app jobs are skipped.

Both Node and Cloudflare browser suites split into `account` and `features`, each running on a separate runner with a fresh owner, database and storage. [The test list check](../app/scripts/check-e2e-groups.js) verifies for both targets that the two groups select every test once apart from registration and that every entry in `features` matches live tests. [`konto.e2e.ts`](../app/e2e/konto.e2e.ts) verifies that every table populated by a full run stays populated in the `account` export. When moving a file between groups, also confirm that the restored documents in `.e2e/export.zip` match a full run. The [app README](../app/README.md) shows how to run each group.

## Publishing a release

Release notes are aimed at users and self-hosters and are therefore written in German.

1. Review the changes planned for the release and their state on the default branch.
2. Label the pull requests accordingly. In particular, mark breaking changes and security fixes.
3. In [CHANGELOG.md](../CHANGELOG.md), rename the "Unveröffentlicht" section to the new version with today's date (`## [1.0.0] - 2026-11-01`), start a new empty "Unveröffentlicht" section above it and update the comparison links at the bottom. Pick the number by [semantic versioning](https://semver.org/lang/de/): major for breaking changes to the REST API, the export format or self-hosting steps, minor for new features, patch for fixes.
4. Set `version` in [app/package.json](../app/package.json) (and `npm install` for the lockfile) to the new version without the leading `v`, and merge that change. The app shows it at the bottom of its sidebar, linked to the releases.
5. Wait for the whole **App** run on the merged commit, including the demo, image publication and any rehearsal. Try the changes on `demo.mietkartei.de`. Review German notes using the [release template](RELEASE_TEMPLATE.md). Credit contributors, including suggestions and examples. Include required upgrade steps and limitations. Update [SECURITY.md](../SECURITY.md) if needed.
6. Save a draft pinned to that full commit SHA. Leave publication to **Release**. From a current checkout of the merged commit with reviewed notes in `notes.md`, run

   ```sh
   tag="v$(node -p "require('./app/package.json').version")"
   gh release create "$tag" --draft --target "$(git rev-parse HEAD)" --title "$tag" --notes-file notes.md
   gh workflow run release.yml --ref main -f tag="$tag"
   ```

7. Follow **Actions → Release** through **Publish verified self-hosted update**. A draft, a tag or clicking Publish on GitHub starts no deployment. Never publish the draft by hand.

[Release](workflows/release.yml) accepts a newer version and a successful same-repository **App** run on that exact `main` commit. It stages the source archive, `SHA256SUMS`, signed archive provenance and `releases.json` in the draft and checks all four SHA-256 digests against GitHub. The provenance identifies the tested commit on `main`. The release tag must resolve to that commit. Check the bundle offline with `gh attestation verify <archive> --bundle mietkartei-<version>.intoto.jsonl --owner OliverHennhoefer`.

After [rehearsal and deployment](DEPLOYMENT.md#deploying-the-app), Release moves the version, minor and finally `stable` tags to the tested image by digest. Before promotion and again before publication it checks the active Worker version, traffic allocation, database response and sign-in form, including on retries. The public registry must serve the expected digest and commit before Release publishes the draft as latest. This makes its update feed available to self-hosted instances at the same time. Release uses the app’s download client to fetch the public asset anonymously and compares its digest with the draft. It then calls **Websites** directly to update and check the homepage copy for older installations.

### Release failures and recovery

Checks run during builds and releases. There is no scheduled release monitor or automatic incident issue. For notifications about failed runs you started, enable **Settings → Notifications → Actions → Only notify for failed workflows** in your GitHub account. Check the run directly for cancellations. These checks do not detect outages between releases.

- Open the failed job and the run summary. Fix the cause and use **Re-run failed jobs** on the same run. This preserves the candidate and resumes at the failed job. A failed homepage deployment after publication only needs that job. If the anonymous download failed, check the published asset and retry **Publish the verified draft**. The retry verifies the same publication without publishing again. **Websites** on `main` can also refresh the homepage copy.
- If the candidate expired (14 days), run **App** on `main` again before starting a new release. If `main` moved before migration, review and pin a new draft to the current tested commit. Never reuse a published version or replace a versioned image with a different digest.
- Cloudflare, GHCR and GitHub change in sequence. Check which steps completed before intervening. A later failure can leave production or `stable` ahead of GitHub. Prefer completing the same run. For data problems follow [migration recovery](MIGRATIONS.md). Restoring D1 automatically could discard newer writes.

The repository only allows actions pinned to a full commit SHA. That rules out the SLSA generator of slsa-framework, which has to be referenced by tag, so the provenance comes from `actions/attest-build-provenance` like the image's.

When changing the confidential reporting channel, keep [SECURITY.md](../SECURITY.md) and [CODE_OF_CONDUCT.md](../CODE_OF_CONDUCT.md) consistent.
