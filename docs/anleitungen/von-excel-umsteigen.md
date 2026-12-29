---
title: Von Excel umsteigen
description: "Objekte, Mieter, Mietverträge, Zahlungen und Ausgaben aus Excel oder einer anderen Hausverwaltungssoftware per Excel- oder CSV-Datei in mietkartei übernehmen."
---

# Von Excel umsteigen

Viele Vermieter führen ihre Wohnungen in einer Excel-Tabelle, bis die Nebenkostenabrechnung zu aufwendig wird. Was in der Tabelle steht, übernimmst du als Excel- oder CSV-Datei in mietkartei. Danach rechnet mietkartei Soll und Ist jedes Mietkontos selbst.

![Datenübernahme in mietkartei mit Auswahl der Datenart und der CSV-Datei](../assets/screenshots/datenuebernahme.png)

## Mit Dokumenten starten

Für eine einzelne Wohnung reicht oft schon der Mietvertrag oder die letzte Nebenkostenabrechnung. Öffne **Einstellungen → Datenübernahme → Bestand aus Dokumenten übernehmen**. Bei einem leeren Bestand findest du den Einstieg auch unter **Objekte**.

1. Wähle den Mietvertrag, die Vorjahresabrechnung oder beide Dokumente derselben Wohnung. Möglich sind PDFs ohne Passwort, JPG und PNG bis je 10 MB. Eine PDF darf bis zu 40 Seiten haben. Für bis zu zehn Seiten ohne lesbaren Text und für Bilder nutzt mietkartei eine deutsche Texterkennung.
2. Klicke auf **Vorschläge prüfen**. Ein Klick auf die Seitenangabe zeigt dir die Fundstelle im Original. Ergänze leere Felder und vergleiche abweichende Angaben. Namen und Personenzahlen, die nur in der Vorjahresabrechnung stehen, siehst du zum Vergleich.
3. Wähle vorhandene Objekte, Wohnungen und Mieter aus, damit du sie nicht doppelt anlegst. Für eine weitere Eigentumswohnung mit eigener Hausgeldabrechnung an derselben Adresse wählst du **Eigentumswohnung in einer WEG**, vergibst einen eigenen Objektnamen und bestätigst die getrennte Anlage.
4. Prüfe die Vertragspartner, die Personenzahl bei Einzug sowie Miete und Vorauszahlungen **bei Vertragsbeginn**. Der Hauptmieter steht an erster Stelle. Willst du zunächst nur die Wohnung anlegen, lass **Mieter und Mietvertrag übernehmen** ausgeschaltet.
5. Bestätige die Angaben und klicke auf **Mietvertrag übernehmen** oder **Wohnung übernehmen**. Mit **Entwurf verwerfen** brichst du ohne Änderungen ab.

Trage spätere Änderungen von Miete und Vorauszahlungen anschließend im Mietvertrag unter **Miethöhe** mit dem jeweiligen Datum ein. Für Monate vor Beginn des Mietkontos rechnet mietkartei die vereinbarten Vorauszahlungen laut Miethistorie als geleistet an.

Der Import ist für eine Wohnung mit fester Wohnraummiete gedacht. Für eine Index- oder Staffelmiete legst du nur die Wohnung an und erfasst den Vertrag anschließend unter **Mietverträge**.

**Was passiert mit den Vorjahreszahlen?** Erkannte Zeilen zu Zeitraum, Kostenarten, Vorauszahlungen und Ergebnis kannst du als Notiz am neuen Mietvertrag oder an der neuen Wohnung speichern. Du kannst die Notiz kürzen oder löschen. Stehen in der Abrechnung etwa 2.040 € geleistete Vorauszahlungen und 133 € Nachzahlung, entsteht daraus weder eine monatliche Vorauszahlung noch eine offene Forderung. Das Mietkonto beginnt frühestens am ersten Tag des laufenden Monats, bei späterem Mietbeginn ab diesem Tag. Alte Zahlungen, Belege und Abrechnungen werden nicht angelegt.

Enthält die Notiz eindeutige Einzelzeilen für deinen Kostenanteil, die Vorauszahlungen und die Nachzahlung oder das Guthaben, rechnet mietkartei das Ergebnis zur Kontrolle nach. Die Gesamtkosten des Gebäudes bleiben dabei außen vor.

**Wo bleiben die Dateien?** Der Browser liest die Unterlagen auf deinem Gerät. Dafür braucht er JavaScript. Nur die bestätigten Formularangaben einschließlich der Notiz gehen an dein Konto. Wenn du die Originale aufbewahren möchtest, lege sie separat unter **Dokumente** ab.

## 1. Tabellen vorbereiten

Nötig ist eine Datei je Art von Daten, mit Spaltenüberschriften in der ersten Zeile. Eine Excel-Datei (.xlsx) lädst du direkt hoch; mietkartei liest ihr erstes Tabellenblatt, Datumsangaben und Beträge so, wie Excel sie anzeigt. Stehen mehrere Arten in einer Mappe, speichere jedes Blatt als eigene Datei oder schiebe es nach vorn. Eine CSV-Datei geht ebenso, etwa aus **Datei → Speichern unter → CSV UTF-8** oder aus einer anderen Software; Semikolon, Komma und Tabulator als Trennzeichen funktionieren. In einer CSV-Datei schreibst du Beträge mit Komma (650,00) und Datumsangaben als 01.01.2025.

Was in welche Datei gehört:

- **Objekte und Einheiten:** eine Zeile je Einheit mit Objekt, Straße, PLZ, Ort, Einheit, Art und Fläche, auf Wunsch auch mit beheizter Fläche. Zeilen mit demselben Objekt und derselben Straße werden zu einem Objekt.
- **Mieter:** eine Zeile je Mieter mit Anrede, Vorname, Nachname, E-Mail, Telefon und Adresse.
- **Mietverträge:** eine Zeile je Vertrag mit Objekt, Einheit, Mieter, Beginn, Ende, Kaltmiete, Betriebs- und Heizkostenvorauszahlung, Kaution, Personen, „Mietkonto ab“ und Anfangssaldo. Für einzeln vermietete [WG-Zimmer](mietvertrag.md#wg-zimmer-einzeln-vermieten) gib zusätzlich die Spalte **WG-Zimmer** an (Name eines bereits angelegten Zimmers). Trenne mehrere Mieter eines Vertrags mit einem Semikolon. Beim Import wird die erste Person Hauptmieter. Weitere [Hauptmieter](mietvertrag.md#mehrere-hauptmieter-in-einem-vertrag) und den Ansprechpartner legst du anschließend im Mietvertrag fest. Die vollständige Datensicherung enthält alle Rollen.
- **Zahlungen:** eine Zeile je Zahlung mit Objekt, Einheit, Datum, Betrag und Verwendungszweck (bei WG-Zimmern optional mit der Spalte **WG-Zimmer** zur eindeutigen Zuordnung).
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
