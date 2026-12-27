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

- **Häuser, Eigentumswohnungen, Gewerbeeinheiten und Stellplätze** verwalten.
- Bei der **[Neuvermietung](https://docs.mietkartei.de/anleitungen/neuvermietung/)** Besichtigungen buchen lassen und Selbstauskünfte vergleichen.
- Beim **Mieterwechsel** Übergabe mit Fotos protokollieren und Kaution samt Zinsen abrechnen.
- **Indexmieten** berechnen und bei **Staffelmieten** an Erhöhungen erinnern lassen.
- Im **Mietkonto** Soll und Ist vergleichen und bei Rückständen mahnen.
- Beim **[Bankabgleich](https://docs.mietkartei.de/anleitungen/kontoauszuege-importieren/)** Umsätze aus CSV oder camt.053 nach Regeln zuordnen.
- Im **Belegeingang** PDFs, Fotos und E-Rechnungen auslesen und Zahlungen abgleichen.
- Per **DATEV-Export** Buchungen an den Steuerberater übergeben.
- **Rendite und Cashflow** je Objekt auswerten und die Restschuld schätzen.
- **[Nebenkostenabrechnung](https://docs.mietkartei.de/anleitungen/nebenkostenabrechnung/)** mit tagesgenauer Umlage und Prüfprotokoll als PDF erstellen.
- Mit **[Umlageschlüsseln](https://docs.mietkartei.de/anleitungen/umlageschluessel/)** Kosten je Abrechnungskreis nach Fläche oder Verbrauch verteilen.
- **Heizung und Warmwasser** getrennt abrechnen und CO₂-Kosten aufteilen.
- Aus der **[Hausgeldabrechnung der WEG](https://docs.mietkartei.de/anleitungen/eigentumswohnung/)** umlagefähige Kosten übernehmen.
- **Arbeitskosten** je Mieter nach § 35a EStG bescheinigen.
- **[Anlage V](https://docs.mietkartei.de/anleitungen/steuer/)** mit AfA und Schuldzinsen vorbereiten und das Steuerberaterpaket herunterladen.
- Im **[Mieterportal](https://docs.mietkartei.de/anleitungen/mieterportal/)** ohne Konto Abrechnungen abrufen, Zählerstände und Schäden melden.
- **Termine** für [Wartungen](https://docs.mietkartei.de/anleitungen/wartung/) und Zählerablesungen per Link oder QR-Code vergeben.
- **Dokumente** am Objekt oder Vertrag ablegen und [Serienbriefe](https://docs.mietkartei.de/anleitungen/serienbriefe/) erstellen.
- **Aufgaben und Fristen** im Kalender abonnieren und [Benachrichtigungen](https://docs.mietkartei.de/anleitungen/benachrichtigungen/) einrichten.
- Der **KI-Assistent** erklärt Funktionen und ändert Daten nur nach Bestätigung.
- **Claude und ChatGPT** per [MCP-Server](https://docs.mietkartei.de/anleitungen/ki-assistenten/), eigene Programme per **REST-API** anbinden.
- **Mitverwalter** einladen, Lesezugriff vergeben und Änderungen im Protokoll prüfen.
- **[Excel und CSV importieren](https://docs.mietkartei.de/anleitungen/von-excel-umsteigen/)**, Daten und Dokumente **[als ZIP exportieren](https://docs.mietkartei.de/anleitungen/umziehen/)**.

## Ausprobieren und Preise

- In der **[Demo](https://demo.mietkartei.de)** bekommst du ohne Anmeldung einen eigenen Beispielbestand mit fertiger Betriebskostenabrechnung.
- **[Selbst hosten](https://docs.mietkartei.de/selbst-hosten/)** kannst du mietkartei kostenlos mit Docker oder im eigenen Cloudflare-Konto für rund 5 US-Dollar im Monat. Auf deiner eigenen Instanz kannst du den [automatischen Bankabruf](https://docs.mietkartei.de/selbst-hosten/#bankabruf) über Enable Banking einrichten.

  [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/OliverHennhoefer/mietkartei.de)
- Beim **[Hosting-Abo](https://app.mietkartei.de/anmelden)** übernehmen wir Einrichtung, Betrieb und Updates. 30 Tage kostenlos testen, danach [5 € im Monat oder 45 € im Jahr](https://mietkartei.de/preise/), unabhängig von der Zahl der Wohnungen. Keine Werbung, kein Datenverkauf.

## Mitmachen

Du vermietest selbst? Dann weißt du am besten, was fehlt. Jede Hilfe zählt: Code, Fehlerberichte, Fachwissen, Texte, Gestaltung.
