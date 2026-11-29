# Introduction film

The 55-second introduction film of mietkartei, built with [Remotion](https://www.remotion.dev/) (React and TypeScript). Everything on screen is German; the code is English. The film is meant to be understood without sound, so it works muted, but it has its own music.

- 1920 × 1080, 60 fps, 3,330 frames (55.5 s)
- H.264, yuv420p, CRF 16, BT.709, with AAC stereo sound: plays on the website, YouTube and social networks
- Geist and the Registerfaltung from `assets/brand/`, copied and parsed at build time, never redrawn

## Preview, edit, render

```sh
cd video
npm ci
npm run studio        # Remotion Studio in the browser: scrub the timeline, edit, hot reload
npm run frames -- 300 900 1500   # single frames as PNG in out/frames/, for review
npm run render        # out/mietkartei-einfuehrung.mp4
npm run check         # TypeScript
```

Each command first runs `scripts/sync-assets.mjs`, which copies Geist into `public/fonts/` and turns `assets/brand/register/lockup-highlight.svg` into `src/generated/brand.ts`, and `scripts/score.mjs`, which composes the music into `public/score.wav`. All three outputs are generated and ignored by git.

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

## Music

`scripts/score.mjs` composes the music from code: plucked strings (Karplus–Strong), a soft additive piano, pads, a sine bass, and index cards as percussion (flicked cards as hi-hats, a card slapped on the table as the backbeat), with a Freeverb reverb. Nothing is sampled or licensed, so the music is the project's own, and the same script always writes the same file.

It follows `src/timeline.ts`: D major at 120 bpm, with the first downbeat where the mark is complete (4.5 s). The paper pile gets a drone that resolves into the mark. The groove builds through the app and statement, and the bank and money scenes add bass and backbeat. The modules and assistant thin out to a pad, the dark part hits harder, and the lockup ends on a resolved chord. Each scene change has a whoosh, and the yellow block, the assistant's question and the price each get a bell. When the timeline changes, move the times in `CUT` at the top of the script. The mix is set to about −16 LUFS.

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
