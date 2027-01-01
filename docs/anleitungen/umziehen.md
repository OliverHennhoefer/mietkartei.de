---
title: Umziehen und Daten mitnehmen
description: "Wie du mit allen Daten und Dokumenten von app.mietkartei.de auf einen eigenen Server umziehst oder zurück, was der Export enthält und was du danach neu einrichtest."
---

# Umziehen und Daten mitnehmen

Deine Daten gehören dir. Du kannst jederzeit alles herunterladen und mit wenigen Klicks in eine andere mietkartei-Instanz mitnehmen: von app.mietkartei.de auf deinen eigenen Server, von deinem Server zu app.mietkartei.de oder von einem Server auf einen anderen.

## 1. Export herunterladen

Öffne in der bisherigen Instanz **Einstellungen → Export** und klicke auf **Export herunterladen**. Du bekommst eine ZIP-Datei mit

- `export.json`: alle Einträge deines Kontos, also Objekte, Einheiten, Mieter, Mietverträge, Mietkonten und Zahlungen, Kautionen, Bankumsätze, Betriebskosten und Abrechnungen, Zähler, Versicherungen, Hausgeldabrechnungen, Aufgaben, Steuerdaten und das Protokoll,
- den Ordner `documents/` mit allen hochgeladenen Dokumenten im Original.
- den Ordner `tabellen/` mit Objekten und Einheiten, Mietern, Mietverträgen, Zahlungen und Ausgaben als CSV-Dateien. Sie öffnen sich in Excel und haben dieselben Spalten wie die [Datenübernahme](von-excel-umsteigen.md), lassen sich also so, wie sie sind, wieder in mietkartei oder in eine andere Software übernehmen. Mieterhöhungen, Abrechnungen und alles Weitere stehen nur in `export.json`.
- `FEHLENDE-DOKUMENTE.txt`, nur wenn zu einem Dokument die Datei im Speicher fehlt: Die Liste nennt diese Dokumente, damit dir die Lücke gleich auffällt und nicht erst, wenn du das Dokument brauchst. Ihre Angaben stehen trotzdem in `export.json`, und das Protokoll vermerkt beim Export, wie viele es sind.

Passwörter und API-Schlüssel sind nicht enthalten. Den Export darf nur der Vermieter herunterladen, Mitverwalter nicht. Auch ein Konto, das nach der Testphase ohne Abo nur noch lesbar ist, kann jederzeit exportieren.

`export.json` ist eine gewöhnliche JSON-Datei mit einer Liste je Tabelle. Du kannst sie also auch ohne mietkartei weiterverarbeiten, etwa in einem eigenen Skript. Welche Tabelle welche Felder hat, beschreibt die [technische Beschreibung des Exportformats](https://github.com/OliverHennhoefer/mietkartei.de/blob/main/.github/EXPORT_FORMAT.md) (englisch).

## 2. Neue Instanz vorbereiten

Lege in der neuen Instanz ein Konto an. Wie du mietkartei selbst betreibst, steht unter [Selbst hosten](../selbst-hosten.md). Spiele den Export ein, bevor du im neuen Konto eigene Daten erfasst. Auch einzelne Aufgaben, Termine, Bankkonten oder Angaben zum Vermieter können das Einspielen verhindern.

Automatisch angelegte Kostenarten und Umlageschlüssel darfst du unverändert lassen. Der Export ersetzt sie durch deine bisherigen Einstellungen. Vorhandene Protokolleinträge bleiben erhalten.

## 3. Export einspielen

Öffne in der neuen Instanz **Einstellungen → Export** und wähle unter **Export einspielen** die ZIP-Datei aus. Der Browser liest die Datei und schickt erst die Einträge, dann jedes Dokument einzeln. So spielt das auch große Exporte mit vielen Dokumenten ein. Am Ende siehst du, wie viele Einträge und Dokumente übernommen wurden. Die Seite braucht dafür JavaScript.

Der Export darf von einer älteren Version von mietkartei stammen: Was sich seitdem an der Datenbank geändert hat, holt das Einspielen für die Einträge des Exports nach. Stammt er von einer neueren Version als die Instanz, in die du ihn einspielst, aktualisiere diese zuerst. Kennt die Instanz eine Angabe des Exports nicht, spielt sie nichts ein und nennt die Angabe, statt sie stillschweigend wegzulassen. Ebenso lehnt sie Werte ab, die mietkartei so nie speichert, etwa einen Text in einem Betrag oder ein Datum wie „31.12.2025“, wenn die Datei von Hand oder mit einem anderen Programm bearbeitet wurde, und einen Export mit mehr Einträgen, als ein Konto haben darf.

Alle Einträge behalten ihre Verknüpfungen: Verträge gehören weiter zu ihren Einheiten und Mietern, Dokumente zu ihren Objekten und Verträgen, und das Protokoll zeigt die bisherigen Änderungen. Was du selbst geändert hast, steht danach unter deinem neuen Zugang.

## Danach neu einrichten

Einige Dinge hängen an der alten Instanz und kommen deshalb nicht mit:

- [Mitverwalter und Personen mit Lesezugriff](zugaenge.md) lädst du unter **Einstellungen → Zugänge** neu ein.
- **Kalender-Abos** legst du unter **Einstellungen → Kalender** neu an, weil sich die Adresse ändert.
- **Benachrichtigungen** richtest du unter **Einstellungen → Benachrichtigungen** neu ein; Kanäle und Webhook-Schlüssel sind nicht im Export.
- **API-Schlüssel und verbundene KI-Assistenten** richtest du neu ein, siehe [KI-Assistenten anbinden](ki-assistenten.md).
- [Paperless-ngx](dokumente.md) verbindest du auf deiner eigenen Instanz erneut. Das API-Token kommt beim Umzug nicht mit.
- **Ein Abo** bei app.mietkartei.de kündigst du unter **Abo**, wenn du es nicht mehr brauchst. Danach kannst du das alte Konto unter **Einstellungen → Konto** löschen.

Willst du die Verwaltung innerhalb derselben Instanz an eine andere Person abgeben, kannst du [das Konto übergeben](zugaenge.md#rechte-andern-oder-zugang-entfernen). Damit bleiben die Einträge an ihrem Platz. In ein zweites Konto auf derselben Instanz lässt sich der Export nicht einspielen, solange die Einträge dort schon existieren.

## Ohne Umzug an die Daten kommen

- Über die [REST-API und den MCP-Server](ki-assistenten.md) liest ein eigenes Programm oder ein KI-Assistent Objekte, Mieter, Verträge, Mietkonten, Ausgaben und Abrechnungen.
- Die Steuerübersicht gibt es als CSV und PDF, jede Betriebskostenabrechnung, jede Mahnung und jede Mieterhöhung als PDF.
- Bei einer Installation mit Docker liegen die Daten in einer SQLite-Datei und die Dokumente als Dateien daneben. Im eigenen Cloudflare-Konto liegen die Daten in D1 und die Dokumente in R2.
