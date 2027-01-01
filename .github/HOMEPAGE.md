# Maintaining the public homepage

The public homepage at `https://mietkartei.de/` is written for private landlords, many of them between 40 and 70. Keep the text large (16 to 21px for body copy) and factual, with generous whitespace. The centred hero leads with the demo and links to the pricing page in the second button. A static screenshot of the Auswertung follows, then four facts and the four yearly tasks with their screenshots, starting with the Nebenkostenabrechnung. The rest of the page covers the other areas of the app, a sample chat with Claude, four promises about data and the steps to get started.

The screenshot and links work without JavaScript. `website/assets/highlighter.js` highlights text and handles navigation between the yearly tasks on desktop. On the reference case pages, `website/assets/rechenbeispiele.js` shows one step at a time. Without it, all steps appear one below the other. Cloudflare injects its Web Analytics beacon into every page. The Content-Security-Policy in `website/_headers` allows it (`static.cloudflareinsights.com`, reporting to `cloudflareinsights.com`), and the privacy policy describes it.

## Preview

Run the following commands in the repository root with Python 3:

```sh
python3 scripts/build_homepage.py
python3 -m http.server 8002 --bind 127.0.0.1 --directory dist/homepage
```

Then open [http://127.0.0.1:8002](http://127.0.0.1:8002). Rebuild the output after changes. Check the page at 1440, 1024 and 390 pixels wide in light and dark mode, that nothing scrolls sideways, and the links.

With the preview running, use `node --test scripts/homepage.test.mjs` in a second terminal at the repository root to check the demo links, the figures in the guide against the reference case, and keyboard navigation through the four yearly tasks. The tests use the [app's Playwright and Chromium](../app/README.md). Set `HOMEPAGE_PORT` for a different preview port or `PLAYWRIGHT_CHROMIUM_PATH` for a local Chromium executable.

On desktop, Tab reaches the four buttons under the screenshot. Enter or Space moves focus to the chosen heading, including when reduced motion is enabled. Scrolling updates the current button without moving focus. On smaller screens and without JavaScript, each screenshot appears beside its description or below it and the buttons stay out of the tab order.

## Files

| Path | Purpose |
| --- | --- |
| `website/index.html` | Public German homepage |
| `website/_header.html`, `website/_footer.html` | The one header and footer of every page; the build puts them in place of the `<!-- header -->` and `<!-- footer -->` markers and marks the footer link of the page itself |
| `website/preise/index.html`, `website/fragen/index.html` | Pricing and FAQ pages |
| `website/nebenkostenabrechnung/index.html` | The page on the operating cost statement (Nebenkostenabrechnung), the product's main search term: steps, checks, reference cases with their sample PDFs (filled in at the `<!-- reference-cases -->` marker by `scripts/build_reference_cases.py`), a comparison with an Excel template and an FAQ whose `FAQPage` JSON-LD the build adds, as for `/fragen/`. Its buttons open the demo on a finished statement (`/demo?ziel=abrechnung`) |
| `website/rechenbeispiele/faelle.json` | The reference cases (Rechenbeispiele) with the app's result for each; written by `reference-cases.spec.ts` in `app/`, which keeps it in step with the app |
| `website/rechenbeispiele/_layout.html` | Page frame for the pages of the reference cases |
| `website/assets/rechenbeispiele.js` | Shows one step of a reference case at a time |
| `website/rechenbeispiele/muster/*.pdf` | The sample statement (Muster-Nebenkostenabrechnung) of each reference case, the letter the app prints for the case's `sample` lease; written by `UPDATE_SAMPLES=1 npx vitest run reference-samples` in `app/`, whose test fails when a PDF is out of date. The build publishes each as `/rechenbeispiele/<slug>/muster-nebenkostenabrechnung.pdf` |
| `website/impressum/index.html` | Legal notice (Impressum) with provider and contact details |
| `website/auftragsverarbeitung/index.html` | Data processing agreement (Art. 28 GDPR) between landlords and mietkartei for the hosted app; keep its subprocessors and measures in step with the privacy policy |
| `website/datenschutz/index.html` | Privacy policy (Datenschutzerklärung) for the websites, the hosted app and the demo; keep it in step when the app stores new personal data or uses a new service |
| `website/styles.css` | Styles, including light and dark colors |
| `website/assets/screenshots/` | Run `npm run screenshots` in `app/` to capture the 1600 × 1000 screenshots. These include full screens (Auswertung, Mietkonto and the draft statement) and enlarged details (Rendite, a bank transaction and a tenant’s share of the operating cost statement). The homepage and social preview share `auswertung.png`. When replacing it, check that the homepage crop ends below the annual chart. Keep the numbers in the sample chat in `website/index.html` in step with the demo data |
| `website/ratgeber/*.md` | Guides, one Markdown file per guide; the file name is the URL slug |
| `website/ratgeber/_layout.html` | Page frame for the guide index and the guides |
| `website/_headers` | HTTP response headers for Cloudflare |
| `website/_redirects` | Permanent redirects for moved pages, such as the former `/neuigkeiten/` URLs |
| `website/robots.txt` | Instructions for search engines, pointing to the sitemap |
| `website/sitemap.xml` | List of the public pages; add every new page here |
| `website/llms.txt` | Plain-text summary of the product for AI assistants and AI search ([llms.txt](https://llmstxt.org/)); links every page of the documentation, which `scripts/check_references.py` checks |
| `website/.well-known/security.txt` | Security contact per [RFC 9116](https://www.rfc-editor.org/rfc/rfc9116); the build fails 30 days before its `Expires` date, so move it a year ahead then. The docs (with their own `Canonical`), the app and the demo serve the same file, and self-hosted instances serve it without `Canonical` |
| `website/assets/social.png` | Preview image (1200×630) for links shared on social media and in messengers, used by the homepage, guides, docs and app; rendered by `npm run social-images` in `app/` |
| `website/assets/social-nebenkostenabrechnung.png` | Preview image (1200×630) of the Nebenkostenabrechnung page and the worked examples; rendered by the same script |
| `website/wrangler.toml` | Cloudflare Worker and custom domain |
| `scripts/build_homepage.py` | Builds the public output with the shared assets |
| `scripts/build_guides.py` | Renders the guide pages, the RSS feed and their sitemap and `llms.txt` entries |
| `scripts/build_reference_cases.py` | Renders the pages of the reference cases from `faelle.json` and fills them in on the Nebenkostenabrechnung page |
| `.github/workflows/websites.yml` | Checks and deploys homepage and documentation |
| `dist/homepage/` | Generated output; not committed |

The build copies only the listed public files, the homepage screenshots (linked with a content hash, so a retaken screenshot bypasses the one-day cache of `/assets/`), the black and white register symbols and wordmark combinations, the favicon and the original font with its OFL license. The font and brand SVGs are maintained in `assets/brand/`. The homepage, legal-notice and guide headers combine the larger register symbol with the Geist Semibold wordmark and a neon yellow block behind "kartei" that is as tall as the symbol, using `lockup-highlight.svg` in light mode and `lockup-highlight-white.svg` in dark mode. The combination is 52px high on desktop and 44px on smaller screens. On the right of the header stand the "Anmelden" button to `https://app.mietkartei.de/anmelden` (a quiet outlined button, so the homepage's own buttons lead) and the GitHub icon; the signed-out app pages link it to their own `/anmelden` and leave it out on the sign-in page itself. The favicon uses the small register symbol on a black background. Next to `favicon.svg`, the build ships `/favicon.ico` (16, 32 and 48 px) for Safari and crawlers and `apple-touch-icon.png` (180 px) for home screen icons, both rendered from `favicon.svg`. Earlier wordmarks and design studies are not copied into the public output. Page-specific illustrations live in `website/assets/`.

## Page frame

Every page but the homepage follows the pricing page: the shared header, `<main class="subpage …">` with the "← Zur Startseite" link first, then an eyebrow, the `h1` and an optional lead in one size, and the shared footer. Text pages (legal notice, guides) keep a reading width of 720px, the FAQ 1080px. The signed-out app pages (`app/src/lib/components/WebsiteHeader.svelte`, `WebsiteFooter.svelte`) and the documentation (`docs/overrides/main.html`) copy this frame in the same pixel sizes; change them together with `website/_header.html`, `_footer.html` and `website/styles.css`.

## Guides

Guides live in `website/ratgeber/` as Markdown files with a front matter block:

```markdown
---
title: Fernablesbare Heizkostenzähler: Die Frist endet am 31. Dezember 2026
date: 2026-10-24
category: Mietrecht
description: One or two sentences, at most about 160 characters, used for search results, link previews, the feed and the list.
---
Body text. Supported: paragraphs, `## headings`, `- lists`, `**bold**` and `[links](https://…)`.
```

The build renders `/ratgeber/` (all guides, newest first), `/ratgeber/<slug>/` per guide with `BlogPosting` structured data, and `/ratgeber/feed.xml` (RSS). It replaces the `<!-- guides -->` marker in `website/llms.txt` with the guide links and appends the guide pages to `sitemap.xml`, so a new guide needs no other edit. Use the categories `Mietrecht` and `Betriebskosten`; product updates do not belong here. Guides link the law on gesetze-im-internet.de and end with the note that they are general information, not legal advice.

## Search engines and AI search

Each page has a German title in the form `Page | mietkartei` (the homepage: `mietkartei – Open-Source-Hausverwaltung`), a description of at most about 160 characters and a canonical URL. The homepage also carries Open Graph tags for link previews and structured data (`Organization`, `WebSite`, `SoftwareApplication`) as JSON-LD. When the product changes, keep the description, the `featureList` in the JSON-LD and `llms.txt` in line with the README. A new page needs its own title, description and canonical URL and an entry in `sitemap.xml`.

The legal notice is available at `/impressum/`. Keep the provider and contact details current and remove optional details that do not apply.

## Deployment

Cloudflare serves the page as static assets of the Worker **mietkartei-de**. The custom domain is `mietkartei.de`. The documentation uses its own Cloudflare Worker at `docs.mietkartei.de`.

The shared GitHub Actions workflow **Websites** automatically deploys relevant changes from the production branch `main` in the shared environment **production**, which the documentation uses as well. The [deployment guide](DEPLOYMENT.md) describes the setup and the replacement of the previous Cloudflare Git integration.

The local build includes every dated changelog entry. Before deployment the workflow filters `releases.json` against published GitHub releases and GHCR tags. It checks that the newest release and `stable` have the same digest and build revision. **Release** calls this workflow after publication and reads the feed through a temporary service binding to the deployed homepage Worker. Keep the homepage URL working for existing installations even after switching the default to the `releases.json` asset on GitHub.

Use **Actions → Websites → Run workflow → Branch: main** for a manual deployment so that the feed is checked.
