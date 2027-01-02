---
title: Dokumente ablegen und aus Paperless-ngx übernehmen
description: "Mietverträge, Belege und Fotos in mietkartei hochladen, zuordnen und freigeben. Auf der eigenen Instanz PDFs aus Paperless-ngx nach Tag importieren."
---

# Dokumente ablegen und aus Paperless-ngx übernehmen

Den unterschriebenen Mietvertrag brauchst du später bei der Wohnung, die Rechnung des Heizungsbetriebs bei der Abrechnung. Unter **Dokumente** kannst du Dateien direkt zuordnen oder zuerst sammeln und später sortieren.

## Eine Datei hochladen

1. Öffne **Dokumente → Dokument hochladen** und wähle eine Datei mit höchstens 10 MB.
2. Gib ihr auf Wunsch einen Namen wie „Übergabe EG links, März 2026“. Lässt du das Feld leer, bleibt der Dateiname stehen.
3. Wähle eine **Dokumentart** aus den Vorschlägen oder trage selbst eine ein, etwa „Wartungsrechnung“. Das Feld ist freiwillig.
4. Wähle die passende Verknüpfung, zum Beispiel den Mietvertrag für EG links. Mit **Keine Verknüpfung** kannst du die Zuordnung offenlassen.
5. Klicke auf **Hochladen**. In der Spalte **Verknüpft mit** siehst du, wohin die Datei gehört.

Kennst du den Mietvertrag bereits, kannst du die Datei auch direkt in dessen Reiter **Dokumente** hochladen.

## Dateien wiederfinden und zuordnen

Unter **Dokumente** zeigt die Spalte **Art** bei einem Scan wie „Immobilie_xy_001.pdf“ die eingetragene Dokumentart über dem Dateiformat. Klicke auf **Art**, um danach zu sortieren. Zum Ändern oder Entfernen klickst du auf den Dateinamen, bearbeitest das Feld **Dokumentart** und speicherst. Der Dateiname und bestehende Freigaben bleiben dabei erhalten. Im Mieterportal ist die Dokumentart nicht sichtbar.

Filtere etwa nach Objekt oder Mietvertrag. Mit **Nur nicht zugeordnete** findest du Dateien, die noch auf ihre Zuordnung warten, auch wenn sie schon eine Dokumentart haben. Klicke auf den Dateinamen, prüfe die Verknüpfungen und speichere die Auswahl. Eine falsche Zuordnung kannst du hier auch ändern.

Änderst du nur die Dokumentart, bleibt eine zwischenzeitlich geänderte Zuordnung erhalten. Bearbeitet ihr gleichzeitig dieselbe Angabe, meldet mietkartei einen Konflikt. Lade die Seite neu und prüfe die aktuelle Fassung, bevor du erneut speicherst.

Für eine Rechnung wählst du **Rechnungen im Belegeingang prüfen**. Vergleiche die erkannten Angaben mit dem Original. Erst wenn du den [Beleg übernimmst](nebenkostenabrechnung.md#belegeingang-fur-rechnungen), kannst du ihn in der Abrechnung verwenden.

## Inhalte durchsuchen (KI-Assistent & API)

Beim Hochladen von Textdateien (`.txt`, `.csv`, `.xml`, `.json`) und textbasierten PDFs liest mietkartei den Text automatisch seitenweise aus. Bei Uploads über **Dokumente** oder den Reiter **Dokumente** eines Mietvertrags wertet der Browser PDFs direkt per PDF.js aus (bis zu 100 Seiten bzw. 512 KB extrahierter Text; längere PDFs werden trotzdem vollständig gespeichert, mit den ersten bis zu 100 Seiten im Suchindex). Uploads über API oder MCP, abgelegte Serienbriefe und wiederhergestellte Sicherungen nutzen eine leichte Auswertung direkt auf dem Server (ebenfalls als Ausweichweg, falls der Browser eine PDF nicht lesen kann). Bereits vor dieser Funktion vorhandene Dokumente werden automatisch im Hintergrund durch den stündlichen Job nachindiziert. Gescannte Bilder ohne Textebene bleiben als Datei abrufbar, erscheinen aber nicht in der Textsuche.

Über den [Hilfe-Assistenten, MCP oder die REST-API](ki-assistenten.md#dokumentinhalte-durchsuchen) (`search_document_contents` und `get_document_text`) findest du Klauseln, Summen oder Beschlüsse in deinen abgelegten Dateien wieder – jeweils mit Dokumentname, Seitenzahl und passendem Auszug als Beleg. Der Suchindex wird aus den Dateien abgeleitet und beim Löschen eines Dokuments oder Zurücksetzen des Kontos automatisch mitentfernt; im Datenexport sind die Originaldateien enthalten.

## Eine Rechnung für mehrere Belege

Du hast die Gasrechnung auf Raumheizung und Warmwasser aufgeteilt? Öffne unter **Dokumente** den Dateinamen oder wähle die Datei beim Hochladen aus. Suche im Feld **Betriebskostenbelege** nach dem ersten Beleg, wähle ihn aus und füge den zweiten hinzu. Prüfe Objekt, Zeitraum und Betrag und speichere die Auswahl. Du kannst bis zu 100 Belege desselben Objekts auswählen, auch aus verschiedenen Jahren.

Die Datei zählt für jeden ausgewählten Beleg als Nachweis. Die Beträge und Umlageschlüssel bleiben unverändert. Im Belegpaket liegt die Rechnung einmal. Bei den weiteren Positionen verweist die Übersicht auf die erste Belegnummer.

Um nur eine Zuordnung zu lösen, klicke auf das Kreuz beim betreffenden Beleg und speichere. **Löschen** unter **Dokumente** entfernt die Datei für alle Belege. Änderst du die Zuordnung, prüfe die Belegfreigabe im Mieterportal erneut. Gib die Datei nur frei, wenn der Mieter die ganze Rechnung sehen darf.

## Was sieht der Mieter?

Das Hochladen allein gibt die Datei nicht frei. Öffne am Mietvertrag das [Mieterportal](mieterportal.md) und wähle die Dokumente aus, die über den Vertragslink sichtbar sein sollen. Bei einer Anfrage zur Belegeinsicht prüfst du die Freigabe für die jeweilige Abrechnung und Datei.

## PDFs aus Paperless-ngx holen

Diese Verbindung gibt es für den Kontoinhaber einer selbst gehosteten Installation. Der Betreiber muss zuvor die [Paperless-Adresse und den Schlüssel hinterlegen](../selbst-hosten.md#paperless-ngx). Verwende ein Paperless-Konto mit Leserechten für die benötigten Dokumente und Tags.

1. Öffne **Einstellungen → Paperless-ngx**. Gib die freigegebene Basisadresse ohne `/api` und das API-Token aus dem Paperless-Profil ein. Wähle **Verbindung testen und speichern**.
2. Wähle den **Paperless-Tag**. Unter **Neue Dokumente ablegen unter** bestimmst du, ob die PDFs im Posteingang oder direkt bei einem Objekt, Mietvertrag oder Mieter landen.
3. Enthält der Tag zum Beispiel nur Rechnungen, wähle **Rechnung** als **Dokumentart** für die neuen PDFs. Bei unterschiedlichen Dokumenten lass das Feld leer und trage die Art später einzeln unter **Dokumente** ein.
4. Klicke auf **Dokumente holen**. Pro Seite übernimmt mietkartei bis zu zehn PDFs mit jeweils höchstens 10 MB. Mit **Nächste Seite holen** fährst du fort.

Du startest jeden Import selbst. In Paperless bleiben Originale und Tags unverändert. An der Adresse und der Dokumentnummer erkennt mietkartei bereits importierte PDFs. Bei einem erneuten Abruf behalten sie ihre Dokumentart und Zuordnung. Verwende für dieselbe Datei nur einen Importweg, damit du sie nicht zusätzlich von Hand hochlädst.

## Verbindung trennen oder umziehen

**Verbindung trennen** löscht das gespeicherte API-Token. Die übernommenen Dateien und ihre Importkennungen bleiben erhalten. Nach einem [Umzug](umziehen.md) verbindest du Paperless unter derselben Adresse erneut. Das Token ist im Export nicht enthalten.

## Belege per E-Mail weiterleiten

Ist auf deiner Instanz ein E-Mail-Eingang eingerichtet (siehe [Selbst hosten](../selbst-hosten.md#e-mail-belegeingang)), kannst du Rechnungen, Versorgungsabrechnungen und WEG-Unterlagen direkt weiterleiten.

1. Öffne als Kontoinhaber **Einstellungen → E-Mail-Eingang** und wähle **Eingangsadresse erstellen**. Die geheime Adresse (oder das Token ohne hinterlegte Empfangsdomain) wird nur einmal angezeigt. Kopiere sie sofort.
2. Lege auf Wunsch ein **Standardobjekt** und eine **Dokumentart** (zum Beispiel `Rechnung`) fest. Lässt du das Standardobjekt leer, landen eingehende Dateien im Posteingang unter **Dokumente** und im [Belegeingang](nebenkostenabrechnung.md#belegeingang-fur-rechnungen).
3. Leite Belege an diese Adresse weiter. mietkartei übernimmt gültige Anhänge als PDF, JPG, PNG oder WebP (jeweils höchstens 10 MB), Rechnungs-XML (bis 2 MB) sowie als Datei weitergeleitete E-Mails (`.eml`). Insgesamt speichert mietkartei bis zu 10 Anhänge je E-Mail. Eingebettete Signaturbilder werden automatisch ignoriert; enthält eine E-Mail ausschließlich Inline-Bilder, bleiben nur Dateien ab 25 KB erhalten.

Jede Person, die die Eingangsadresse kennt, kann Dateien an dein Konto schicken. Aus Datenschutzgründen wird der Text der E-Mail weder gespeichert noch protokolliert. Mit **Neue Adresse erstellen** machst du eine bisherige Adresse sofort ungültig, ohne deine Standardzuordnung zu verlieren. Mit **Adresse widerrufen** schaltest du den Eingang ab – das funktioniert auch bei abgelaufenem Abo. Die Eingangsadresse ist im Kontoexport nicht enthalten.
