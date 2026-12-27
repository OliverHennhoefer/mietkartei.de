<div align="center">

<a href="https://mietkartei.de"><img src="assets/brand/lockup-card.svg" alt="mietkartei" width="396"></a>

### Die Hausverwaltung von Vermietern für Vermieter.

Mietverwaltung, Bankabgleich und Nebenkostenabrechnung für private Vermieter an einem Ort.<br>
Open Source, nachvollziehbar gerechnet, ohne Einarbeitung und direkt mit Claude oder ChatGPT nutzbar.

[![Tests](https://img.shields.io/github/actions/workflow/status/OliverHennhoefer/mietkartei.de/app.yml?branch=main&label=Tests)](https://github.com/OliverHennhoefer/mietkartei.de/actions/workflows/app.yml)
[![Cloudflare Workers](https://img.shields.io/website?url=https%3A%2F%2Fapp.mietkartei.de%2Fhealth&label=Cloudflare%20Workers&logo=cloudflare&logoColor=white&up_message=online&down_message=offline)](https://app.mietkartei.de)
[![Testabdeckung](https://codecov.io/gh/OliverHennhoefer/mietkartei.de/graph/badge.svg)](https://codecov.io/gh/OliverHennhoefer/mietkartei.de)
[![OpenSSF Scorecard](https://img.shields.io/ossf-scorecard/github.com/OliverHennhoefer/mietkartei.de?label=OpenSSF%20Scorecard)](https://scorecard.dev/viewer/?uri=github.com/OliverHennhoefer/mietkartei.de)
[![Lizenz: AGPL-3.0](https://img.shields.io/badge/Lizenz-AGPL--3.0-111111)](LICENSE)
[![Docker-Image](https://img.shields.io/badge/Docker-ghcr.io-2496ed?logo=docker&logoColor=white)](https://github.com/OliverHennhoefer/mietkartei.de/pkgs/container/mietkartei)

</div>

> [!NOTE]
> **mietkartei ist noch in aktiver Entwicklung (Version 0.x).** Updates behalten deine Daten: Jede Änderung an der Datenbank wird vorab automatisch auf Datenverlust geprüft, auch an einer Kopie echter Daten, und die Docker-Version legt vor jeder solchen Änderung eine Sicherung an. Eine Garantie können wir trotzdem nicht geben. Lade deshalb regelmäßig und vor jedem Update unter **Einstellungen → Export** eine Sicherung herunter. Wer selbst hostet, nimmt das Image `stable` mit dem neuesten Release statt `latest`, denn `latest` folgt dem laufenden Entwicklungsstand.

## Produktvorstellung

<div align="center">

<a href="https://mietkartei.de/assets/film/mietkartei-einfuehrung.mp4"><img src="website/assets/film/vorschau.webp" alt="Film ansehen: mietkartei in 55 Sekunden, von der Nebenkostenabrechnung über Bankabgleich und Mietkonto bis zur Anlage V" width="900"></a>

</div>

## Funktionen

### Immobilien und Mietverhältnisse

- Für **Häuser und Eigentumswohnungen** erfasst du Lage, Flächen, Zähler und Versicherungen. Auch Gewerbeeinheiten und Stellplätze kannst du vermieten.
- Bei der **[Neuvermietung](https://docs.mietkartei.de/anleitungen/neuvermietung/)** buchen Interessenten ihre Besichtigung selbst. Du holst Selbstauskünfte per Link oder PDF ein, vergleichst Bewerber und übernimmst die Angaben in den Mietvertrag.
- Beim **Mieterwechsel** erstellst du Übergabeprotokolle mit Fotos und rechnest die Kaution samt Zinsen ab.
- Bei **Indexmiete** berechnet mietkartei die neue Miete nach dem Verbraucherpreisindex. Bei **Staffelmiete** erinnert dich die App an die nächste Erhöhung.

### Finanzen und Buchhaltung

- Das **Mietkonto** zeigt Soll und Ist je Vertrag. Bei Rückständen erstellst du direkt dort Zahlungserinnerungen und Mahnungen mit Zahlungsfrist.
- Für den **[Bankabgleich](https://docs.mietkartei.de/anleitungen/kontoauszuege-importieren/)** importierst du Kontoauszüge als CSV oder camt.053. mietkartei schlägt passende Verträge vor und ordnet wiederkehrende Umsätze nach deinen Regeln zu.
- Der **Belegeingang** erkennt Rechnungsdaten in PDFs, Fotos und E-Rechnungen. Verknüpfst du etwa die Gasrechnung mit den monatlichen Abschlägen, siehst du, was noch offen ist.
- Für den **DATEV-Export** buchst du Umsätze auf Gegenkonten und lädst den Buchungsstapel für deinen Steuerberater herunter.
- Die **Auswertung** zeigt Einnahmen, Ausgaben, Rendite, Cashflow und Prognose je Objekt. Für die Anschlussfinanzierung schätzt mietkartei die Restschuld zum Ende der Zinsbindung.

### Nebenkosten und Steuern

- Die **[Nebenkostenabrechnung](https://docs.mietkartei.de/anleitungen/nebenkostenabrechnung/)** berücksichtigt Mieterwechsel und Leerstand tagesgenau. Pro Mietvertrag erhältst du ein PDF mit Rechenweg und Prüfprotokoll.
- Mit **[Umlageschlüsseln](https://docs.mietkartei.de/anleitungen/umlageschluessel/)** und Abrechnungskreisen verteilst du Betriebskosten nach Fläche, Personenzahl oder Verbrauch auf die betroffenen Einheiten.
- Du kannst die Kosten für **Heizung und Warmwasser** trennen. Bei Erdgas und Heizöl teilt mietkartei die CO₂-Kosten zwischen Vermieter und Mieter auf.
- Bei **[Eigentumswohnungen](https://docs.mietkartei.de/anleitungen/eigentumswohnung/)** erfasst du Miteigentumsanteile und liest die Hausgeldabrechnung der WEG als PDF ein. Die Erhaltungsrücklage bleibt von den umlagefähigen Kosten getrennt.
- Die **Bescheinigung nach § 35a EStG** zeigt jedem Wohnungsmieter seinen Anteil an den erfassten Arbeitskosten, etwa für die Treppenhausreinigung.
- Die **[Steuerübersicht für die Anlage V](https://docs.mietkartei.de/anleitungen/steuer/)** zeigt Mieteinnahmen, AfA, Schuldzinsen und Erhaltungsaufwendungen. Im Steuerberaterpaket findest du die Übersichten als PDF und CSV zusammen mit den Belegen aller Objekte.

### Organisation und Mieterkommunikation

- Im **[Mieterportal](https://docs.mietkartei.de/anleitungen/mieterportal/)** sehen Mieter ohne eigenes Konto ihre Abrechnungen und freigegebenen Dokumente. Sie können Belege anfragen, Zählerstände melden und Schäden mit Fotos dokumentieren.
- In der **Terminvergabe** legst du Zeitfenster für [Wartungen](https://docs.mietkartei.de/anleitungen/wartung/) oder Zählerablesungen fest. Bewohner buchen per Link oder über den QR-Code auf dem Aushang.
- **Dokumente** legst du am Objekt oder Mietvertrag ab. Aus einer Vorlage erstellst du [Serienbriefe](https://docs.mietkartei.de/anleitungen/serienbriefe/) mit persönlicher Anrede als PDF.
- Abonniere **Aufgaben und Fristen** im eigenen Kalender. [Benachrichtigungen](https://docs.mietkartei.de/anleitungen/benachrichtigungen/) per E-Mail, Push oder Webhook erinnern dich an Abrechnungstermine und melden ausbleibende Mieten.

### KI, Schnittstellen und Datenhoheit

- Der optionale **KI-Assistent in der App** erklärt die Bedienung. Mit Leserechten zeigt er dir etwa, wer im Rückstand ist. Mit Schreibrechten führt er Änderungen erst nach deiner Bestätigung aus.
- Über den **[MCP-Server](https://docs.mietkartei.de/anleitungen/ki-assistenten/)** bindest du Claude oder ChatGPT an, über die **REST-API** eigene Programme.
- **Mitverwalter** können Mietverträge und Buchungen bearbeiten. Deinem Steuerberater kannst du Lesezugriff geben. Im Protokoll siehst du, wer was geändert hat.
- Deinen Bestand kannst du **[aus Excel oder CSV übernehmen](https://docs.mietkartei.de/anleitungen/von-excel-umsteigen/)** und mit allen Dokumenten als **[ZIP exportieren](https://docs.mietkartei.de/anleitungen/umziehen/)**.

## Ausprobieren und Preise

- In der **[Demo](https://demo.mietkartei.de)** bekommst du ohne Anmeldung einen eigenen Beispielbestand mit fertiger Betriebskostenabrechnung.
- **[Selbst hosten](https://docs.mietkartei.de/selbst-hosten/)** kannst du mietkartei kostenlos mit Docker oder im eigenen Cloudflare-Konto für rund 5 US-Dollar im Monat. Auf deiner eigenen Instanz kannst du den [automatischen Bankabruf](https://docs.mietkartei.de/selbst-hosten/#bankabruf) über Enable Banking einrichten.

  [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/OliverHennhoefer/mietkartei.de)
- Auf **[app.mietkartei.de](https://app.mietkartei.de/anmelden)** testest du mietkartei 30 Tage kostenlos. Danach kostet das Abo [5 € im Monat oder 45 € im Jahr](https://mietkartei.de/preise/), unabhängig von der Zahl der Wohnungen. Keine Werbung, kein Datenverkauf.

## Mitmachen

Du vermietest selbst? Dann weißt du am besten, was fehlt. Jede Hilfe zählt: Code, Fehlerberichte, Fachwissen, Texte, Gestaltung.
