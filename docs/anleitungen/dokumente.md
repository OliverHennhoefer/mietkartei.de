---
title: Dokumente ablegen und aus Paperless-ngx übernehmen
description: "Mietverträge, Belege und Fotos in mietkartei hochladen, zuordnen und freigeben. Auf der eigenen Instanz PDFs aus Paperless-ngx nach Tag importieren."
---

# Dokumente ablegen und aus Paperless-ngx übernehmen

Den unterschriebenen Mietvertrag brauchst du später bei der Wohnung, die Rechnung des Heizungsbetriebs bei der Abrechnung. Unter **Dokumente** kannst du Dateien direkt zuordnen oder zuerst sammeln und später sortieren.

## Eine Datei hochladen

1. Öffne **Dokumente → Dokument hochladen** und wähle eine Datei mit höchstens 10 MB.
2. Gib ihr auf Wunsch einen Namen wie „Übergabe EG links, März 2026“. Lässt du das Feld leer, bleibt der Dateiname stehen.
3. Wähle die passende Verknüpfung, zum Beispiel den Mietvertrag für EG links. Mit **Keine Verknüpfung** kannst du die Zuordnung offenlassen.
4. Klicke auf **Hochladen**. In der Spalte **Verknüpft mit** siehst du, wohin die Datei gehört.

Kennst du den Mietvertrag bereits, kannst du die Datei auch direkt in dessen Reiter **Dokumente** hochladen.

## Dateien wiederfinden und zuordnen

Filtere unter **Dokumente** etwa nach Objekt oder Mietvertrag. Mit **Nur nicht zugeordnete** findest du Dateien, die noch auf ihre Zuordnung warten. Klicke auf den Dateinamen, prüfe die Verknüpfungen und speichere die Auswahl. Eine falsche Zuordnung kannst du hier auch ändern.

Für eine Rechnung wählst du **Rechnungen im Belegeingang prüfen**. Vergleiche die erkannten Angaben mit dem Original. Erst wenn du den [Beleg übernimmst](nebenkostenabrechnung.md#belegeingang-fur-rechnungen), kannst du ihn in der Abrechnung verwenden.

## Was sieht der Mieter?

Das Hochladen allein gibt die Datei nicht frei. Öffne am Mietvertrag das [Mieterportal](mieterportal.md) und wähle die Dokumente aus, die über den Vertragslink sichtbar sein sollen. Bei einer Anfrage zur Belegeinsicht prüfst du die Freigabe für die jeweilige Abrechnung und Datei.

## PDFs aus Paperless-ngx holen

Diese Verbindung gibt es für den Kontoinhaber einer selbst gehosteten Installation. Der Betreiber muss zuvor die [Paperless-Adresse und den Schlüssel hinterlegen](../selbst-hosten.md#paperless-ngx). Verwende ein Paperless-Konto mit Leserechten für die benötigten Dokumente und Tags.

1. Öffne **Einstellungen → Paperless-ngx**. Gib die freigegebene Basisadresse ohne `/api` und das API-Token aus dem Paperless-Profil ein. Wähle **Verbindung testen und speichern**.
2. Wähle den **Paperless-Tag**. Unter **Neue Dokumente ablegen unter** bestimmst du, ob die PDFs im Posteingang oder direkt bei einem Objekt, Mietvertrag oder Mieter landen.
3. Klicke auf **Dokumente holen**. Pro Seite übernimmt mietkartei bis zu zehn PDFs mit jeweils höchstens 10 MB. Mit **Nächste Seite holen** fährst du fort.

Du startest jeden Import selbst. In Paperless bleiben Originale und Tags unverändert. An der Adresse und der Dokumentnummer erkennt mietkartei bereits importierte PDFs. Ein erneuter Abruf ändert ihre Zuordnung nicht. Verwende für dieselbe Datei nur einen Importweg, damit du sie nicht zusätzlich von Hand hochlädst.

## Verbindung trennen oder umziehen

**Verbindung trennen** löscht das gespeicherte API-Token. Die übernommenen Dateien und ihre Importkennungen bleiben erhalten. Nach einem [Umzug](umziehen.md) verbindest du Paperless unter derselben Adresse erneut. Das Token ist im Export nicht enthalten.
