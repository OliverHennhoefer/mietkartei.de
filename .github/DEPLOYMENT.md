# Deploying to Cloudflare

The homepage and the documentation live in the same repository and are deployed by a shared workflow in the GitHub environment **production**. Both sites are served by two static Cloudflare Workers. Zensical still builds the documentation; GitHub Pages is no longer needed.

| Address                       | Worker               | GitHub environment | Configuration           | Output                        |
| ----------------------------- | -------------------- | ------------------ | ----------------------- | ----------------------------- |
| `https://mietkartei.de/`      | `mietkartei-de`      | `production`       | `website/wrangler.toml` | `dist/homepage/`              |
| `https://docs.mietkartei.de/` | `mietkartei-de-docs` | `production`       | `docs/wrangler.toml`    | `site/`                       |
| `https://app.mietkartei.de/`  | `mietkartei-app`     | `production`       | `app/wrangler.jsonc`    | `app/.svelte-kit/cloudflare/` |
| `https://demo.mietkartei.de/` | `mietkartei-demo`    | `production`       | `app/wrangler.jsonc`    | `app/.svelte-kit/cloudflare/` |

The homepage and docs are static. The app and demo each run the SvelteKit application with their own D1 database. See [Deploying the app](#deploying-the-app).

## One-time setup

Complete these steps before merging the migration. Repository changes alone do not switch the existing Cloudflare and GitHub settings.

### 1. Create Cloudflare access for GitHub

1. In Cloudflare, open the API token management and start from **Edit Cloudflare Workers**. For these two static Workers, **Account → Workers Scripts → Edit**, **Account → Account Settings → Read**, **Zone → Workers Routes → Edit** and **Zone → Zone → Read** are sufficient. Restrict the resources to the account in use and the zone **mietkartei.de**. Additional permissions for KV, R2, Containers or Cloudflare Pages are not required.
2. Create the token without an expiry date. Cloudflare shows the generated secret value only once; the freely chosen token name is not a credential.
3. In the repository, open **Settings → Secrets and variables → Actions → New repository secret** and store `CLOUDFLARE_ACCOUNT_ID` with the Cloudflare account ID. The account ID is shown in the Cloudflare account overview and in the dashboard URL.
4. Then store the generated token value from step 2 as the environment secret `CLOUDFLARE_API_TOKEN` in **production**. The token value never belongs in source code, logs or pull request descriptions.

The values belong in GitHub Secrets. Cloudflare's guide describes [tokens and GitHub Actions](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/). No further tokens, interactive sign-in in the workflow or additional GitHub tokens are required.

### 2. Set up the GitHub environment

Open **Settings → Environments** and set up **production**. Under **Deployment branches and tags**, choose **Selected branches and tags** and allow only the branch **main**; tags stay excluded. Open **Add environment secret** and store the generated token value as `CLOUDFLARE_API_TOKEN`. The account ID comes from the repository secret in step 1. This makes the deployment token available only to jobs that use the protected environment **production**.

When migrating from **website-production** and **documentation**, **production** including its secret and branch rule must exist before the merge. GitHub does not show stored secret values again; use the original token value. After the merge, check that both deployment jobs in **production** succeed. The previous environments, including **github-pages**, can then be removed. Deleting an environment also deletes its secrets and protection rules.

The required check **Check websites** runs `scripts/check_references.py` on every pull request and builds the homepage and the documentation when relevant files change.

### 3. Turn off automatic Cloudflare builds

The existing homepage Worker must be named **mietkartei-de**; the Wrangler configuration uses this name. Open the Worker under **Workers & Pages → Settings → Builds** and turn off the automatic production and preview builds of the previous Git integration, or disconnect the build connection to the repository. The existing Worker and its domain stay in place.

GitHub Actions now handles builds and deployments. The extra workflow that imported Workers Builds checks is no longer needed, because the deployment jobs use their GitHub environments directly. The new documentation Worker does not need a Cloudflare Git integration.

### 4. Switch the documentation domain and deploy

1. Make sure the check on the migration pull request has passed and both secrets are set up.
2. In **Cloudflare → mietkartei.de → DNS → Records**, remove only the previous record **CNAME docs → oliverhennhoefer.github.io**. The root domain stays unchanged.
3. Merge the pull request into **main**. Under **Actions → Websites**, the first run builds and deploys both sites. Wrangler updates **mietkartei-de**, creates **mietkartei-de-docs** and registers `docs.mietkartei.de` as its custom domain.
4. Under **Workers & Pages → mietkartei-de-docs → Settings → Domains & Routes**, check that the custom domain exists and its certificate is active. Then open `https://docs.mietkartei.de/` and check the page, logos and links. The `workers.dev` address printed by Wrangler also lets you check the documentation Worker directly.
5. Once the documentation works through Cloudflare including HTTPS, remove the custom domain in the GitHub Pages settings and stop publishing the previous Pages site. You can then delete the old **github-pages** environment if you like.

An existing CNAME prevents registering a Cloudflare custom domain. Cloudflare then takes over DNS and the certificate; do not create a new CNAME pointing to `workers.dev`. The documentation domain may be briefly unreachable during the switch. Details are in [Cloudflare's guide to custom domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/).

## Ongoing deployment

The workflow [websites.yml](workflows/websites.yml) runs for pull requests and after a push to `main`. It detects the changed files and only builds or deploys the affected site:

| Change                                                                                                   | Homepage | Documentation |
| -------------------------------------------------------------------------------------------------------- | -------- | ------------- |
| `website/**`, `scripts/build_homepage.py`, `scripts/build_guides.py`, `scripts/build_reference_cases.py` | Yes      | No            |
| `CHANGELOG.md` and the release feed scripts in `.github/release/`                                        | Yes      | No            |
| `docs/**`, `zensical.toml`, `scripts/prepare_docs_assets.py`                                             | No       | Yes           |
| `assets/brand/**`, `.github/workflows/websites.yml`                                                      | Yes      | Yes           |
| Other files                                                                                              | No       | No            |

Deleted files and both sides of a rename are taken into account. The required check runs for every pull request; changes unrelated to the websites need no build. Pull requests deploy nothing and receive no Cloudflare secrets. After the merge, the checked output of the same workflow run is deployed. Production runs on the same branch are processed one after another in full; up to 100 runs can wait without displacing a run that was already waiting. Within one run, the two deployment jobs can run in parallel. For pull requests, a new run still replaces an outdated check.

For a full redeploy, choose **Actions → Websites → Run workflow → Branch: main**. The manual run builds and deploys both sites. On other branches it only checks the builds.

## Failures and rolling back to the previous hosting

Missing secrets or insufficient token permissions make the respective deployment job fail. A failure on one site does not prevent deploying the other, as long as the shared build check passed. Re-run the failed job after fixing the cause, or start the workflow on `main` again.

If the domain does not point to Cloudflare yet, first check that the old `docs` CNAME was removed and the custom domain was registered. To roll back to GitHub Pages, remove the custom domain from the documentation Worker and restore the previous CNAME with **DNS only** as well as the GitHub Pages domain. The previous Pages deployment stays available until the switch succeeds; future Pages deployments would also require restoring the earlier workflow.

## Deploying the app

**Demo.** Every push to `main` runs [App](workflows/app.yml). GitHub queues up to 100 pending runs on `main` so later pushes cannot displace a migration rehearsal. App checks all commits in each push for migration changes. Once **App checks** passes (lint, type check, unit tests, the end-to-end runs, the Docker test and [financial verification](../verification/README.md)), **Deploy demo** builds with `CLOUDFLARE_ENV=demo`, migrates only the demo database (`--env demo`) and deploys to `demo.mietkartei.de`. A manual run of **App** on `main` also deploys only the demo. Pull requests deploy nothing.

**Production.** Merging a release PR onto `main` bumps `app/package.json` alongside the [reviewed release notes](MAINTENANCE.md#publishing-a-release). Once **App** succeeds on that commit, [Release](workflows/release.yml) starts automatically (and can also be started manually from `main` as a fallback). The workflow creates the draft on that commit. **App** has already tested the production Worker and the Node server from the Docker image on that commit. Both test groups use the same artifacts. The demo has a separate build.

**Release** rehearses pending migrations against a fresh copy of the hosted database. **Deploy app** downloads the Worker and its assets from the successful App run into a temporary directory outside the checkout. It verifies the checksum before extracting the Worker there and checks the production bindings before using it. It checks that the candidate is still current, records a D1 Time Travel restore point, applies migrations and deploys to `app.mietkartei.de`. The hosted database is checked even if the deployment fails after migration. See [MIGRATIONS.md](MIGRATIONS.md).

Before changing production, [the release check](../app/scripts/check-release.js) opens a temporary authenticated Wrangler session with [remote service bindings](../app/scripts/release-bindings.jsonc) to the live app and homepage. The Cloudflare account must support remote bindings and the deployment token must be able to start a preview session and read Worker deployments and custom domains. The session calls `/health` to check that the binding reaches the live app and that the app can read D1. A failure here stops the release before production migrations. The current sign-in page and homepage feed can be repaired by the release, so their contents are checked only after their respective deployments. Keep the bot protection enabled. There is no public probe route or long-running monitoring Worker.

After deployment the app must return the expected package version and commit from `/health` and render the sign-in form at `/anmelden`. These checks run again before Docker promotion and GitHub publication, even when resuming a failed job. The Cloudflare API must also show the production domain on `mietkartei-app` with 100% of traffic on the version ID reported by Wrangler. Service bindings reach the deployed Workers directly. These checks cannot verify public DNS, TLS or how the firewall treats individual visitors. See [release failures and recovery](MAINTENANCE.md#release-failures-and-recovery).

Registration on the hosted app is closed: only the addresses in the Worker secrets `REGISTRATION_EMAILS` and `FREE_ACCOUNT_EMAILS` (separated by commas, semicolons or whitespace) can create an account, each once, and only through the link mailed to the address, so knowing a listed address is not enough. Without either secret nobody can, not even into an empty database. To let yourself or someone else in, run `npx wrangler secret put REGISTRATION_EMAILS` in `app/` and enter the addresses, or add the secret under **Workers & Pages → mietkartei-app → Settings → Variables and Secrets** as type **Secret**. While any address may register, the sign-in page links to `https://app.mietkartei.de/registrieren`.

### One-time setup

Complete these steps before merging the pull request that adds the job.

1. **Create the database.** In Cloudflare, open **Storage & Databases → D1 → Create database**, name it `mietkartei` and choose the location **Jurisdiction: European Union**. Alternatively run `npx wrangler d1 create mietkartei --jurisdiction eu` in `app/`. Enter the database ID shown afterwards as `database_id` in `app/wrangler.jsonc`. The ID is not a secret.
2. **Extend the token.** Edit the existing API token from step 1 above and add **Account → D1 → Edit**. The other permissions already cover the Worker and its custom domain.
3. **Check the Workers plan.** Hashing a password takes roughly 30 to 60 ms of CPU time, more than the 10 ms per request of the Workers Free plan, so sign-in and registration need **Workers Paid** (USD 5 per month).
4. **Release and check.** During the release, check under **Actions → Release** that **Deploy app** succeeds. Wrangler creates the Worker `mietkartei-app` and registers `app.mietkartei.de` as its custom domain. Then set `REGISTRATION_EMAILS` as described above and register at `https://app.mietkartei.de/registrieren`.

### Document storage

Complete these steps before merging the pull request that adds the R2 binding to `app/wrangler.jsonc`; without the bucket, `wrangler deploy` fails.

1. **Create the bucket.** In Cloudflare, open **Storage & Databases → R2 → Create bucket**, name it `mietkartei-documents` and choose the location **Jurisdiction: European Union**. Alternatively run `npx wrangler r2 bucket create mietkartei-documents --jurisdiction eu` in `app/`. The binding names the jurisdiction, so the bucket must be the EU one.
2. **Extend the token.** Edit the API token and add **Account → Workers R2 Storage → Edit**.

### Street map

Each property in the list shows a small street map, and a click opens an interactive map of all properties (Leaflet, with 256 px tiles from `/objekte/karte/z/x/y`); the Worker draws both as SVG from vector tiles of OpenStreetMap (an extract of Germany from the daily [Protomaps builds](https://maps.protomaps.com/builds/), a few GB). They live in the R2 bucket `mietkartei-map` (jurisdiction EU), which the deploy job creates when it is missing; app and demo share it. The **Map** workflow (`.github/workflows/map.yml`) fills it: it extracts Germany with `pmtiles extract`, uploads the archive in parts of 250 MiB under `map/<build date>/` and then `map/manifest.json`, which names them; a quarter of an hour later, once every instance reads the new manifest, it deletes the parts of the version before, so the bucket holds about 4 GB. It runs on the 2nd of every month and by hand under **Actions → Map → Run workflow**, in the `production` environment with the same Cloudflare token as the deploy. The Worker reads the manifest again every ten minutes. Until the first run, the list shows the outline map of Germany.

The position of a property comes from the public Nominatim server of OpenStreetMap (`GEOCODER_URL`), asked once per address in the background, one request per second as its usage policy requires. Only the address of the property is sent. Until a position is known, the map shows the area of the postal code. The list and the large map name OpenStreetMap as the source, as the ODbL requires. Name Nominatim (OpenStreetMap Foundation, UK) as a recipient of property addresses in the privacy policy.

### Public demo

**Deploy demo** uses the `demo` environment of `app/wrangler.jsonc`. The Worker `mietkartei-demo` has its own D1 database `mietkartei-demo`, its own R2 bucket `mietkartei-demo-documents` and `DEMO=true`. Visitors start a throwaway account with the demo data at `/demo`; demo accounts are deleted 24 hours after they were created, whenever someone starts a new demo. Mails stay in the database and are never sent. The job creates the bucket when it is missing; the database was created by hand and its ID is in `app/wrangler.jsonc`.

### Bot check on registration (Cloudflare Turnstile)

The registration form shows a Turnstile check once both keys are configured; without them it has none.

1. In Cloudflare, open **Turnstile → Add widget**, name it `mietkartei-app`, add the hostname `app.mietkartei.de` and choose the widget mode **Managed**.
2. Enter the site key as `TURNSTILE_SITE_KEY` under `vars` in `app/wrangler.jsonc`. The site key is public.
3. Store the secret key as a Worker secret: run `npx wrangler secret put TURNSTILE_SECRET_KEY` in `app/` and paste the key, or add it under **Workers & Pages → mietkartei-app → Settings → Variables and Secrets** as type **Secret**.
4. After the next deploy, open `https://app.mietkartei.de/registrieren` in a private window and check that the widget appears.

The demo's **Demo starten** button takes the same check, with its own widget and keys, because every demo writes some 3,000 rows to the demo's D1 database. Without the keys only the limits apply: 10 starts per minute and client address, and at most 50 new demos per hour across all visitors (`DEMO_STARTS_PER_HOUR` in `app/src/lib/server/demo-accounts.ts`).

1. Add a second Turnstile widget `mietkartei-demo` with the hostname `demo.mietkartei.de` and the mode **Managed**.
2. Enter its site key as `TURNSTILE_SITE_KEY` under `env.demo.vars` in `app/wrangler.jsonc`.
3. Store its secret key for the demo Worker: run `npx wrangler secret put TURNSTILE_SECRET_KEY --env demo` in `app/`, or add it under **Workers & Pages → mietkartei-demo → Settings → Variables and Secrets** as type **Secret**.
4. After the next deploy, open `https://demo.mietkartei.de/demo` in a private window and check that the widget appears and the demo starts.

### Optional two-factor authentication

Provision a separate stable `TOTP_KEY_SECRET` on the production Worker to offer enrollment. Generate it once with `openssl rand -base64 48` and set it with `npx wrangler secret put TOTP_KEY_SECRET` from `app/`. Store a protected copy outside the database. Keep it across deploys and restores. Test and demo must never share the production secret.

Migration 0101 adds an empty table per instance. It changes no current login. Take the normal pre-deployment D1 restore point and keep the previous Worker version. Account exports exclude authentication material. Losing or rotating the secret leaves existing factors enforced and requires recovery codes (decrypt failures are logged under `[second-factor]`). After any database rollback, review sessions and recovery codes consumed since the restored point. A rollback to a version predating 0101 cannot enforce second factors, so take sign-in offline before such a rollback if anyone has enrolled. If an owner loses both authenticator and all recovery codes, verify their identity out of band and clear their row with `npx wrangler d1 execute DB --remote --command "DELETE FROM user_factors WHERE user_id = (SELECT id FROM users WHERE email = '...');"` from `app/`.

### Mails (Resend)

The app sends password reset links, invitations and the confirmation of a new email address through [Resend](https://resend.com). `MAIL_TRANSPORT=resend` and the sender `MAIL_FROM=noreply@mietkartei.de` are plain `vars` in `app/wrangler.jsonc`; the API key is a Worker secret. The Worker refuses `MAIL_TRANSPORT=console`, which would write the links into its logs. Until the key is set, inviting someone or changing an email address fails with an error page, and reset links are not sent: the reset form answers as always, because its answer must not tell which addresses have an account, and the Worker log names the failure.

1. In Resend, open **Domains → Add Domain**, enter `mietkartei.de` and choose the region **Ireland (eu-west-1)**. Add the DNS records Resend shows in the Cloudflare DNS of `mietkartei.de` and wait until Resend marks the domain as verified.
2. Open **API Keys → Create API Key**, name it `mietkartei-app`, choose the permission **Sending access** and restrict it to the domain `mietkartei.de`. Resend shows the key only once.
3. Store the key as a Worker secret: run `npx wrangler secret put MAIL_API_KEY` in `app/` and paste the key, or add it under **Workers & Pages → mietkartei-app → Settings → Variables and Secrets** as type **Secret**.
4. After the next deploy, request a reset link for your own address at `https://app.mietkartei.de/passwort-vergessen` and check that the mail arrives.

Links in mails point to the host Cloudflare routed the request to, so the hosted app needs no `ORIGIN`.

### Consumer price index (Destatis)

Index rent proposals need the Verbraucherpreisindex. The app fetches it from the GENESIS web service of Destatis (table 61111-0002, base year 2020 = 100) into one table shared by all accounts. Opening the VPI settings or the Miethöhe tab of a lease triggers a due refresh. For active residential indexed leases the hourly job also checks before sending reminders. Both paths share the six-hour cache. GENESIS has no guest access, so the app needs the API token of a free GENESIS account. Without a token no fetch runs. Without VPI values the app shows the annual reminder and refuses index proposals.

1. Register at [genesis.destatis.de](https://genesis.destatis.de) and sign in.
2. Open **Webservice-Schnittstelle (API)**, which GENESIS shows to signed-in users, and copy the API token.
3. Store it as a Worker secret: run `npx wrangler secret put GENESIS_API_TOKEN` in `app/` and paste the token, or add it under **Workers & Pages → mietkartei-app → Settings → Variables and Secrets** as type **Secret**. For index proposals in the demo, add the same secret to `mietkartei-demo` (`npx wrangler secret put GENESIS_API_TOKEN --env demo`).
4. After the next deploy, open `https://app.mietkartei.de/einstellungen/vpi`. The table fills within seconds; a failed fetch is shown on the page with the answer of Destatis and retried 30 minutes later.

The page names Destatis as the source with the Datenlizenz Deutschland – Namensnennung – Version 2.0, as the license requires.

### Mitteilungen (Web Push)

The app shows Hinweise as notifications of the browser or of the app on the home screen (Web Push). The server encrypts every message for one browser (RFC 8291) and signs the request to the browser's push service with its VAPID key (RFC 8292). Without the key the settings offer no Mitteilungen; everything else works.

1. Create the key and copy it to the clipboard (macOS): `openssl ecparam -name prime256v1 -genkey -noout | openssl pkcs8 -topk8 -nocrypt | pbcopy`
2. Add it under **Workers & Pages → mietkartei-app → Settings → Variables and Secrets** as type **Secret** named `VAPID_PRIVATE_KEY`, or pipe the same command into `npx wrangler secret put VAPID_PRIVATE_KEY` in `app/` after `npx wrangler login`. Line breaks may be lost when pasting; the app reads the key either way. Clear the clipboard afterwards (`pbcopy < /dev/null`).
3. Never change the key: browsers subscribe with its public half, and every device subscribed with the old key stops receiving Mitteilungen until its owner turns them on again. The demo needs no key, as it sends nothing.

### Bankabruf (Enable Banking)

The Bankabruf fetches the booked transactions of a bank account through [Enable Banking](https://enablebanking.com), which holds the PSD2 licence for account information. The landlord authorizes the access once at their bank; the app stores the session in `bank_connections` and fetches new transactions when someone opens **Bank → Umsätze**, at most every six hours per bank account, or at once with **Jetzt abrufen**. There is no scheduled job. Without `ENABLE_BANKING_APP_ID` and `ENABLE_BANKING_PRIVATE_KEY` the app shows nothing of it, and with `BANK_SYNC_EMAILS` only the accounts whose owner has one of its addresses see it.

The hosted app runs the application in restricted mode and offers the Bankabruf only to the family's own account, through `BANK_SYNC_EMAILS`. Enable Banking's terms allow restricted mode only for the personal use of private individuals and only for accounts that belong to the person who linked them in the control panel, so the account holder registers the application in their own control panel. Subscribers get no Bankabruf until there is a contract with Enable Banking.

1. **Application.** The holder of the family's bank account signs up in the [Enable Banking control panel](https://enablebanking.com/cp/applications) and register an application for the environment **Production**, with the redirect URL `https://app.mietkartei.de/bank/abruf`. Let the control panel generate the key pair; it downloads the private key as a `.pem` file and shows the application id.
2. **Restricted mode.** Until a contract with Enable Banking is signed, the application runs in restricted mode: it works, but only for bank accounts linked in the control panel (**Activate by linking accounts**). Link the bank account the family's mietkartei account fetches.
3. **Accounts first.** In `app/`, run `npx wrangler secret put BANK_SYNC_EMAILS` and enter the address the owner of the family's mietkartei account signs in with. Several addresses are separated by commas, semicolons or whitespace; the list is compared with the owner's current address, like `FREE_ACCOUNT_EMAILS`. Set it before the two secrets of step 4, or every landlord sees a Bankabruf that fails at their bank in the meantime. Never delete it while restricted mode lasts.
4. **Secrets.** In `app/`, run `npx wrangler secret put ENABLE_BANKING_APP_ID` and paste the application id, then `npx wrangler secret put ENABLE_BANKING_PRIVATE_KEY` and paste the whole `.pem` file (PKCS#8, `-----BEGIN PRIVATE KEY-----`). Line breaks may also be written as `\n`.
5. **Check.** After the deploy, open **Bank → Konten**, choose **Einrichten** for an account, authorize at the bank and come back. The account then shows the bank, how long the authorization lasts and when it last fetched; a failure shows the answer of Enable Banking.

### Chat assistant

The help assistant at the bottom right of the app answers questions about using mietkartei and about renting from the documentation (`docs/`) and the guides (`website/ratgeber/`), which the build bundles. Each question goes with the earlier turns of the chat and the matching sections of the documentation to the provider of `ASSISTANT_PROVIDER` (`anthropic`, `openai` or `gemini`), never data of the account. Before the first question, each user agrees in the chat; the consent is stored per user with provider and notice version (`assistant_consents`). Every account gets 50 questions per month (`ASSISTANT_MONTHLY_LIMIT`, counted in `assistant_usage`), a demo account 2 in all. On top of that, the whole instance answers at most 1000 questions per day, the demo 200 (`ASSISTANT_DAILY_LIMIT`, counted in `assistant_budget`), so a flood of new or demo accounts cannot run up the bill; past it, the demo gives its fixed text and the app asks to come back tomorrow. Without `ASSISTANT_PROVIDER` and `ASSISTANT_API_KEY` the app shows no assistant. Users hide it for themselves under **Einstellungen → Darstellung**.

Under **Einstellungen → Zugänge** the owner sets what the assistant may do in the account: `help` (documentation only, the default), `read` or `write` (`accounts.assistant_role`). The two latter need the owner's consent that the account's data goes to the provider (`assistant_consents` with scope `data`), and the users agree again in the chat to the notice that says so. With them, the assistant works through the operations of the API and MCP server (`src/lib/server/assistant/tools.ts`, two meta tools `search_tools` and `call_tool`); a change waits in `assistant_actions` until the user confirms it in the chat and then runs and is audited as that user. With `ASSISTANT_KEY_SECRET` set, owners can also store their own provider key there (AES-GCM, `assistant_keys`), which lifts the monthly and daily limits; the instance needs no provider key of its own for that.

Complete these steps only after the privacy policy and the processing agreement name the provider, and after subscribers were told of the new sub-processor four weeks ahead (§ 6 of the processing agreement).

1. **Key.** Create an API key at the provider (for Anthropic in the Console under **API Keys**), in a workspace of its own with a monthly spend limit, a few euros above what the daily limit allows (1000 short answers with the default model cost about a euro). The spend limit is the last guard if everything in the app fails. For Gemini, create the key in a Google Cloud project with an active billing account (with a budget alert): only the paid Gemini API keeps prompts out of training, and Google's terms require it for an app used in the EEA.
2. **Provider.** Set `ASSISTANT_PROVIDER` under `vars` in `app/wrangler.jsonc` (app.mietkartei.de uses `"gemini"`; the privacy policy and the processing agreement name its provider, so change them with it). `ASSISTANT_MODEL` picks another model than the small default of `src/lib/server/assistant/providers.ts`.
3. **Secret.** In `app/`, run `npx wrangler secret put ASSISTANT_API_KEY` and paste the key, or add it under **Workers & Pages → mietkartei-app → Settings → Variables and Secrets** as type **Secret**.
4. **Own keys (optional).** To let accounts store their own provider key, run `npx wrangler secret put ASSISTANT_KEY_SECRET` and paste a long random string (`openssl rand -base64 48`). Never change it afterwards: stored keys become unreadable and their owners have to enter them again.
5. **Demo.** The demo shows the assistant without a key, answering every question with a fixed text about how it works in an account of one's own. For two real answers per visitor, add the same variable under `env.demo.vars` and the key with `npx wrangler secret put ASSISTANT_API_KEY --env demo`.
6. **Check.** After the deploy, open the assistant, tick the consent and ask a question. A failure at the provider is logged with its status code only, never with the question.

When the notice in the consent step or the privacy policy changes what goes where, raise `CONSENT_VERSION` in `src/lib/server/assistant/index.ts`, so everyone is asked again.

### Subscription (Stripe)

The hosted app charges a monthly subscription through Stripe Checkout and the Stripe Customer Portal. Every account has a 30-day trial; once it ends, `BILLING_REQUIRED` decides whether an account without a running subscription can only read. The app shows nothing about billing until both `STRIPE_SECRET_KEY` and `STRIPE_PRICE_ID` are set, so it can be deployed before Stripe is ready. Set everything up in **test mode** first (the toggle in the Stripe dashboard); live mode repeats the same steps with live keys.

1. **Product and price.** In Stripe, open **Product catalog → Add product**, name it `mietkartei` and add one **recurring** price, **monthly**, in **EUR**, at **5.00** with the tax behavior **inclusive**, since the advertised price includes VAT. Do not add a trial to the price: the app passes the rest of the 30-day trial to Checkout. The app reads the amount from Stripe for the subscription page, so a new amount needs a new price, not a code change. Note the price ID (`price_…`).
2. **Customer Portal.** Open **Settings → Billing → Customer portal** and allow customers to update their payment methods, view their invoice history and cancel their subscription. Leave switching plans off; the owner picks the plan in Checkout. Fill in the business information with the links to the privacy policy and terms, and save.
3. **Webhook.** Open **Developers → Webhooks → Add endpoint** with the URL `https://app.mietkartei.de/api/webhooks/stripe` and the events `checkout.session.completed`, `customer.subscription.updated` and `customer.subscription.deleted`. Other events are only recorded and change nothing. Note the signing secret (`whsec_…`).
4. **API key.** Open **Developers → API keys → Create restricted key**, name it `mietkartei-app` and grant **Write** on Customers, Checkout Sessions, Customer portal and Subscriptions and **Read** on Prices; everything else stays **None**. The standard secret key works too, but can do far more than the app needs. Stripe shows the key only once.
5. **Secrets.** In `app/`, run `npx wrangler secret put STRIPE_SECRET_KEY` and paste the key from step 4, then `npx wrangler secret put STRIPE_WEBHOOK_SECRET` and paste the signing secret from step 3. Alternatively add both under **Workers & Pages → mietkartei-app → Settings → Variables and Secrets** as type **Secret**. Never put either into `app/wrangler.jsonc`.
6. **Price ID.** Enter the price ID from step 1 as `STRIPE_PRICE_ID` under `vars` in `app/wrangler.jsonc`. The price ID is not a secret. This switches the subscription on with the next deploy.
7. **Check.** After the deploy, open `https://app.mietkartei.de/abo`, choose **Abo abschließen** and pay with the test card `4242 4242 4242 4242`. Under **Developers → Webhooks**, the deliveries to the endpoint must answer 200, and the page must show the subscription as **Aktiv**. **Abo verwalten** opens the Customer Portal.
8. **Read-only after the trial.** Add `"BILLING_REQUIRED": "true"` under `vars` only when accounts without a subscription should become read-only after their trial. Without it the app only shows a notice. Reading, the export, signing out, changing the name, email address or password and deleting the account always work.

9. **One trial per address.** Run `npx wrangler secret put TRIAL_FINGERPRINT_KEY` in `app/` and enter a long random string (for example from `openssl rand -hex 32`). Every new account then stores an HMAC of its owner's address, lowercased, without a `+tag` and, at Gmail, without dots. The row outlives the account, so an address that registers again, after deleting its account or with such a variant, starts without a trial. Rows are deleted after two years. Without the secret every new account gets a trial. Changing the key forgets all earlier trials.
10. **Free accounts.** For family and friends, run `npx wrangler secret put FREE_ACCOUNT_EMAILS` and enter the owners' addresses, separated by commas, semicolons or whitespace. Such an account shows no trial, no notice and never turns read-only; the subscription page calls it free and refuses Checkout. Removing an address ends it: the account falls back to its trial or subscription. The list is compared with the owner's current address, so after an owner changes their email address, put the new one into the secret as well. Managers invited into an account never pay, so they need no entry. An address in this secret may also register without an entry in `REGISTRATION_EMAILS`.
11. **Yearly plan.** It is optional and appears on the subscription page once its price ID is set under `vars` in `app/wrangler.jsonc`. Add a second **recurring** price, **yearly**, in **EUR**, at **45.00** with the tax behavior **inclusive**, to the `mietkartei` product and enter its ID as `STRIPE_YEARLY_PRICE_ID`; the page then offers **Monatlich abschließen** and **Jährlich abschließen**. The app remembers the price of every subscription, also after it ends. Like `STRIPE_PRICE_ID`, it is read from Stripe for the amount shown, so it needs **Read** on Prices only.
12. **Promotion codes.** Checkout offers a field for promotion codes. Create them in the Stripe dashboard under **Product catalog → Coupons**: a coupon sets the discount (a percentage or an amount) and how long it lasts (once, a number of months, forever; 100 % for three months gives three free months after the trial), and its promotion codes set the code customers type, with limits on redemptions, an expiry date and **First-time order only**. Stripe checks every code; the app never sees one.

Deleting an account cancels every subscription of its Stripe customer first. If Stripe does not answer, the account is not deleted and the owner is asked to try again.

Checkout and the Customer Portal send the owner back to the host Cloudflare routed the request to, so the hosted app needs no `ORIGIN` for them either. The app keeps the id of every webhook event it processed for 30 days, well past Stripe's three days of retries, and then deletes it. An account has one Checkout session at a time: opening Checkout again reuses the open one. Should a second subscription reach the webhook all the same while the first still bills, the app cancels the second at once and notes it in the account's change log; a payment already taken for it has to be refunded in the Stripe dashboard.
