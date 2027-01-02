# Architecture

How mietkartei is built and why, for people who change the code. The structure follows [arc42](https://arc42.org), kept short.

This page describes what rarely changes: boundaries, rules and decisions. It names no version numbers, counts or complete lists of features, because the code and the guides linked here are the source for those. Update it in the pull request that changes one of its statements, for example a new external service, a new way to write data or a new deployment target.

## 1. Goals

mietkartei lets private landlords in Germany manage their rentals: leases, rent accounts, operating cost statements, deposits, deadlines, documents and tax figures. The features are listed in the [README](../README.md).

The qualities that shape the design:

| Quality | What it means here |
| --- | --- |
| Correct amounts | A statement or a rent account holds up in front of a tenant. No cent is lost or invented. |
| Data survives | Every update keeps all existing data, on every kind of installation. |
| Privacy | An account never sees the data of another one. Outside services get only what their purpose needs. |
| Simple to host | One container and one directory are enough. Every outside service is optional. |
| Traceable | A landlord can see who changed what, and an approved statement stays as it was sent. |

## 2. Constraints

- **Two runtimes.** The same code runs on Node.js and on Cloudflare Workers. A library or an API that exists on only one of them needs an adapter.
- **SQLite dialect on both.** Cloudflare D1 has no interactive transactions and allows at most 100 bound parameters per statement.
- **German law** sets most of the rules (BGB, BetrKV, HeizKV, CO2KostAufG, EStG). Comments name the section a rule comes from.
- **Languages.** The interface, the user guides and the paths of pages are German, the code is English. The terms are fixed in [CONTRIBUTING.md](../CONTRIBUTING.md#sprachen-und-fachbegriffe).
- **Licence.** AGPL-3.0, also for the hosted variant.

## 3. Context

```mermaid
flowchart LR
    landlord["Landlord, co-manager, viewer"] -->|browser| app
    guest["Tenant, applicant, appointment guest"] -->|secret link| app
    ai["AI assistants, own scripts"] -->|"MCP, REST"| app
    calendar["Calendar apps"] -->|secret feed link| app

    app(["mietkartei"])

    app -->|"consumer price index, base rate"| stats["Destatis, Bundesbank"]
    app -->|bank transactions| bank["Enable Banking"]
    app -->|property address| geo["Nominatim"]
    app -->|mails, notifications| msg["Resend, push services, webhooks"]
    app -->|import of documents| dms["Paperless-ngx"]
    app -->|chat| llm["Language model provider"]
    app -->|subscription, bot check| hosted["Stripe, Turnstile"]
```

- Guests have no account. The token in the link is their credential.
- Most services stay off until they are configured. [`env.ts`](../app/src/env.ts) describes every variable and what happens without it.
- Stripe is used by the hosted variant only, Turnstile by it and by the demo.
- PDF files and scans are read in the browser by default ([`pdf-reader.ts`](../app/src/lib/pdf-reader.ts), [`ocr-reader.ts`](../app/src/lib/ocr-reader.ts)), not by an outside service. Extracted text or page images are sent to a configured language model provider only when the user explicitly opts in after consent (e.g., AI document extraction or chat attachments).

## 4. Solution strategy

| Goal | Approach |
| --- | --- |
| Correct amounts | Amounts are integer cents. The rules are pure functions, tested on their own, and some of them are [checked against a formal model](../verification/README.md). |
| Data survives | Migrations keep every row and value. CI replays them on filled databases, see [MIGRATIONS.md](MIGRATIONS.md). |
| Privacy | Queries scope rental data to the current account, directly or through a parent record. |
| Simple to host | One process with one SQLite file, documents as files next to it, no separate worker, queue or cache. |
| One set of rules | Forms, REST API, MCP server and chat assistant go through the same code when they write. |

## 5. Building blocks

```mermaid
flowchart TD
    hooks["hooks.server.ts<br/>session, CSRF, limits, roles"] --> routes
    routes["routes<br/>load functions, form actions, endpoints"] --> forms["lib/forms<br/>parse and validate input"]
    routes --> server["lib/server<br/>queries, commands, integrations"]
    routes --> api["lib/server/api<br/>operations for REST and MCP"]
    api --> server
    api -.->|runs form actions| routes
    assistant["lib/server/assistant<br/>chat"] --> api
    routes --> assistant
    server --> domain["lib/domain<br/>rules and calculations"]
    server --> db[("db<br/>SQLite or D1")]
    server --> storage[("storage<br/>directory or R2")]
```

All paths are below [`app/src`](../app/src).

| Block | Responsibility | Rules |
| --- | --- | --- |
| `hooks.server.ts` | Runs before every request: CSRF check, database, session, rate limits, read-only roles, security headers | New public paths are listed here, everything else needs a session. |
| `routes` | Pages, form actions and endpoints | Thin: check access, parse, call `lib/server`, redirect. |
| `lib/forms` | Turns form data into typed input or German error messages | Used by the pages and by the CSV import. |
| `lib/domain` | Rent, statements, heating, deposits, tax, letters | Pure: takes everything as arguments. Imports nothing but types from `lib/server`. |
| `lib/server` | Loads rows, calls the domain, writes changes, talks to outside services | Queries belong here. A few routes still query directly. |
| `lib/server/db` | [Schema](../app/src/lib/server/db/schema.ts), drivers, batches, dependents of a deleted row | Everything that differs between SQLite and D1 stays in here. |
| `lib/server/api` | The operations of the REST API, which are also the tools of the MCP server | See [section 6](#a-change-through-the-api). |
| `lib/components` | Shared Svelte components | Import only types from `lib/server`. |

Outside the app: [`docs`](../docs) (user guides), [`website`](../website) (homepage) and [`verification`](../verification) (formal model) are built and checked separately.

## 6. Runtime view

### A change through a form

```mermaid
sequenceDiagram
    participant B as Browser
    participant H as Hook
    participant A as Form action
    participant S as lib/server
    participant D as Database
    B->>H: POST form
    H->>H: CSRF, session, limits, role
    H->>A: request with user and account
    A->>A: parse with lib/forms
    A->>S: command with audit context
    S->>D: read rows of the account
    S->>S: calculate with lib/domain
    S->>D: runBatch: change and audit entry
    A-->>B: redirect, or 400 with messages
```

The change and its line in the audit log are written in one batch, so neither exists without the other.

### A change through the API

[The operation registry](../app/src/lib/server/api/operations.ts) describes REST routes and MCP tools. Discovery and execution both check what the caller may do. File downloads can use REST exclusively. The built-in chat exposes a subset and waits for the user to confirm a proposed write.

For new workflows, put validation and changes in a server function that accepts the database, the authenticated account and actor, and typed arguments. Call it from the form and the agent operation. Keep transport-specific details such as redirects, multipart files and MCP tool results in the adapters. Return the affected record ID so a client can read the result. Document how to retry a write safely.

Many existing operations still [run the form action](../app/src/lib/server/api/page-actions.ts). A form field rename must update the corresponding adapter. When moving a workflow to a shared server function, preserve the original permission, account checks, validation and audit behavior.

[The surface tests](../app/src/lib/server/api/surface.spec.ts) compare the actual form actions against the registry and explicit review lists. They also flag new server pages and standalone endpoints. For a changed workflow, check the following before updating the inventory.

- Can an agent discover the record, read all relevant fields, apply the change and verify the result with its granted rights?
- What happens on a retry, an obsolete review or a reference to another account? Can an omitted field unintentionally clear a value?
- Which actions require a person, a separate grant, a guest link or the original file? Record those boundaries in the user guide and test the refusal as well as the permitted call.

The inventory detects unreviewed changes. Functional tests establish what agents can actually do.

### An operating cost statement

```mermaid
stateDiagram-v2
    [*] --> Draft
    Draft --> Draft: recomputed on every view
    Draft --> Approved: results are frozen, balances posted
    Approved --> Draft: correction starts a new version
    Approved --> [*]
```

A draft stores no result. [Approval](../app/src/lib/server/statements.ts) stores the result per lease, and the letter is always printed from it, so later changes to a lease or a cost item do not alter a statement that was sent. An approved version is never changed.

### Scheduled jobs

Neither runtime can call into the app from outside a request. [`server.js`](../app/server.js) (timer) and [`worker.js`](../app/worker.js) (cron trigger) therefore post to `/api/jobs` every hour, with a token that never leaves the process. Each job runs on its own, so one failure does not hold back the others.

Pages can trigger a refresh of shared public data such as the consumer price index. The app records the last attempt to avoid repeated requests. See [the hourly job handler](../app/src/routes/api/jobs/+server.ts) for the tasks that also run without a page visit.

## 7. Deployment

```mermaid
flowchart LR
    subgraph self["Self-hosted with Docker or Node.js"]
        node["Node.js process"] --> file[("SQLite file")]
        node --> dir[("documents directory")]
        node --> copies[("daily copies")]
    end
    subgraph cf["Cloudflare: hosted variant, demo, own copy"]
        worker["Worker"] --> d1[("D1")]
        worker --> r2[("R2")]
    end
```

`DEPLOY_TARGET` picks the target at build time, and the bundle contains only the driver of that target. Migrations run at startup on Node.js and before the deployment on Cloudflare. The hosted variant, the demo and a self-hosted copy differ only in configuration.

Guides: [self-hosting for users](../docs/selbst-hosten.md) (German), [small server](SELF_HOSTING.md), [Cloudflare](DEPLOYMENT.md), [releases](MAINTENANCE.md#publishing-a-release).

## 8. Cross-cutting concepts

- **Accounts.** Commands get the current `accountId` from the session or API key. Most tables with rental data store it directly. For a link such as `lease_tenants`, check the account of the linked records. Public reference data such as the consumer price index is shared across accounts. Tests use a second account to check isolation.
- **Roles.** Owner, manager and viewer. The hook refuses writes by viewers in one place. What only the owner may do is checked with `requireOwner`.
- **Money and dates.** Integer euro cents and `YYYY-MM-DD` strings. Splitting an amount goes through [`money.ts`](../app/src/lib/money.ts), so that the parts add up to the whole.
- **Writing.** Changes of several statements go through [`runBatch`](../app/src/lib/server/db/batch.ts), long lists through the chunk helpers next to it.
- **Deleting.** No foreign key has a delete action. [`dependents.ts`](../app/src/lib/server/db/dependents.ts) says what goes along or loses its link.
- **Derived data is not stored.** Deadlines, analysis and tax figures are computed when they are shown. The exceptions are approved statements and the monthly rent charges, which are [kept in line](../app/src/lib/server/ledger.ts) with the lease and its rent history.
- **Integrity.** Rules that the schema cannot express are queries in [`integrity.ts`](../app/src/lib/server/integrity.ts). They run in tests, after deployments and every night on the hosted databases.
- **Errors.** Expected problems return German messages to the form. A conflict with a simultaneous change becomes a 409 that asks the user to reload.
- **Outside services** are called with plain `fetch`, without an SDK per provider, so that the same code runs on both targets.
- **Export and restore.** An account can move between installations as a ZIP file, also from an older version, see [EXPORT_FORMAT.md](EXPORT_FORMAT.md).

## 9. Decisions

| Decision | Reason | Price |
| --- | --- | --- |
| One codebase for Node.js and Cloudflare | Self-hosting and the hosted variant get the same features and fixes | Everything has to work, and is tested, on both |
| SQLite and D1 instead of a database server | One file to back up, nothing else to run | No interactive transactions on D1, so writes are prepared first and sent as one batch |
| Pure domain functions | Legal and money rules can be tested without a database | The server module has to load everything beforehand |
| API and MCP run the form actions | No second implementation of checks and follow-up work | Form field names are part of the API |
| Results frozen on approval | A sent statement can be reproduced | A correction needs a new version |
| No delete actions on foreign keys | Rebuilding a table in a migration used to delete the rows that depended on it | Every new foreign key needs an entry in `dependents.ts` or its spec |
| Letters built with `pdf-lib` and standard fonts | Runs on Workers, no browser needed on the server | Layout in code, characters limited to the encoding of these fonts |

New decisions with lasting effect get a row here. The discussion stays in the issue or pull request.

## 10. Quality checks

| Quality | Checked by |
| --- | --- |
| Correct amounts | Unit tests in `lib/domain`, [reference cases](../app/src/lib/domain/reference-cases.ts), [formal verification](../verification/README.md) |
| Data survives | [`migrations.spec.ts`](../app/src/lib/server/db/migrations.spec.ts), upgrade of a filled Docker installation, rehearsal on a copy of the hosted database |
| Same behaviour on both targets | End-to-end tests with [Playwright](https://playwright.dev) against Node.js and the Cloudflare runtime |
| Usable for everyone | [Browser journeys](#browser-journeys) with keyboard and WCAG checks |

The commands are in [app/README.md](../app/README.md#prüfen).

### Browser journeys

The end-to-end tests cover the features in Chromium. The [journeys](../app/e2e/journeys.spec.ts) use Playwright as well, but follow a few complete paths through Chromium, Firefox and WebKit, at phone and desktop size, in light and dark mode. Along the way they check the widths of pages and fields, operation by keyboard and the WCAG rules that [axe](https://github.com/dequelabs/axe-core) can test. These three journeys were chosen to cover the main entry points and high-stakes flows without repeating the full Chromium suite: the public demo and annual statement approval, routine monthly rent matching, and the unauthenticated tenant portal across two sessions.

| Journey | Path |
| --- | --- |
| Tenant turnover | The landlord starts the demo, checks the statement for a year with a change of tenants and approves it. |
| Rent payment | The landlord assigns a bank transaction to the lease that the app suggests. |
| Question about a statement | A tenant without an account asks in the tenant portal, the landlord publishes an answer, and the tenant sees it. |

They run in a [workflow of their own](workflows/journeys.yml) on pull requests that change the interface, the build or these tests.

## 11. Risks

- **The law changes.** Limits, rates and deadlines are part of the code. A change needs a release, and self-hosted installations only get it when they update.
- **The two targets can drift apart.** Code that is only tried on one of them may fail on the other, for example because of the parameter limit of D1.
- **Tight coupling of API and forms.** A renamed field can break an operation. The [tests of the operations](../app/src/lib/server/api/operations-workflows.spec.ts) check that each one still finds its form action.
- **Young sign-in.** It is the project's own, and [app/README.md](../app/README.md) still advises running the app only on a private network.

## 12. Glossary

The German terms, their names in the code and their meaning are in [CONTRIBUTING.md](../CONTRIBUTING.md#sprachen-und-fachbegriffe).
