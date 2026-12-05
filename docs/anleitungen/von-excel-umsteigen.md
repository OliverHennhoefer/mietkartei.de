---
title: Von Excel umsteigen
description: "Objekte, Mieter, Mietverträge, Zahlungen und Ausgaben aus Excel oder einer anderen Hausverwaltungssoftware per Excel- oder CSV-Datei in mietkartei übernehmen."
---

# Von Excel umsteigen

Viele Vermieter führen ihre Wohnungen in einer Excel-Tabelle, bis die Nebenkostenabrechnung zu aufwendig wird. Was in der Tabelle steht, übernimmst du als Excel- oder CSV-Datei in mietkartei. Danach rechnet mietkartei Soll und Ist jedes Mietkontos selbst.

![Datenübernahme in mietkartei mit Auswahl der Datenart und der CSV-Datei](../assets/screenshots/datenuebernahme.png)

## 1. Tabellen vorbereiten

Nötig ist eine Datei je Art von Daten, mit Spaltenüberschriften in der ersten Zeile. Eine Excel-Datei (.xlsx) lädst du direkt hoch; mietkartei liest ihr erstes Tabellenblatt, Datumsangaben und Beträge so, wie Excel sie anzeigt. Stehen mehrere Arten in einer Mappe, speichere jedes Blatt als eigene Datei oder schiebe es nach vorn. Eine CSV-Datei geht ebenso, etwa aus **Datei → Speichern unter → CSV UTF-8** oder aus einer anderen Software; Semikolon, Komma und Tabulator als Trennzeichen funktionieren. In einer CSV-Datei schreibst du Beträge mit Komma (650,00) und Datumsangaben als 01.01.2025.

Was in welche Datei gehört:

- **Objekte und Einheiten:** eine Zeile je Einheit mit Objekt, Straße, PLZ, Ort, Einheit, Art und Fläche, auf Wunsch auch mit beheizter Fläche. Zeilen mit demselben Objekt und derselben Straße werden zu einem Objekt.
- **Mieter:** eine Zeile je Mieter mit Anrede, Vorname, Nachname, E-Mail, Telefon und Adresse.
- **Mietverträge:** eine Zeile je Vertrag mit Objekt, Einheit, Mieter, Beginn, Ende, Kaltmiete, Betriebs- und Heizkostenvorauszahlung, Kaution, Personen, „Mietkonto ab“ und Anfangssaldo. Mehrere Mieter eines Vertrags trennst du mit „;“; der erste ist der Hauptmieter, den die Briefe nennen.
- **Zahlungen:** eine Zeile je Zahlung mit Objekt, Einheit, Datum, Betrag und Verwendungszweck.
- **Ausgaben:** eine Zeile je Ausgabe mit Datum, Betrag, Kategorie und Beschreibung, dazu Objekt und Einheit, wenn sie eines betrifft. Kategorien wie Betriebskosten, Hausgeld, Instandhaltung, Darlehenszinsen, Tilgung oder Verwaltung erkennt mietkartei am Namen, alles andere wird Sonstiges. Ein negativer Betrag ist eine Erstattung; sind alle Beträge negativ wie in einem Kontoauszug, zählen sie als Ausgaben.

Die Spaltennamen müssen nicht genau so heißen. Du ordnest sie beim Import zu. Übliche Namen wie „Nettokaltmiete“, „Mietbeginn“ oder „Wohnfläche“ und die Kürzel der Win-CASA-Vorlage (ONR, EBEZ, WHFL, BVNAME, BNAME, EINZUG, MIETE, BK, HK) erkennt mietkartei selbst.

## 2. In der richtigen Reihenfolge importieren

Öffne **Einstellungen → Datenübernahme** und importiere nacheinander:

1. Objekte und Einheiten
2. Mieter
3. Mietverträge
4. Zahlungen

Ausgaben brauchen nur die Objekte und lassen sich jederzeit danach übernehmen.

Die Reihenfolge ist wichtig, weil ein Mietvertrag auf Einheit und Mieter verweist, die es dann schon geben muss.

## 3. Spalten zuordnen und Vorschau prüfen

Nach dem Hochladen schlägt mietkartei vor, welche Spalte welches Feld füllt. Du korrigierst, was nicht passt, und siehst eine Vorschau, bevor etwas gespeichert wird. Zeilen, die nicht passen, etwa mit einem ungültigen Datum, werden übersprungen und mit Grund aufgelistet. Du korrigierst sie in der Tabelle und importierst die Datei erneut. Objekte und Mieter, die es schon gibt, legt mietkartei nicht doppelt an.

## 4. Anfangssaldo und Mietkonto

Damit Rückstände von Anfang an stimmen, gibst du je Mietvertrag an, ab wann das Mietkonto in mietkartei läuft („Mietkonto ab“) und welcher Saldo zu diesem Tag offen war. Ältere Zahlungen musst du nicht übernehmen. Auch Fristen, die vor diesem Tag fällig waren, etwa die Kautionsraten eines Vertrags von 2015, zeigt mietkartei nicht als überfällig an.

## Danach

Für neue Zahlungen musst du nicht mehr tippen: Unter **Mietkonto** bucht **Miete ist da** die offene Miete eines Vertrags mit einem Klick, höchstens eine Monatsmiete, mit dem heutigen Datum. Oder du [importierst Kontoauszüge](kontoauszuege-importieren.md). Wenn das Jahr um ist, hilft die Anleitung zur [Nebenkostenabrechnung](nebenkostenabrechnung.md).

Du willst erst schauen, ob sich der Umstieg lohnt? Die [Demo](https://demo.mietkartei.de) zeigt einen fertigen Bestand ohne Anmeldung.
