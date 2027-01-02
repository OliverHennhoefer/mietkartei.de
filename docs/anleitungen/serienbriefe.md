---
title: Briefe und Serienbriefe
description: "Eine Briefvorlage mit Platzhaltern anlegen, die Anschrift für jeden Mietvertrag prüfen und einzelne Briefe als PDF oder eine ganze Serie als ZIP herunterladen."
---

# Briefe und Serienbriefe

Du brauchst die Zählerstände von drei Wohnungen im selben Haus? Unter **Objekte → dein Objekt → Briefe** (anfangs unter **Mehr**, bis eine Vorlage oder ein Brief angelegt ist) schreibst du den Text einmal. Jeder ausgewählte Mietvertrag bekommt einen eigenen Brief mit Anschrift und persönlicher Anrede.

Für einen einzelnen Brief kannst du auch beim **Mietvertrag → Dokumente → Brief schreiben** beginnen. Dann ist dieser Vertrag schon ausgewählt.

## Vorlage und Text wählen

Wähle unter **Briefvorlage** das Beispiel **Zählerstände anfordern** oder beginne mit **Eigener Brief**. Klicke in den Betreff oder den Brieftext und dann auf einen Platzhalter. So wird aus `Ablesung für {{Einheit}}` bei der ersten Wohnung „Ablesung für EG links“ und bei der zweiten „Ablesung für OG rechts“.

![Brieftext und Empfängerauswahl für zwei Mietverträge mit der Vorschau für Erika Sommer](../assets/screenshots/serienbrief.png)

| Platzhalter | Beispiel im Brief |
| --- | --- |
| `{{Anrede}}` | Guten Tag Frau Sommer, |
| `{{Mieter}}` | Erika Sommer |
| `{{Einheit}}` | EG links |
| `{{Objekt}}` | Lindenstraße 4 |
| `{{Adresse}}` | Lindenstraße 4, 10115 Berlin |
| `{{Mietbeginn}}` | 01.01.2025 |
| `{{Datum}}` | 26.12.2026 |
| `{{Vermieter}}` | Vera Vermieterin |

Den Standard-Absender hinterlegst du unter **Einstellungen → Profil → Vermieter (Absender)**. Dort legst du bei Bedarf weitere Absender an und wählst sie beim jeweiligen Objekt unter **Vermieter (Absender)** aus. Das heutige Datum, die Grußformel und den Namen des Absenders fügt mietkartei automatisch ein. Eine Leerzeile beginnt einen neuen Absatz.

Mit **Als Vorlage speichern** legst du Betreff und Text für alle Objekte deines Kontos ab. Die Empfängerauswahl bleibt beim aktuellen Brief. Verwende für Namen und Anschriften Platzhalter, damit beim nächsten Mal keine persönlichen Angaben im Text stehen bleiben. Unter **Vorlage bearbeiten** kannst du eine eigene Vorlage aktualisieren, unter einem neuen Namen kopieren oder löschen.

## Empfänger prüfen und Briefe ablegen

1. Wähle einen oder mehrere laufende Mietverträge des Objekts aus. Mit **Alle auswählen** markierst du alle Verträge. Pro Durchgang kannst du bis zu 35 Briefe ablegen.
2. Wechsle unter **Vorschau für** zwischen den Empfängern. Prüfe vor allem die Anschrift. Die Postanschrift des Ansprechpartners hat Vorrang vor den übrigen Mieteranschriften und der Objektadresse. Bei [mehreren Hauptmietern](mietvertrag.md#mehrere-hauptmieter-in-einem-vertrag) nennt das Schreiben alle aktuellen Hauptmieter. Ältere Verträge behalten bis zur Umstellung die bisherige Anrede. Prüfe bei rechtlich wichtigen Schreiben, ob alle Vertragsparteien einzeln genannt werden müssen.
3. Klicke auf **Brief als PDF ablegen** oder bei mehreren Empfängern auf **Briefe als PDFs ablegen**. Unter **Abgelegte Briefe** öffnest du die einzelnen PDFs oder lädst die Serie als ZIP herunter. Jeder Brief steht auch unter **Dokumente** beim jeweiligen Mietvertrag. Spätere Änderungen an Vorlagen und Stammdaten lassen die abgelegten PDFs unverändert.

Fehlt eine Anschrift, öffnet der Link zum Ergänzen einen neuen Tab. Klicke anschließend im Brief auf **Adressen aktualisieren**. Der Entwurf bleibt erhalten. Wähle die betroffenen Empfänger erneut aus und prüfe die Vorschau.

Die Vorschau zeigt die Schreibweise der PDF-Schrift, zum Beispiel „Yilmaz“ für „Yılmaz“. Kann die Schrift ein Zeichen nur durch ein Fragezeichen ersetzen, nennt mietkartei das Zeichen und den betroffenen Brief. In diesem Fall speichert mietkartei keinen der ausgewählten Briefe.

Die Ablage verschickt keine Briefe. Möchtest du ein Schreiben im [Mieterportal](mieterportal.md) zeigen, gib es dort beim passenden Mietvertrag ausdrücklich frei.

## Serienbriefe mit einem KI-Assistenten erstellen

Du kannst [deinen Assistenten](ki-assistenten.md) auch über MCP oder die REST-API mit den Briefen eines Objekts arbeiten lassen. Verwende als `id` die Objekt-ID aus `list_properties`.

1. Mit `list_letter_templates` erhältst du die gespeicherten Vorlagen und Platzhalter. `save_letter_template` speichert `name`, `subject` und `body`. Mit `templateId` ersetzt du eine vorhandene Vorlage. `delete_letter_template` löscht sie. Vorlagen gelten für alle Objekte des Kontos.
2. Prüfe mit `get_letter_audience` die Empfänger. Übergib an `preview_property_letter` die `leaseId`, den Betreff (`subject`) und den Text (`body`). Die Vorschau zeigt den fertigen Brief. Das PDF erhältst du mit denselben Angaben per `POST /api/v1/properties/{id}/letters/preview/pdf`. Für die Vorschau genügt Lesezugriff.
3. Zum Ablegen übergibst du an `file_property_letters` oder `POST /api/v1/properties/{id}/letters` denselben Betreff und Text sowie `recipients` mit bis zu 35 Empfängern, etwa `[{"leaseId":"…","version":"…"}]`. Verwende jeweils die Werte aus der Vorschau. Ändert sich eine Anschrift, prüfe die Vorschau erneut. Jeder Aufruf legt eine neue Serie ab. Die Briefe werden weder versendet noch im Mieterportal freigegeben.
4. Über `list_letter_batches` findest du die gespeicherten Serien. Lade die gesamte Serie per `GET /api/v1/properties/{id}/letters/{batchId}/zip` oder einen einzelnen Brief per `GET /api/v1/documents/{id}/file` mit seiner Dokument-ID herunter.
