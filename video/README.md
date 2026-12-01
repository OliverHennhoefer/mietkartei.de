# Films

Two films of mietkartei live here: the 55-second introduction film (`Einfuehrungsfilm`) and the feature film (`Funktionsfilm`, see [below](#feature-film)), which shows the features one by one in the app. Both share the brand, the type and the motion language.

## Introduction film

The 55-second introduction film of mietkartei, built with [Remotion](https://www.remotion.dev/) (React and TypeScript). Everything on screen is German; the code is English. The film has no sound and is meant to be understood without it, so it can autoplay muted on the website.

- 1920 × 1080, 60 fps, 3,330 frames (55.5 s)
- H.264, yuv420p, CRF 16, BT.709: plays on the website, YouTube and social networks
- Geist and the Registerfaltung from `assets/brand/`, copied and parsed at build time, never redrawn

## Preview, edit, render

```sh
cd video
npm ci
npm run studio        # Remotion Studio in the browser: scrub the timeline, edit, hot reload
npm run frames -- 300 900 1500   # single frames as PNG in out/frames/, for review
npm run render        # out/mietkartei-einfuehrung.mp4
npm run render:funktionen        # out/mietkartei-funktionen.mp4
COMPOSITION=Funktionsfilm npm run frames -- 600 4500   # frames of the feature film
npm run screens       # the app screens of the feature film (see below)
npm run check         # TypeScript
```

Each command first runs `scripts/sync-assets.mjs`, which copies Geist into `public/fonts/` and turns `assets/brand/register/lockup-highlight.svg` into `src/generated/brand.ts`. Both outputs are generated and ignored by git.

Remotion downloads its own Chrome Headless Shell on first use. Where that is not possible, point it at an installed one:

```sh
REMOTION_BROWSER_EXECUTABLE=/path/to/chrome-headless-shell npm run render
```

`REMOTION_CONCURRENCY` sets the number of parallel browser tabs. A full render takes about three minutes on four cores. Renders are deterministic: every animation is a pure function of the frame number.

## Web copy

The README and mietkartei.de use a smaller copy of the film in `website/assets/film/` (CRF 24, about 4.7 MB, `faststart` so it starts playing before it has fully loaded). After a new render, replace it:

```sh
ffmpeg -i out/mietkartei-einfuehrung.mp4 -c:v libx264 -preset slow -crf 24 -pix_fmt yuv420p \
  -color_primaries bt709 -color_trc bt709 -colorspace bt709 -movflags +faststart -an \
  ../website/assets/film/mietkartei-einfuehrung.mp4
```

Next to it, `buehne.webp` (frame 31.2 s) is the poster on the homepage stage, which `website/assets/film.js` replaces with the playing film, and `vorschau.webp` (frame 8.7 s with a large „Film ansehen 0:55“ button, readable at the 900 px the README shows it) is the preview in the repository README. Renew them by hand when those scenes change.

## Structure

| Path | Content |
| --- | --- |
| `src/Film.tsx` | The nine scenes on one timeline and the transitions between them |
| `src/timeline.ts` | Start and length of every scene in frames; change pacing here |
| `src/data.ts` | All sample data, with its source |
| `src/theme.ts` | Colours and shadows of the app and website |
| `src/lib/motion.ts` | Easing curves, `progress()`, the two axes of the mark |
| `src/components/` | Mark and lockup, masked type, rebuilt app UI, paper, transitions |
| `src/scenes/` | One file per scene |
| `public/abrechnung/` | Pages of a real tenant PDF (see below) |

## Storyboard

| Time | Scene | What it says |
| --- | --- | --- |
| 0:00 | Problem | A landlord's paper piles up (spreadsheet with `#BEZUG!`, bank statement, gas bill, lease, tax notice, deadline). Everything turns onto the axes of the mark and folds into it. „Vermieten sollte einfacher sein.“ |
| 0:05 | Anwendung | The mark grows the wordmark and the yellow block. The app rises: navigation, the 2026 figures, every year since 2018. „Die Hausverwaltung für private Vermieter.“ The camera dives into „Betriebskosten“. |
| 0:09 | Nebenkosten | Seven receipts of Lindenstraße 12 flow through their allocation keys to three tenants. One share opens with its calculation (days, persons, kWh, CO₂), next to what the statement handles. It becomes the real PDF with the Prüfprotokoll. „Nebenkosten. Nachvollziehbar abgerechnet.“ |
| 0:19 | Bank, Mietkonto | The November statement: three transactions booked by confirmed rules, three suggestions confirmed with one click. Then the rent account: everyone is settled except Lena Berger, whose September to November rent is missing. „Offene Zahlungen sofort erkennen.“ |
| 0:27 | Finanzen | From rent received to cash flow over twelve months, then returns, forecast and the Anlage V lines. „Wissen, was am Ende übrig bleibt.“ |
| 0:35 | Funktionen | Objects, letting, tenant portal, damage reports and meter readings, deadlines: cards stacking like a Kartei. |
| 0:39 | KI-Assistenten | Read-only access, then „Wer ist mit der Miete im Rückstand?“ answered from the same data. |
| 0:44 | Prinzipien | Open Source. Deine Daten bleiben deine Daten. Keine Anbieterbindung. 5 € im Monat, egal wie viele Wohnungen, selbst betrieben kostenlos. |
| 0:51 | Abschluss | The price's yellow block travels into the lockup. „Die Hausverwaltung von Vermietern für Vermieter.“ mietkartei.de, „Demo ausprobieren. Ohne Anmeldung.“ |

## Motion language

The Registerfaltung sets the geometry of the movement. Its entries run along the axis (1, −0.4) and fold along (1, 0.45) (`assets/brand/register/README.md`):

- the mark builds entry by entry, each sliding into the fold along the entry axis;
- the opening's papers shear onto that axis and fold into the three entries of the mark;
- scenes arrive and leave along the entry axis, like cards of one Kartei passing the camera;
- the cut into the dark part is three entries, grown to screen size, with the fold as leading edge;
- in „Funktionen“ the cards stack like register cards, each keeping its tab in view;
- the yellow block of the lockup marks one word per scene and finally becomes the block behind „kartei“.

Type rises from behind a mask; figures count up; one easing (`ease.out`, quick to arrive and slow to settle) carries the film.

## Data and accuracy

Every figure is from the demo data of the app (Einstellungen → Konto → Demodaten anlegen, `app/src/lib/server/demo.ts`), read from a local production build on 29.11.2026, the date the demo data is relative to. The story is consistent: the receipts add up to the tenants' shares, the November bank transactions settle Schmidt and Yılmaz, Lena Berger's three missing months make the 3.630,00 € the assistant reports. The claims follow the README and `docs/anleitungen/` (rules book automatically only once confirmed, the assistant's two permission levels, prices from `website/preise/`).

The interface is rebuilt in React from the app's own layout, colours and icons (`app/src/app.css`, `Icon.svelte`), so it can be animated piece by piece. The PDF pages are not rebuilt: `public/abrechnung/` holds pages 1 and 5 (the Prüfprotokoll) of the real statement PDF for Armin Schmidt, rendered at 200 dpi in greyscale. On page 1 the sender block is blank, because the demo account has no landlord profile and printed the placeholder „Standardkonto“ there. To renew them, build the app, create the demo data, release the 2025 statement of Lindenstraße 12 and render the tenant PDF with `pdftoppm -r 200 -gray -png`.

When the app's demo data or prices change, update `src/data.ts` and check the scene that shows them.

## Feature film

The feature film (`src/features/`) takes about two and a half minutes, calmer than the introduction: an opening with the contents, then fifteen chapters in the order of the README's feature list, each showing one feature in the app, and the close with the price and the way to the demo. Under it plays the Aria of Bach's Goldberg Variations on the piano (see [Music](#music)); it is still understood without sound.

- 1920 × 1080, 60 fps, 8,920 frames (2:29), the same encoding as the introduction film, with AAC stereo sound
- Each chapter names the feature on the left and lists two or three points. On the right, the app does it: a camera pans and zooms over the real screen, the rest of the screen pales around the element in question, the pointer clicks where the app would be clicked, and the yellow block of the brand marks single figures. The point being shown is dark and carries the yellow block.
- Below the text, fifteen tabs of a card index show where the film is.

| Chapter | Shown in the app |
| --- | --- |
| Aufgaben und Fristen | The tasks mietkartei derives (meter readings from the tenant portal, arrears, open bank transactions), then the deadlines |
| Objekte und Einheiten | Lindenstraße 12 with its units, then its meters |
| Mietverträge und Kaution | The lease of Murat Yılmaz, its current rent, then the deposit with its interest |
| Index- und Staffelmiete | The rent history with the index adjustments of 2023 and 2026 |
| Neuvermietung | Reletting Wohnung 14: key data, applicants with rent burden and documents, the accepted applicant |
| Bankimport mit Regeln | Armin Schmidt's rent, suggested by the known IBAN, assigned with one click; then the rules |
| Mietkonto | Lena Berger's arrears, then the filter „nur Rückstände“ |
| Betriebskostenabrechnung | The released statement 2024 of Lindenstraße 12: receipts, a tenant's share with its calculation, then the tenant's PDF and its Prüfprotokoll |
| Mieterportal | The landlord's side, the tenant's page on a phone, then a reported meter reading taken over |
| Auswertung | Surplus month by month, then return and cash flow |
| Steuerübersicht | The Anlage V lines of Lindenstraße 12 for 2025, with PDF and CSV |
| Dokumente | Documents linked to property, lease and receipt, with the filters |
| Zugänge | Inviting a co-manager or a read-only access |
| KI-Assistenten | Connecting Claude or ChatGPT, then a question answered from the rent accounts |
| Kein Lock-in | The full export and moving between hosted and self-hosted |

`src/features/chapters.tsx` holds the whole script: per chapter its text, the camera's shots, the highlights and the clicks, in frames from the chapter's start. Change pacing there.

### Screens

The screens are real pages of the app, not rebuilt: `npm run screens` (`scripts/capture-screens.mjs`) starts a production build of the app on an empty database, loads the demo data and walks through the film in its order, at 1440 CSS pixels and twice the resolution. A click in the film is a click there, so later screens show its result (the assigned payment is gone from the bank and settled in the rent account). It saves the screens as WebP in `public/screens/` and their sizes and the boxes of the elements the film points at in `src/screens.json`; the film reads the camera's targets from there, so a changed layout moves the camera with it. Build the app first (`cd app && npm ci && npm run build`); `ffmpeg`, `pdftoppm` and `pdfinfo` must be installed.

The demo data is relative to the day it is created. The screens in the repository were taken on 01.12.2026 (`captured` in `src/screens.json`); the assistant's answer in the KI chapter (`src/features/overlays.tsx`) quotes the rent account of that day and must be checked after a new capture. Two adjustments are made while capturing: the address on the KI page is shown as `https://app.mietkartei.de/mcp` instead of the local server, and the tenant portal's new link is never shown, only the page it opens. The demo account has no landlord profile, so the tenant's PDF and page name the placeholder „Standardkonto“ as landlord.

### Music

`public/musik/goldberg-aria.m4a` is the Aria of J. S. Bach's Goldberg Variations (BWV 988), played by Kimiko Ishizaka on a Bösendorfer for the [Open Goldberg Variations](https://archive.org/details/OpenGoldbergVariations) (2012). The recording is dedicated to the public domain under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/), so it needs neither a licence fee nor attribution; the composition is long in the public domain.

The Aria takes five minutes with its repeats. The film plays each half once: the second pass of the first half (74.90 to 148.24 s of the original) and the second pass of the second half (221.22 to 296.80 s), joined in the quiet before the second half with a 40 ms crossfade. That lasts 148.9 s, the length of the film. It was raised by 9 dB to about −18.7 LUFS with a peak of −2 dBFS; the fade at the end is in `FeatureFilm.tsx`, so it follows the film's length. To renew it from the original FLAC (`01 Aria.flac`):

```sh
ffmpeg -i aria.flac -filter_complex "[0:a]atrim=74.90:148.24,asetpts=N/SR/TB[a];[0:a]atrim=221.22:296.80,asetpts=N/SR/TB[b];\
[a][b]acrossfade=d=0.04:c1=tri:c2=tri,aresample=48000:resampler=soxr:precision=28,volume=9dB,\
alimiter=limit=0.84:attack=5:release=80:level=false[o]" -map "[o]" -vn -map_metadata -1 \
  -c:a aac -b:a 256k -movflags +faststart public/musik/goldberg-aria.m4a
```

If the film's length changes by more than a second, the cut no longer fits: it then ends early or is cut off by the fade.
