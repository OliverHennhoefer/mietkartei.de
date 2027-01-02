---
title: KI-Assistenten anbinden
description: "Wie du Gemini, Claude, ChatGPT, Cursor oder einen anderen KI-Assistenten über den MCP-Server von mietkartei an deine Daten anbindest, was er lesen und ändern darf und wie die REST-API funktioniert."
---

# KI-Assistenten anbinden

mietkartei hat einen MCP-Server. Über ihn kann ein KI-Assistent wie Gemini, Claude oder ChatGPT deine Daten lesen und auf Wunsch einzelne Dinge eintragen. Du kannst dann zum Beispiel fragen:

- „Wer ist mit der Miete im Rückstand, und seit wann?“
- „Welcher Mieter ist am wenigsten profitabel, und warum?“
- „Wie hoch war meine Nettomietrendite im letzten Jahr, und wo liegen meine Nebenkosten über dem Betriebskostenspiegel?“
- „Wie hoch sind die Verzugszinsen für den Rückstand im Vertrag Erdgeschoss links?“
- „Welche Zahlen trage ich 2025 für die Lindenstraße in die Anlage V ein?“
- „Welche Fristen stehen in den nächsten drei Monaten an?“
- „Wie viele Plätze sind bei der Heizungswartung am Freitag noch frei?“
- „Trag die Grundsteuer 2026 über 612,40 € für das Haus in der Lindenstraße ein.“
- „Hier ist die Rechnung vom Klempner. Ordne den passenden Bankumsatz als Reparatur der Wohnung zu.“
- „Auf dem Foto steht der Wasserzähler im Bad der Wohnung 3. Trag den Stand von heute ein.“

MCP steht für Model Context Protocol, einen offenen Standard, über den KI-Assistenten mit anderen Programmen sprechen. Die Adresse des Servers ist `https://app.mietkartei.de/mcp`. Betreibst du mietkartei selbst, nimmst du stattdessen deine eigene Adresse mit `/mcp` am Ende.

## Der Hilfe-Assistent in der App

Unten rechts in mietkartei sitzt ein Hilfe-Assistent. Er nutzt dieselben Werkzeuge wie ein angebundener KI-Assistent, nur direkt im Chat der App. Was er darf, legst du als Vermieter unter **Einstellungen → Zugänge** fest, in derselben Liste wie deine Mitverwalter:

- **Nur Hilfe** (Standard): Er beantwortet Fragen zur Bedienung und zur Vermietung aus der Dokumentation und sieht keine Daten deines Kontos.
- **Leser**: Er liest die Daten deines Kontos und beantwortet Fragen wie „Wer ist mit der Miete im Rückstand?“. Ändern kann er nichts.
- **Verwalter**: Er schlägt zusätzlich Änderungen vor, etwa eine neue Aufgabe oder eine Zahlung. Bei mehreren unabhängigen Schritten (zum Beispiel mehreren Aufgaben oder Zahlungen) legt er einen **Aktionsplan** mit bis zu acht Änderungen an. Im Chat erscheint dann eine Karte mit allen Details und Checkboxen; folgenreiche Schritte bleiben zunächst abgewählt. Du kannst einzelne Schritte an- oder abwählen, ausgewählte Schritte der Reihe nach ausführen oder **Alle verwerfen**. Ausgeführt wird erst, was du bestätigst. Die Änderung steht im Protokoll unter deinem Namen.

Während der Assistent Kontodaten abruft oder einen Vorschlag vorbereitet, zeigt er live im Chat an, woran er gerade arbeitet; eine laufende Anfrage kannst du jederzeit stoppen.

Der Assistent kennt die Seite, auf der du dich gerade befindest, damit du etwa in einem Mietvertrag oder Objekt nicht erst die Zuordnung erklären musst. Bei **Nur Hilfe** sendet die App dabei weder den Seitentitel noch Datensatz-IDs mit; geheime Links (wie Mieterportal, Selbstauskunft oder Besichtigungsbuchung) werden nie übertragen.

Über die Büroklammer im Eingabefeld (oder per Drag-and-Drop bzw. Einfügen aus der Zwischenablage) kannst du bis zu zwei Bilder (JPEG, PNG oder WebP, zusammen höchstens 2 MB nach Komprimierung, Rohdateien bis 15 MB) sowie PDF-Dateien (bis 15 MB) anhängen. PDF-Text liest mietkartei lokal in deinem Browser aus und schickt nur den Textausschnitt (höchstens 12.000 Zeichen) mit – so funktionieren PDFs mit jedem Anbieter. Ist der Text länger, weist dich der Chat darauf hin. In Browsern mit Spracherkennung bietet das Mikrofon-Symbol zudem ein deutsches Sprachdiktat; der Browser kann die Tonaufnahme dabei an seinen Anbieter übermitteln.

Nach dem Ausführen zeigt die Karte das Ergebnis der Änderung. Einen neuen Link zum Mieterportal, zur Selbstauskunft oder zur Besichtigung kopierst du direkt aus der Karte. Der vorherige Link wird dadurch ungültig. Kopiere den neuen Link vor dem Verlassen der Seite. Das Ergebnis der Bestätigung bleibt im Browser und wird bei der nächsten Frage nicht an das Sprachmodell geschickt.

Deine letzten Chats speichert der Browser nur für den aktuellen Tab (`sessionStorage`, getrennt je Konto und Zugang, höchstens zehn Verläufe). Beim Abmelden oder Schließen des Tabs werden sie gelöscht. Über die Kopfzeile startest du mit **Neuer Chat** eine neue Unterhaltung, wechselst über das Verlaufs-Symbol zwischen gespeicherten Chats oder entfernst sie nach Rückfrage mit **Verlauf löschen**. Auf dem Server werden keine Chatverläufe gespeichert; einmalige Zugangslinks und angehängte Bilddateien werden auch lokal nicht abgelegt.

Bei langen Listen und Abrechnungen kann der Assistent einzelne Abschnitte nachladen. Dabei liest er die aktuellen Daten erneut. Ändert sich der Bestand während der Abfrage, können sich Einträge verschieben. Frage bei großen Beständen möglichst gezielt nach einem Objekt oder Zeitraum.

Für **Leser** und **Verwalter** bestätigst du, dass der Assistent dafür Daten deines Kontos an den Anbieter des Sprachmodells schickt, auch Namen, Verträge und Zahlungen deiner Mieter. Wechselt der Anbieter, antwortet er wieder nur aus der Dokumentation, bis du erneut bestätigst. Für Personen mit Lesezugriff liest er höchstens.

Unter **Einstellungen → Zugänge** kannst du außerdem einen eigenen API-Schlüssel von Anthropic, OpenAI, Google oder **Mistral AI (EU)** hinterlegen – oder einen **eigenen OpenAI-kompatiblen Endpunkt** eintragen (etwa OpenRouter oder beim Selbst-Hosten ein lokales Ollama). Dann fragt der Assistent deinen Anbieter, rechnet direkt mit dir ab, und das Monatslimit entfällt. Auf `app.mietkartei.de` sind für eigene Endpunkte nur öffentliche HTTPS-Adressen erlaubt; in selbst gehosteten Installationen sind auch lokale Adressen wie `http://localhost:11434/v1` zulässig (ein API-Schlüssel ist dort optional). Der Schlüssel wird verschlüsselt gespeichert und nie wieder angezeigt. Löschen kannst du ihn jederzeit, auch wenn dein Konto nur noch lesbar ist.

Wenn der Assistent mindestens die Rolle **Leser** hat und deine Zustimmung zur Datenweitergabe vorliegt, steht in mehreren Import-Dialogen zusätzlich die freiwillige Schaltfläche **Mit KI auslesen** bereit: im **Belegeingang**, beim **WEG-Import**, bei **Bestand aus Dokumenten übernehmen** (verlinkt unter **Einstellungen → Datenübernahme**) sowie für PDF-Kontoauszüge unter **Bank → Import**. Die KI füllt dabei nur einen prüfbaren Entwurf aus und speichert nichts ohne deine Bestätigung.

### KI-Vorschläge in der App

Sobald der Hilfe-Assistent unter **Einstellungen → Zugänge** als **Leser** oder **Verwalter** freigegeben ist (mit Zustimmung zur Datenweitergabe), bietet mietkartei an vier Stellen vorbereitende KI-Vorschläge an. **Nichts wird automatisch verschickt oder gebucht** – du prüfst, änderst und bestätigst jeden Schritt selbst. Weder die gesendeten Daten noch die Vorschläge werden auf dem Server gespeichert.

- **Mieterportal – Mit KI entwerfen** erstellt bei offenen Anliegen zu einer Abrechnung eine sachliche Antwort in der Sie-Form. Der KI-Anbieter erhält dafür das ursprüngliche Anliegen, bis zu sechs der jüngsten Nachrichten im Verlauf sowie die genauen Beträge, Verteilerschlüssel und passende Rechtsgrundlagen. Ist das Textfeld leer, fügt mietkartei den Entwurf ein. Hast du bereits Text geschrieben, kannst du den Entwurf in einer Vorschau prüfen und übernehmen.
- **Nebenkostenabrechnung – Mit KI prüfen:** Bei Entwürfen fasst eine Vorprüfung auffällige Vorjahressprünge, Abweichungen zum Betriebskostenspiegel, fehlende Belege und Zahlungen ohne Beleg sowie offene Empfängerprüfungen zusammen.
- **Bankumsätze – Mit KI vorschlagen:** Bei offenen Umsätzen schlägt mietkartei einen passenden Mietvertrag, ein Gegenkonto, eine Ausgabe, eine sonstige Buchung oder eine Aufteilung vor. Vorgeschlagene IDs werden serverseitig gegen deine Kontodaten geprüft; erst mit **Übernehmen** füllt mietkartei die Formularfelder vor, und gebucht wird erst mit deinem Klick.
- **Aufgaben – Mit KI zusammenfassen:** Eine einklappbare Karte (**Monatsübersicht (KI)**) fasst für den aktuellen Monat Rückstände, offene Aufgaben, Fristen der nächsten 30 Tage und (außer bei Lesezugriff) die Zahl offener Bankumsätze mit sicheren Direktlinks zusammen.

Personen mit **Lesezugriff** können weder Antwortentwürfe noch Bankvorschläge anfordern und sehen in der Monatsübersicht keine Bankumsätze. Bei abgelaufener Testphase bleiben die Vorschläge gesperrt. Fehlt nur deine persönliche Zustimmung, kannst du sie direkt am jeweiligen Vorschlag mit einem Haken erteilen. Fehlgeschlagene, abgeschnittene oder ungültige Anfragen werden nicht auf dein Monatskontingent angerechnet.

## claude.ai, Claude-App und ChatGPT

Hier brauchst du keinen Schlüssel. Du trägst nur die Adresse ein und meldest dich bei mietkartei an:

1. Füge in den Einstellungen deines Assistenten einen eigenen Connector hinzu. Bei Claude heißt das **Einstellungen → Connectors → Eigenen Connector hinzufügen**. Bei ChatGPT findest du es unter den Apps bzw. Connectors, je nach Tarif mit eingeschaltetem Entwicklermodus.
2. Gib als Adresse `https://app.mietkartei.de/mcp` ein. Weitere Angaben wie eine Client-ID brauchst du nicht.
3. Beim Verbinden öffnet sich mietkartei. Melde dich an, falls nötig. Danach siehst du, welche App zugreifen möchte und wohin es danach weitergeht.
4. Wähle die [Rechte](#was-der-assistent-darf) und klicke auf **Erlauben**.

Die Verbindung erscheint danach unter **Einstellungen → KI-Assistenten → Verbundene Apps**. Dort trennst du sie auch wieder. Nutzt die App die Verbindung 90 Tage lang nicht, endet sie von selbst.

## Andere Assistenten: API-Schlüssel anlegen

Claude Code, Claude Desktop, Cursor und eigene Programme melden sich mit einem API-Schlüssel an. Den legst du in mietkartei unter **Einstellungen → KI-Assistenten** mit **Neuer Schlüssel** an:

1. Gib dem Schlüssel einen Namen, an dem du ihn wiedererkennst, etwa „Claude auf dem Laptop“.
2. Wähle die [Rechte](#was-der-assistent-darf). Für Fragen reicht **Nur lesen**.
3. Wähle, wie lange der Schlüssel gilt (30, 90 oder 365 Tage).
4. Kopiere den Schlüssel sofort. Er beginnt mit `mk_` und wird nur dieses eine Mal angezeigt.

Unter dem neuen Schlüssel zeigt mietkartei gleich die passenden Befehle zum Einrichten an, mit deinem Schlüssel schon eingesetzt.

## Einrichten

### Claude Code

```sh
claude mcp add --transport http mietkartei https://app.mietkartei.de/mcp --header "Authorization: Bearer mk_…"
```

### Claude Desktop, Cursor und andere MCP-Clients

Clients, die nur lokale MCP-Server starten, verbinden sich über das Hilfsprogramm `mcp-remote`. Dafür muss Node.js installiert sein. In die Konfigurationsdatei des Clients (bei Claude Desktop unter **Einstellungen → Entwickler → Konfiguration bearbeiten**) kommt:

```json
{
  "mcpServers": {
    "mietkartei": {
      "command": "npx",
      "args": [
        "mcp-remote",
        "https://app.mietkartei.de/mcp",
        "--header",
        "Authorization: Bearer mk_…"
      ]
    }
  }
}
```

Danach startest du den Client neu.

## Was der Assistent darf

Alle Rechte umfassen die Fachdaten deines Kontos einschließlich der persönlichen Daten deiner Mieter. Vertraue sie nur Programmen an, die du kennst. Wähle genau ein Profil für den jeweiligen Schlüssel oder die App.

| Rechte | Was das Profil erlaubt |
| --- | --- |
| Nur lesen (`read`) | Fachdaten abfragen, einschließlich zugeordneter Dokumente |
| Lesen und erfassen (`capture`) | Zusätzlich Aufgaben, Belege, Ausgaben, Zählerstände und Dokumente erfassen sowie Aufgaben erledigen |
| Lesen und buchen (`finance`) | Zusätzlich Zahlungen und Kautionen buchen und Bankumsätze zuordnen |
| Lesen und schreiben (`write`) | Fachdaten anlegen, bearbeiten und löschen, Buchungen vornehmen und Links erneuern |
| Lesen und Konto verwalten (`manage`) | Nur für Inhaber. Der Assistent kann den Standard-Absender, weitere Absender sowie die Absender-Zuordnung je Objekt und Benachrichtigungszeiten ändern, Kalender-Links ersetzen oder widerrufen, Zugänge einsehen, Rollen ändern und Einladungen widerrufen. Er kann manuelle Bankkonten verwalten, Kontoauszüge importieren und das Empfängerkonto für neue Briefe und GiroCodes ändern. Er kann auch Eigentumsanteile und private Zahlungs- und Steuerdaten von Miteigentümern verwalten. |
| Lesen und Daten exportieren (`export`) | Als Inhaber über `GET /api/v1/exports/account` eine vollständige ZIP-Sicherung einschließlich aller Dokumente herunterladen. Dieses Profil gibt es nur für API-Schlüssel. |

Verwaltung und Gesamtexport musst du separat freigeben. Vorhandene Schreibschlüssel behalten ihre bisherigen Rechte. Ein Wechsel der Benutzerrolle begrenzt auch bereits ausgestellte Schlüssel. Die Berechtigungen des Chats in der App bleiben davon unabhängig.

Mit `get_account_settings` liest du den Absender und die persönlichen Einstellungen für Hinweise und Kalender. Über `list_sender_profiles`, `create_sender_profile`, `update_sender_profile`, `set_default_sender_profile`, `delete_sender_profile`, `get_property_sender` und `assign_property_sender` verwaltest du mehrere Absender und ordnest sie einzelnen Objekten zu. Die Antwort enthält keine gespeicherten Zugangslinks oder Schlüssel. `list_account_access` zeigt die Mitglieder und offenen Einladungen. Bestätige eine Rollenänderung, einen Widerruf, das Löschen eines Absenders oder den Ersatz des Kalender-Links vor dem Aufruf ausdrücklich. Übermittle erst dann `confirm: true`.

**Lesen** kann der Assistent Objekte und Einheiten, Mieter, Mietverträge mit Mietänderungen, Übergabeprotokollen, Kaution und Kautionsabrechnung, das Mietkonto jedes Vertrags, Salden und Rückstände, den Mahnstand mit Verzugszinsen, Belege, Kostenarten und Umlageschlüssel (inkl. eigener Anteile), Betriebskostenabrechnungen, Hausgeldabrechnungen von Eigentumswohnungen, Ausgaben, Bankkonten und Bankumsätze mit dem Zuordnungsvorschlag, Zähler mit allen Zählerständen, Dienstleister, Dokumente mit ihrer Zuordnung, das Protokoll der letzten Änderungen, die Auswertung mit Rendite und Cashflow, der Prognose und dem Nebenkosten-Vergleich, einen Vergleich der Mietverträge (was jeder Mieter gezahlt und an Kosten verursacht hat, mit Rückstand und Mahnungen), was die Miete eines Vertrags als Nächstes darf (Index, Staffel, Kappungsgrenze), die [Steuerübersicht](steuer.md) je Objekt und Jahr, Fristen und Aufgaben. Zu jeder gesetzlichen Frist nennt mietkartei die Rechtsgrundlage, und den Wortlaut der Paragraphen, die mietkartei anwendet (Mietrecht des BGB, Betriebskostenverordnung, Heizkostenverordnung, CO2-Kostenaufteilungsgesetz und einzelne Paragraphen des EStG), liest der Assistent in der aktuellen Fassung von [gesetze-im-internet.de](https://www.gesetze-im-internet.de/). So zitiert er das Gesetz statt aus dem Gedächtnis. Eine Rechtsberatung ersetzt das nicht.

**Schreiben** kann der Assistent mit Schreibrechten fast alles, was du auch in mietkartei selbst machst:

- Objekte, Einheiten und Mieter anlegen, ändern, archivieren und wieder zurückholen,
- Mietverträge anlegen und ändern, Mieter hinzufügen, den Personenstand fortschreiben, eine Kündigung mit Vertragsende eintragen,
- die Kaution buchen und abrechnen,
- Zahlungen und Korrekturen auf dem Mietkonto buchen, Zahlungserinnerungen und Mahnungen schreiben,
- Mietänderungen, Staffelstufen, Indexmieterhöhungen und Mieterhöhungen auf die Vergleichsmiete samt Zustimmung eintragen,
- Belege, Kostenarten, Umlageschlüssel und Abrechnungskreise pflegen, die Betriebskostenabrechnung erstellen, freigeben und die Zustellung eintragen,
- Hausgeldabrechnungen, Zähler und Zählerstände, Versicherungen, AfA, Schuldzinsen und Finanzierung erfassen,
- Ausgaben, Aufgaben und Dienstleister anlegen, ändern und löschen,
- [Terminvergaben](#terminvergabe) planen und verwalten, Aushänge bearbeiten und Buchungen stornieren,
- [Übergabeprotokolle](#ubergabeprotokolle) zum Einzug oder Auszug mit Fotos und Zählerständen anlegen, bearbeiten und löschen,
- Bankumsätze zuordnen (bei Ausgaben auch aufgeteilt auf mehrere Gegenkonten oder Kategorien), ignorieren oder zurücknehmen, Gegenkonten und Zuordnungsregeln pflegen,
- eine Neuvermietung mit Besichtigungsterminen, Interessenten, Selbstauskunft und Zusage führen,
- den Link zum Mieterportal erstellen, Dokumente und Belege dort freigeben, Anliegen im Nachrichtenverlauf beantworten (`inquiries[].messages`, ohne E-Mail-Versand) und gemeldete Zählerstände übernehmen,
- Dokumente hochladen, lesen, zuordnen und löschen.

So reicht es, dem Assistenten eine Rechnung oder das Foto eines Zählers zu zeigen: Er liest Betrag, Datum und Zählerstand ab, trägt sie ein und legt die Datei auf Wunsch gleich mit ab (über MCP bis 5 MB, über die [REST-API](#dokumente-hochladen) bis 10 MB).

Eine Ausgabe kann der Assistent auf zwei bis vier Gegenkonten oder Kategorien aufteilen, etwa eine Darlehensrate auf Zinsen und Tilgung. Alle Teile gehören zum selben Objekt oder zur selben Einheit. Ohne deine Angabe übernimmt mietkartei das Objekt, wenn sich aus den Gegenkonten genau eines ergibt. Bei verschiedenen Objekten musst du das Objekt oder die Einheit für die gesamte Buchung angeben. Ohne Objektbezug zählt die Ausgabe zum gesamten Bestand.

Im Hilfe-Assistenten siehst du vor der Bestätigung zu jedem Teil den Betrag und die Kategorie oder den Namen des Gegenkontos. Hast du eine Kontonummer hinterlegt, steht sie vor dem Namen.

Jede Änderung läuft durch dieselben Prüfungen wie das Formular in mietkartei. Lehnt mietkartei eine Eingabe ab, bekommt der Assistent dieselbe Meldung, die du im Formular sehen würdest, und kann sie dir erklären. Briefe wie Mahnungen, Mieterhöhungen und Abrechnungen erstellt der Assistent nur. Ausdrucken oder verschicken musst du sie weiterhin selbst.

Passt ein offener Bankumsatz zum Rückstand, stoppt mietkartei die Zahlungserinnerung oder Mahnung auch über die API. [Prüfe den Eingang im Mietkonto](kontoauszuege-importieren.md#vor-einer-zahlungserinnerung-oder-mahnung). Nur dort kannst du begründen, warum du das Schreiben trotz offener Treffer erstellst.

Passwort, zweiter Faktor, Inhaberwechsel, Abo, das Einrichten des Bankabrufs und das Einspielen einer Sicherung bleiben in der App.

Geht die Antwort unterwegs verloren, etwa weil der Client nicht länger warten wollte, ist die Buchung trotzdem da. Damit ein neuer Versuch sie nicht doppelt anlegt, geben Zahlung, Aufgabe, Beleg, Ausgabe und hochgeladenes Dokument eine selbst gewählte `requestId` mit (eine UUID). Bei allem anderen schaut der Assistent nach einem Fehler besser erst nach, ob der Eintrag schon da ist. Kommt derselbe Aufruf mit derselben `requestId` noch einmal, schreibt mietkartei nichts Neues und antwortet mit dem, was der erste Aufruf angelegt hat.

Löschen kann der Assistent nur, was du auch in mietkartei löschen kannst, also etwa keinen Mieter mit Mietvertrag. Löschen, Beenden und Zurücknehmen sind als folgenreich gekennzeichnet, gute Clients fragen dann vorher nach. Jede Änderung steht unter deinem Namen im Protokoll unter **Einstellungen → Protokoll**.

Außerdem gilt:

- Wechselt deine Rolle im Konto auf **Lesezugriff**, widerruft mietkartei deine Schlüssel und trennt verbundene Apps mit weitergehenden Rechten. Reine Lesezugänge bleiben bestehen. Auch wenn du später wieder schreiben darfst, musst du Schreibzugriffe neu einrichten.
- Läuft dein Testzeitraum ohne Abo ab, ist das Konto schreibgeschützt, auch für den Assistenten.
- Änderst du dein Passwort, werden alle deine Schlüssel widerrufen und alle Apps getrennt. Einzelne Schlüssel und Apps widerrufst du unter **Einstellungen → KI-Assistenten**.

## Terminvergabe

„Lege für die Lindenstraße eine Terminvergabe zur Heizungswartung an. Plane für nächsten Freitag von 9 bis 12 Uhr alle 15 Minuten einen Termin für je eine Wohnung und gib mir den Buchungslink.“

Dafür braucht der Assistent Schreibrechte. Im Chat der App bestätigst du das Anlegen der Terminvergabe und anschließend das Hinzufügen der Zeitfenster nacheinander, weil die Zeitfenster die ID der angelegten Terminvergabe brauchen; unabhängige Schritte wie mehrere Aufgaben oder Zahlungen kannst du hingegen gemeinsam als Aktionsplan bestätigen. Unter **Termine & Fristen → Terminvergabe** findest du anschließend die Termine und den [Aushang mit QR-Code](terminvergabe.md). Titel, Objektadresse, Kontakt und Hinweis sind für Gäste sichtbar.

Mit Leserechten kann der Assistent nachsehen, welche Termine noch frei sind. Standardmäßig sieht er die Belegung ohne Namen. Er kann die Namen, Kontaktdaten und Hinweise der Gäste mit `includeBookings=true` und den öffentlichen Buchungslink mit `includeBookingUrl=true` getrennt abrufen. Nach dem letzten Zeitfenster oder bei gesperrtem Link erhält er keine Buchungsadresse mehr. Die persönlichen Links zum Verlegen oder Absagen bleiben bei den Gästen.

### Werkzeuge für MCP und REST

- **Übersicht abrufen** mit `list_appointments` oder `GET /api/v1/appointments`. Mit `propertyId` grenzt du die Liste auf ein Objekt ein.
- **Belegung prüfen** mit `get_appointment` oder `GET /api/v1/appointments/{id}`. Mit `date` fragst du die Zeitfenster für einen einzelnen Tag ab.
- **Terminvergabe anlegen** mit `create_appointment` oder `POST /api/v1/appointments`. Gib mindestens den Titel (`title`) an. Die Antwort enthält die `id` für die weiteren Aufrufe.
- **Zeitfenster hinzufügen** mit `add_appointment_slots` oder `POST /api/v1/appointments/{id}/slots`. Gib den Tag (`date`), Beginn und Ende (`from` und `to` in Berliner Ortszeit), die Dauer je Termin (`minutes`) und die Plätze je Termin (`capacity`) an. Bereits vorhandene Startzeiten überspringt mietkartei.

Die folgenden Pfade beginnen jeweils mit `/api/v1/appointments/{id}`. Änderungen gehen per `POST` an den angegebenen Pfad.

| Vorhaben | MCP-Werkzeug | Pfad nach der Id |
| --- | --- | --- |
| Öffentliche Angaben ändern | `update_appointment` | kein Zusatz |
| Mehrere Tage oder Pausen planen | `plan_appointment_slots` | `/slots/plan` |
| Freies Zeitfenster löschen | `delete_appointment_slot` | `/slots/delete` |
| Buchung stornieren | `cancel_appointment_booking` | `/bookings/cancel` |
| Link und QR-Code ersetzen | `rotate_appointment_link` | `/link/rotate` |
| Buchungslink sperren | `revoke_appointment_link` | `/link/revoke` |
| Text des Aushangs ersetzen | `update_appointment_notice` | `/notice` |
| Eigenen Text verwerfen | `reset_appointment_notice` | `/notice/reset` |
| Terminvergabe abschließen | `close_appointment` | `/close` |
| Terminvergabe löschen | `delete_appointment` | `/delete` |

Beim Ändern bleiben ausgelassene Angaben erhalten. Mit `clearProperty=true`, `clearContact=true` oder `clearNote=true` entfernst du den Objektbezug, die Kontaktangabe oder den Hinweis.

So planst du mit `POST /api/v1/appointments/{id}/slots/plan` zwei Vormittage mit jeweils vier Terminen. Bei MCP gibst du zusätzlich die `id` der Terminvergabe an.

```json
{
  "minutes": 15,
  "capacity": 1,
  "windows": [
    { "date": "2027-05-10", "from": "09:00", "to": "10:00" },
    { "date": "2027-05-11", "from": "09:00", "to": "10:00" }
  ]
}
```

Der Plan überspringt Überschneidungen mit bestehenden Terminen. Wenn `linkRotated` den Wert `true` hat, ist der bisherige Buchungslink abgelaufen. Rufe den neuen Link ab und ersetze den Aushang. Bei gesperrtem Link bleiben Buchungen bestehen. Gäste können noch absagen. Zum Buchen oder Verlegen brauchen sie wieder einen aktiven Link.

Den Text des Aushangs liest du mit `get_appointment` und `includeNoticeText=true`. Der neue `text` ersetzt alle Absätze. Trenne sie durch eine Leerzeile. Titel, QR-Code und Buchungsseite bleiben dabei unverändert. `GET /api/v1/appointments/{id}/notice/pdf` lädt den Aushang als PDF herunter. Bei aktivem Link enthält er die Buchungsadresse und den QR-Code.

**Informiere die Gäste selbst.** Die Änderungen lösen keine E-Mail aus. Eine Stornierung mit der `bookingId` aus `slots[].booked[].id` löscht sofort die Gästedaten dieser Buchung und gibt den Platz frei. Ein Zeitfenster kannst du mit seiner `slotId` aus `slots[].id` erst löschen, wenn es keine Buchungen mehr hat. Abschließen sperrt alle Links dauerhaft und erhält die Buchungen zur Dokumentation. Löschen entfernt die gesamte Terminvergabe samt Zeitfenstern, Buchungen und Gästedaten.

## Übergabeprotokolle

„Zeig mir die Räume aus dem Einzugsprotokoll und die Zähler, die am Auszugstag zur Wohnung gehören. Ich sage dir dann, was wir vor Ort festgestellt haben.“

Mit `get_handover` oder `GET /api/v1/leases/{id}/handovers/{kind}` prüfst du ein [Übergabeprotokoll](neuvermietung.md#fotos-unterschriften-diktierfunktion-und-zahlerstande-zur-ubergabe). Die `id` gehört zum Mietvertrag, `kind` ist `move_in` für den Einzug oder `move_out` für den Auszug. Ohne gespeichertes Protokoll ist `protocol` leer (`null`). Mit `date` fragst du die Zähler für einen bestimmten Tag ab. Prüfe Raum- und Schlüsselvorschläge (`suggestions`) und zeitnahe Zählerstände (`nearby`) vor Ort. Unter `conflicts` findest du Abweichungen zwischen gespeichertem Protokoll und Zählerständen am selben Tag.

Zum Speichern brauchst du Schreibrechte. Sende die Angaben mit `save_handover` oder per `POST` an denselben Pfad. Für ein neues Protokoll sind Tag und Räume erforderlich. Gib für jeden Raum den beobachteten Zustand an, also in Ordnung (`good`), abgenutzt (`worn`) oder beschädigt (`damaged`). So sieht ein Beispiel für den REST-Aufruf aus. Ersetze die Zähler-Id durch die passende `id` aus `meters`.

```json
{
  "date": "2026-03-31",
  "rooms": [
    { "name": "Flur", "condition": "good" },
    { "name": "Bad", "condition": "damaged", "note": "Sprung im Waschbecken" }
  ],
  "keys": [{ "label": "Haustür", "count": 2 }],
  "readings": [{ "meterId": "…", "value": 54.125 }]
}
```

Bei Änderungen bleiben ausgelassene Angaben erhalten. Jede mitgeschickte Liste ersetzt die bisherige vollständig. `clearAttendees=true` entfernt die Anwesenden, `clearNotes=true` die Bemerkungen. Neue Messwerte speichert mietkartei auch am Zähler. Bei einem anderen Datum musst du die Stände für diesen Tag neu angeben oder mit `readings: []` aus dem Protokoll entfernen. Bereits am Zähler gespeicherte Werte bleiben erhalten. Beim Ändern eines bereits unterschriebenen Protokolls werden gespeicherte digitale Unterschriften entfernt und müssen neu geleistet werden.

Die Antwort auf das Speichern enthält die `handoverId`. Übergib sie zusammen mit der `leaseId` an `upload_document_content` oder beim [Dokumentenupload](#dokumente-hochladen), um Fotos im Format JPEG, PNG oder WebP anzuhängen. `get_handover` liefert die Dokument-Ids der Fotos unter `photos` sowie Metadaten gespeicherter digitaler Unterschriften unter `signatures`. Die reservierten Dokumentarten `Unterschrift Vermieter` und `Unterschrift Mieter` lassen sich weder über die API hochladen noch umwidmen oder im Mieterportal freigeben und erscheinen nicht in allgemeinen Dokumentenlisten.

Das Protokoll mit eingebetteten, EXIF-korrekt gedrehten JPEG- und PNG-Fotos (bis 20 Fotos, je 4 MB und insgesamt 16 MB) sowie gespeicherten digitalen Unterschriften erhältst du über `GET /api/v1/leases/{id}/handovers/{kind}/pdf`. WebP-Fotos sowie größere oder überzählige Dateien erscheinen dort als Hinweis („separat archiviert“). Das Protokoll wird nicht verschickt. `delete_handover` oder `POST /api/v1/leases/{id}/handovers/{kind}/delete` löscht das gewählte Protokoll samt gespeicherten Unterschriften. Die Zählerstände bleiben am Zähler und die Fotos im Dokumentenarchiv beim Mietvertrag.

## Bescheinigungen abrufen

Mit `get_lease_certificate` oder `GET /api/v1/leases/{id}/certificates/{kind}` rufst du eine vorausgefüllte Vorschau der deutschen Vermieterbescheinigungen ab (`wohnungsgeber`, `mietschuldenfreiheit` oder `kuendigung`):

- Bei `wohnungsgeber` (nur für Wohnraummietverhältnisse, sonst `404`) wählst du mit `mode=einzug` (Standard, § 19 BMG) oder `mode=auszug` (freiwillige Auszugsbestätigung) den Vorgang sowie optional `moveDate`, `owner=false`, `ownerInfo` (Name und Anschrift des Eigentümers) und `occupants` (weitere Personen).
- Bei `mietschuldenfreiheit` prüft mietkartei das Mietkonto streng bis `asOf` (Standard: heute; Daten in der Zukunft werden mit `400` abgelehnt) und liefert `debtFree`, `blocked`, `ledger` sowie Warnhinweise. Bei Vertragsbeginn nach dem Stichtag, Rückständen oder einer aktiven beziehungsweise ungeklärten Ratenvereinbarung wird keine Schuldenfreiheit bescheinigt.
- Bei `kuendigung` muss am Vertrag ein `endDate` eingetragen sein; sonst antwortet die Schnittstelle mit `404`.

Die Antwort enthält neben `text`, `subject` und `warnings` den Pfad `pdfPath` (`GET /api/v1/leases/{id}/certificates/{kind}/pdf`). Den PDF-Download gibt es ausschließlich über REST.

## REST-API

Dieselben Daten gibt es auch als REST-API unter `https://app.mietkartei.de/api/v1`, mit demselben Schlüssel:

```sh
curl -H "Authorization: Bearer mk_…" https://app.mietkartei.de/api/v1/leases
```

`GET /api/v1` listet die für dein Profil verfügbaren Endpunkte mit ihren Parametern. Beträge sind ganze Cent, Datumsangaben haben die Form `JJJJ-MM-TT`. Je Schlüssel sind die Anfragen pro Minute begrenzt. Wird die Grenze überschritten, antwortet der Server mit `429` und sagt, wann es weitergeht.

Bei Dienstleistern, Gegenkonten und Bankregeln enthält die Antwort auf eine Änderung immer `ok` und die `id` des betroffenen Eintrags. So kannst du etwa mit `POST /api/v1/contra-accounts` ein Gegenkonto anlegen und `data.id` direkt als `contraAccountId` für eine Bankregel verwenden. Unter `outputSchema` findest du die garantierten Antwortfelder dieser Endpunkte, auch in der Werkzeugliste von MCP.

### Miete und Stellplatz getrennt angeben

Beim Lesen enthält `baseRent` wie bisher die Stellplatzmiete. Für 650 € Wohnungsmiete und 50 € Garagenmiete liefert mietkartei die folgenden Beträge in Cent.

| Feld beim Lesen | Betrag |
| --- | ---: |
| `baseRent` und `baseRentIncludingParking` | 70000 |
| `baseRentExcludingParking` | 65000 |
| `parkingRent` | 5000 |

Beim **Schreiben** übergibst du die Wohnungsmiete ohne Stellplatz als `baseRent` und die Stellplatzmiete als `parkingRent`. Wenn du Werte aus einer Antwort übernimmst, verwende daher `baseRentExcludingParking` für das Eingabefeld `baseRent`. So berechnest du den Stellplatz nicht doppelt.

Die Felder stehen in `get_lease` bei der Anfangsmiete und den Mietänderungen (`rentChanges`), bei `currentRent` in `get_lease`, `list_leases` und `get_tenant` sowie bei `rentToday` und offenen Vorschlägen (`pending`) in `get_rent_increase_options`. `comparative.capBase` und `comparative.caps` schließen den Stellplatz aus. `currentBaseRent` und `newBaseRent` (auch in `get_forecast`) enthalten weiterhin die Stellplatzmiete.

Mit `update_lease` änderst du die Beträge bei Vertragsbeginn. Für spätere Änderungen verwendest du `record_rent_change` oder `POST /api/v1/leases/{id}/rent-changes`. Gib die Kaltmiete der Wohnung ohne Stellplatz an. Lässt du `parkingRent`, `operatingCostPrepayment` oder `heatingCostPrepayment` weg, bleibt der am Stichtag (`validFrom`) geltende Betrag erhalten. Mit `0` setzt du ihn auf null. Bei einer Anpassung nach Abrechnung (`reason: "statement"`) dürfen sich nur die Vorauszahlungen ändern.

### Prognose der nächsten Nebenkostenabrechnung

`get_forecast` und `GET /api/v1/analysis/forecast` schätzen die Kosten für jeden Mietvertrag unter `settlements` bei gleichbleibenden Preisen. Eigene Eingaben in der [Heizkostenprognose](nebenkostenabrechnung.md#5-vorauszahlungen-anpassen) gelten nur in der geöffneten Vorschau. Wenn eine Schätzung fehlt, enthalten `yearlyCosts`, `balance` und `suggestedPrepayment` den Wert `null`. Prüfe den Hinweis in `warning` und lass diesen Vertrag beim Addieren der Schätzwerte aus. Der Saldo der letzten Abrechnung bleibt unter `lastBalance` abrufbar.

### Kappungsgrenze, Bankmappe PDF und SEPA-XML

- `get_property` (`GET /api/v1/properties/{id}`) und `get_rent_increase_options` (`GET /api/v1/leases/{id}/rent-increase`) liefern ergänzend `suggestedCappingPercent` (`15` oder `20`) und `cappingOrdinance` (Verordnung, Gültigkeit und Prüfhinweis) auf Basis des Gemeindeschlüssels.
- `GET /api/v1/analysis/bank-dossier/pdf` lädt die **Bankmappe (PDF)** als Finanzierungs-Exposé herunter (optional mit `propertyId`).
- Nur für den Kontoinhaber mit Export-Schlüssel (`export`): `POST /api/v1/bank/sepa/credit-transfers` erzeugt eine ISO-20022-Überweisungsdatei (`pain.001.001.09`), `POST /api/v1/bank/sepa/direct-debits` eine CORE-Basis-Lastschriftdatei (`pain.008.001.08`) als `application/xml`.

### Anteile, Belege und Bankregeln ändern

- `set_allocation_key_shares` ersetzt **alle Anteile** des Umlageschlüssels. Prüfe sie vorher mit `list_allocation_keys`. Nicht genannte Einheiten und Einheiten mit dem Anteil `0` verlieren ihren Anteil. Ist eine Einheit unbekannt, gehört sie zu einem anderen Objekt oder kommt sie doppelt vor, bleibt die gesamte Verteilung erhalten.
- `delete_cost_item` löscht den Beleg mit seiner Aufteilung und seinen Dateien. Dateien mit weiteren Zuordnungen bleiben erhalten, etwa die Rechnung zu einer Ausgabe oder das Original einer Hausgeldabrechnung. Zugeordnete Zahlungen bleiben als Ausgaben bestehen. Sobald eine freigegebene Betriebskostenabrechnung den Beleg enthält, lehnt die API sowohl `delete_cost_item` als auch das Verschieben in ein anderes Objekt über `update_cost_item` ab.
- Mit `create_bank_rule` und `update_bank_rule` legst du für ein Gegenkonto die Richtung fest. `direction` kann `incoming` (Eingänge), `outgoing` (Ausgänge) oder `both` (beide Richtungen) sein. Neue Regeln für Gegenkonten – und Regeln, die von einem Mietvertrag auf ein Gegenkonto umgestellt werden – gelten ohne Angabe für beide Richtungen. Regeln für Mietverträge gelten nur für Eingänge. Beim Umbenennen bleiben Richtung, Zuordnung und Bestätigung erhalten. Bestätigte Regeln buchen passende Umsätze beim Import automatisch.

### Ausgaben einer Aufgabe zuordnen

Mit `list_tasks` siehst du die selbst angelegten Aufgaben. `list_task_reminders` oder `GET /api/v1/task-reminders` zeigt die automatischen Hinweise der Aufgabenseite, etwa zu leer stehenden Wohnungen. Diese Hinweise verschwinden, wenn die Ursache behoben ist. Sie lassen sich nicht mit `complete_task` abhaken.

Beim Anlegen einer Aufgabe mit `create_task` kannst du über `serviceProviderId` einen Dienstleister aus `list_service_providers` auswählen. `get_task` oder `GET /api/v1/tasks/{id}` zeigt die Aufgabe mit den zugeordneten Ausgaben. Mit `includeCandidates=true` erhältst du zusätzlich Vorschläge aus den Instandhaltungsausgaben der letzten drei Jahre.

`update_task` lässt die Ausgaben zugeordnet. Zum Ändern der Zuordnung ersetzt du mit `set_task_expenses` oder `POST /api/v1/tasks/{id}/expenses` die **gesamte Liste**. Schicke im JSON-Körper jede Ausgabe mit, die zugeordnet bleiben soll, etwa `{"expenses":[{"id":"…"},{"id":"…"}]}`. Eine Ausgabe darf nur zu einer Aufgabe gehören. Hat sie noch keinen Dienstleister, übernimmt sie ihn aus der Aufgabe. Mit `{"expenses":[]}` löst du alle Zuordnungen. Die Ausgaben und ihre Dienstleister bleiben erhalten.

### Fristerinnerungen ändern

Über `list_deadline_reminders` oder `GET /api/v1/deadline-reminders` findest du auch ausgeblendete Fristen. Mit `hidden=true` siehst du nur diese. Übernimm `occurrence` unverändert in `save_deadline_reminder` oder `POST /api/v1/deadline-reminders`. Gib mit `hidden` an, ob die Erinnerung ausgeblendet wird. Du kannst einen späteren Erinnerungstag (`remindOn`) und eine Notiz (`note`) ergänzen. Ausgelassene Angaben werden gelöscht. Nur `occurrence` und `hidden=false` setzen die Erinnerung zurück. Die ursprüngliche Frist aus `list_deadlines` bleibt unverändert.

### Zahlungen eines Belegs prüfen

Mit `get_cost_item_payments` oder `GET /api/v1/cost-items/{id}/payments` siehst du die Zahlungen zum Beleg, ihre Summe und den offenen Betrag. `includeCandidates=true` ergänzt passende Ausgaben. Über `link_expenses_to_cost_item` oder `POST /api/v1/cost-items/{id}/payments` ordnest du weitere Zahlungen zu. Übergib die IDs durch Kommas getrennt in `expenseIds`.

Für eine noch nicht erfasste Zahlung außerhalb der importierten Bankkonten verwendest du `record_cost_item_payment` oder `POST /api/v1/cost-items/{id}/payments/record`. Mietkartei legt eine verknüpfte Ausgabe an. Übergib den Zahlungstag (`date`), den Betrag in Cent (`amount`) und eine neue UUID als `requestId`. Wiederhole nach einem Verbindungsabbruch denselben Aufruf mit derselben UUID. Prüfe bei `409` die vorhandenen Zahlungen. Setze `confirmDuplicate` nur für eine tatsächlich weitere Zahlung mit gleichem Betrag und Datum auf `true`.

Ist eine Zahlung falsch zugeordnet, löst du mit `unlink_expense_from_cost_item` oder `POST /api/v1/cost-items/{id}/payments/{expenseId}/unlink` genau diese Verbindung. Der Beleg, die Ausgabe und ihre Dokumente bleiben erhalten.

Den Abrechnungskreis wählst du beim Anlegen mit `billingCircleId` aus `list_billing_circles`. Bei Heizkosten kannst du den Brennstoff (`fuel`), den Verbrauch in kWh (`fuelKwh`), den CO₂-Ausstoß in kg (`co2Kg`) und die CO₂-Kosten in Cent (`co2Cost`) mitgeben. Fehlt der Ausstoß, schätzt mietkartei ihn bei Erdgas (`gas`), Heizöl (`oil`) und Flüssiggas (`lpg`) aus dem Verbrauch. Für Fernwärme (`district_heating`) und andere Brennstoffe (`other`) übernimmst du den Wert aus der Rechnung.

Setze `co2AlreadyDeducted` nur dann auf `true`, wenn der Messdienst den Vermieteranteil an den CO₂-Kosten bereits vom Belegbetrag und den Beträgen je Einheit abgezogen hat. Dafür brauchst du den Schlüssel **Beträge je Einheit** und die Angaben `fuel`, `co2Kg` und `co2Cost`.

### Beträge des Messdienstes übernehmen

Für den [Umlageschlüssel **Beträge je Einheit**](umlageschluessel.md) kannst du die Aufteilung zusammen mit dem Beleg speichern. Zum Anlegen verwendest du `create_cost_item` oder `POST /api/v1/cost-items`, zum Ändern `update_cost_item` oder `POST /api/v1/cost-items/{id}`. Den Schlüssel mit `kind: "direct"` findest du über `list_allocation_keys`. Ist er bei der Kostenart voreingestellt, kannst du `allocationKeyId` beim Anlegen weglassen.

Wechselt der Mieter zum 1. Mai und weist der Messdienst 310 € für den alten und 350 € für den neuen Vertrag aus, ergänzt du den Beleg um diese Felder. Ersetze die Platzhalter durch die IDs aus `list_leases`.

```json
{
  "amount": 66000,
  "unitAmounts": [
    { "unitId": "Wohnung", "leaseId": "Vertrag bis April", "amount": 31000 },
    { "unitId": "Wohnung", "leaseId": "Vertrag ab Mai", "amount": 35000 }
  ]
}
```

Für einen Gesamtbetrag je Einheit lässt du `leaseId` weg. Bei Mieterwechsel oder zeitweisem Leerstand kannst du stattdessen die einzelnen Vertragsbeträge angeben. Gib für dieselbe Einheit entweder nur Kosten oder nur Gutschriften ein. Gutschriften sind negativ. Nullbeträge entfallen. Die Summe darf unter dem Belegbetrag liegen, etwa wenn du einen Teil wegen Leerstands selbst trägst.

Beim Ändern ersetzt `unitAmounts` die gesamte Aufteilung. Mit `[]` leerst du sie. Lässt du das Feld weg, bleibt die Aufteilung erhalten, solange du weder das Objekt wechselst noch auf eine andere Schlüsselart umstellst. Passen die Beträge nach einem Wechsel des Zeitraums oder Abrechnungskreises nicht mehr, gib die neue Aufteilung im selben Aufruf mit. Über `list_cost_items` oder `GET /api/v1/cost-items` prüfst du die gespeicherten Beträge. Bei einem Gesamtbetrag je Einheit ist `leaseId` dort `null`.

### Zahlungen und Abrechnungen prüfen

„Wie wurde die Überweisung von 850 € auf Wohnung und Garage aufgeteilt?“ Im Mietkonto (`get_rent_ledger`) steht bei jeder Zahlung, ob sie von Hand erfasst wurde (`source=manual`), aus einem Bankumsatz stammt (`bank`) oder mit der Kaution verrechnet wurde (`deposit`). Bei einer Bankzahlung übergibst du die `bankTransactionId` als `transactionId` an `list_bank_transactions` oder `GET /api/v1/bank-transactions`. So findest du den Umsatz auch nach der Zuordnung.

Unter `assignments` siehst du jede Buchung mit Betrag und ID. Bei Ausgaben ist der Betrag positiv, wenn Geld abgeflossen ist. `enteredByHand=true` bedeutet, dass eine schon erfasste Ausgabe nachträglich mit dem Umsatz verbunden wurde. Bei offenen Umsätzen sind `handEntries` mögliche Treffer für solche Ausgaben und `costItemSuggestions` passende Belege. Prüfe die Vorschläge, bevor du eine neue Ausgabe buchst.

Bei einem Beleg zeigen `paid` und `open`, wie viel bereits zugeordnet ist und wie viel noch fehlt. Die einzelnen Zahlungen findest du über `list_expenses` mit der `costItemId`. Für einen Abrechnungsentwurf liefert `get_statement` die Prüfpunkte in `checks`. Unter `unbilledPayments` stehen wiederkehrende Betriebskostenzahlungen ohne Beleg, etwa Gasabschläge, zu denen noch die Jahresrechnung fehlt. Mit `leaseId` rufst du nur die Angaben zu einem Vertrag ab. Prüfe vor der Freigabe den vollständigen Entwurf ohne diesen Filter. Nur er enthält die `recipientVersion`.

Bei `list_expenses`, `list_cost_items` und `list_documents` kannst du die Ergebnisse in Seiten abrufen. Auf `GET /api/v1/expenses?limit=50` folgt zum Beispiel `GET /api/v1/expenses?limit=50&offset=50`. Erhöhe `offset` um die Seitengröße, bis eine Seite weniger Einträge enthält. Ohne beide Angaben erhältst du weiterhin die ganze Liste.

Im Protokoll (`list_audit_log` oder `GET /api/v1/audit-log`) erhältst du zuerst die neuesten 30 Einträge, mit `limit` bis zu 100. Für die nächste Seite übergibst du die `id` des letzten Eintrags als `beforeId`. Lass dabei die Filter `entity` und `entityId` unverändert. Einträge zu Bankverbindungen, Kontoauszugsimporten, API-Schlüsseln, Einladungen und Eigentümerprofilen sieht im Protokoll (in der App und über die Schnittstelle) nur der Kontoinhaber. Mitverwalter und Leser sehen die auf Abrechnungen mit Nachzahlung oder Mahnungen gedruckte Empfänger-IBAN, aber keine Kontenliste, Bankverbindungen oder Import-Historien (bei Guthaben oder ausgeglichenen Abrechnungen wird die Empfänger-IBAN für Nicht-Inhaber ausgeblendet).

### Betriebskostenabrechnung als PDF herunterladen

Mit einem API-Schlüssel mit Leserechten kannst du das freigegebene Schreiben für jeden Mietvertrag einzeln herunterladen, etwa für dein Dokumentenarchiv.

1. Wähle mit `GET /api/v1/statements` die gewünschte Abrechnung aus. Die Liste ist nach Objekt gruppiert. Verwende die `id` der freigegebenen Fassung (`status` ist `approved`).
2. Rufe `GET /api/v1/statements/{id}` auf. In `data.leaseResults` findest du die `leaseId` jedes abgerechneten Mietvertrags.
3. Lade das Schreiben mit `GET /api/v1/statements/{id}/leases/{leaseId}/pdf` herunter. Die Antwort enthält das PDF. Der Dateiname steht im Header `Content-Disposition`.

Das Schreiben entspricht dem PDF in der App, einschließlich einer gewählten englischen Übersetzung. Bei einem Entwurf oder einem Vertrag, der nicht zu dieser Abrechnung gehört, antwortet der Server mit `404`. Den PDF-Abruf gibt es nur über REST.

### Kontoauszüge prüfen und importieren

Für Änderungen an manuellen Bankverbindungen und den Import brauchst du als Inhaber das Profil **Lesen und Konto verwalten**. Mit Leserechten kannst du die Vorschau und den Importverlauf prüfen. Als Kontoinhaber kannst du über `list_bank_accounts` die Bankverbindung auswählen oder mit `create_bank_account` eine manuelle Bankverbindung anlegen. Mit `update_bank_account` änderst du den Kontoinhaber oder die DATEV-Kontonummer. Bei eingerichtetem oder begonnenem Bankabruf sind Änderungen und Löschung nur in der App möglich. `delete_bank_account` löscht nach Bestätigung auch die Importliste und alle offenen und ignorierten Umsätze. Solange die Bankverbindung einem Objekt oder Mietvertrag zugeordnet ist oder Umsätze gebucht sind, bleibt sie erhalten.

Mit `get_property_rent_account` und `get_lease_rent_account` prüfst du als Kontoinhaber, welches Mietkonto du ausgewählt hast und welches für neue Briefe und GiroCodes gilt. Die Auswahl im Mietvertrag geht der des Objekts vor. Ohne Auswahl übernimmt mietkartei die einzige Bankverbindung, wenn genau eine vorhanden ist. Bei mehreren Konten musst du eine auswählen. Prüfe auch den Kontoinhaber für die Überweisung.

Mit **Lesen und Konto verwalten** kannst du über `set_property_rent_account` oder `set_lease_rent_account` das Mietkonto ändern. Prüfe vor der Bestätigung Objekt oder Vertrag und die IBAN. Gib dafür die jeweilige `id`, die `bankAccountId` und `confirm=true` an. Mit `clear=true` anstelle der `bankAccountId` hebst du die Auswahl auf. Dann gilt wieder die oben beschriebene Reihenfolge. Bereits erstellte Briefe bleiben unverändert.

Für den [Import eines Kontoauszugs](kontoauszuege-importieren.md) brauchst du eine CSV-Datei oder einen camt.053-Auszug als XML oder ZIP mit höchstens 2 MB und 10.000 Zeilen.

1. Lass dir mit `preview_bank_import` die Vorschau zeigen. Über MCP übergibst du die Bankverbindung als `id`, den Dateinamen als `fileName` und die Datei als `contentBase64`. Über REST sendest du die Datei im Feld `file` als `multipart/form-data` an `POST /api/v1/bank-accounts/{id}/imports/preview`.
2. Bei unbekannten CSV-Spalten zeigt `mappingError`, welche Angaben fehlen. Gib für `bookingDate` und `amount` die passenden Spaltenüberschriften aus `columns` an und wiederhole die Vorschau. Prüfe insbesondere, welche Umsätze bekannte Regeln automatisch buchen. Bei automatisch zugeordneten Mietzahlungen zeigt `rentPeriod` den Mietmonat. Der Wert `null` bedeutet, dass kein Monat festgelegt ist. Unter `parts` siehst du für jede Buchung den Betrag in Cent (`amount`) und das Gegenkonto (`contraAccountId`). Solange `more` wahr ist, erhöhe `offset` um `limit` (standardmäßig 50).
3. Erst nach deiner Zustimmung sendet der Assistent dieselbe Datei mit denselben Spaltenangaben, der `previewVersion` und `confirm=true` an `import_bank_transactions` oder `POST /api/v1/bank-accounts/{id}/imports`. Ändern sich zwischenzeitlich die vorgesehenen Buchungen oder die erkannten Duplikate, musst du die Vorschau erneut prüfen. Enthält die Datei nur Duplikate oder ungültige Zeilen, bleibt der Importverlauf unverändert und du erhältst `importId: null`. Die bisherigen Importe findest du mit `list_bank_imports`.

Hast du eine Ausgabe schon von Hand erfasst, verbindet `match_bank_transaction` den offenen Umsatz über `expenseId` mit der Ausgabe und übernimmt den Buchungstag. Bei einem Jahreswechsel musst du die steuerlichen Angaben erneut prüfen. Mit `undo_bank_transaction` löst du die Verbindung wieder. Die Ausgabe bleibt erhalten.

Eine gemeinsame Überweisung für Wohnung und Stellplatz verteilst du mit `assign_bank_transaction` auf zwei Mietverträge. Für 800 € und 100 € gibst du `leaseId` mit `amount=80000` und `splitLeaseId` mit `splitAmount=10000` an. Auch bei einer Erstattung gibst du beide Beträge positiv in Cent an. Für eingehende Miete kannst du mit `rentPeriod` den Mietmonat (etwa `2026-10`) festlegen oder mit `fifo` zuerst die ältesten offenen Beträge ausgleichen. Kautionen gehören immer zu einem einzigen Mietvertrag.

### Dokumente hochladen

Rechnungen, Bescheide und Belege kann ein Programm direkt in mietkartei ablegen, etwa ein Skript, das sie aus [Paperless-ngx](https://docs.paperless-ngx.com/) übernimmt. Dafür braucht der Schlüssel Schreibrechte. Die Datei geht als `multipart/form-data` im Feld `file` an `POST /api/v1/documents`, höchstens 10 MB:

```sh
curl -H "Authorization: Bearer mk_…" \
  -F "file=@Rechnung.pdf" \
  -F "name=Rechnung Heizungswartung" \
  -F "requestId=7d4f7c55-2a51-4d7c-9a0e-3c1f5b2b8e10" \
  https://app.mietkartei.de/api/v1/documents
```

Alle weiteren Felder sind freiwillig:

- `name`: der Name in mietkartei, sonst der Dateiname. Die Dateiendung bleibt erhalten.
- `propertyId`, `unitId`, `leaseId`, `tenantId`, `costItemId`, `expenseId`: wozu das Dokument gehört, also Objekt, Einheit, Mietvertrag, Mieter, Beleg der Betriebskosten oder Ausgabe. Die Ids liefern die übrigen Endpunkte, etwa `GET /api/v1/expenses`.
- Für Fotos zum [Übergabeprotokoll](#ubergabeprotokolle) gibst du `handoverId` und `leaseId` an. Das Objekt ergibt sich aus dem Mietvertrag. Außer der passenden `propertyId` sind keine weiteren Zuordnungen möglich.
- `requestId`: eine selbst gewählte UUID. Kommt dieselbe noch einmal, legt mietkartei die Datei nicht doppelt ab und antwortet mit dem Dokument vom ersten Mal. Für Paperless-ngx eignet sich eine UUID, die aus der Dokumentnummer abgeleitet ist (siehe Beispiel unten), dann bleibt auch ein zweiter Lauf des Skripts folgenlos. Eine `requestId` gilt für die ganze Installation: Zwei Konten können nicht dieselbe verwenden.

Für mehrere Betriebskostenbelege desselben Objekts verwendest du statt `costItemId` das Feld `costItemIds`. Beim Upload per REST übermittelst du dafür je Beleg ein Textfeld mit demselben Namen, etwa `-F 'costItemIds=…' -F 'costItemIds=…'`. Bei `POST /api/v1/documents/{id}/links` und in den MCP-Werkzeugen `upload_document_content` und `assign_document` übergibst du eine Liste mit bis zu 100 verschiedenen IDs, etwa `{"costItemIds": ["id-heizung", "id-warmwasser"]}`.

`list_documents` und `GET /api/v1/documents` liefern alle Zuordnungen in `costItemIds` und die erste weiterhin in `costItemId`. Der Filter `costItemId` findet auch weitere Zuordnungen. Sende beim Ändern alle gewünschten IDs in `costItemIds` mit. Eine leere Liste löst alle Belegzuordnungen.

Ohne Zuordnung landet das Dokument im **Posteingang**: Unter **Dokumente** zeigt mietkartei an, wie viele Dokumente noch nicht zugeordnet sind. Ein Klick auf den Namen öffnet das Dokument, dort wählst du Objekt, Vertrag, Beleg oder Ausgabe. Über die API geht das mit `POST /api/v1/documents/{id}/links` und einem JSON-Körper wie `{"expenseId": "…", "propertyId": "…"}`. Dieser Aufruf ersetzt alle Zuordnungen, nicht genannte werden entfernt.

`GET /api/v1/documents` listet die Dokumente, mit `?unassigned=true` nur die aus dem Posteingang. `GET /api/v1/documents/{id}/file` lädt eine Datei herunter.

Mit `delete_document` oder `POST /api/v1/documents/{id}/delete` löschst du das Dokument einschließlich aller Freigaben (auch im Mieterportal) und aller Zuordnungen — auch wenn es an mehreren Betriebskostenbelegen oder einer Hausgeldabrechnung hängt. Die zugehörigen Verträge, Belege oder Ausgaben bleiben erhalten. Übergibst du `onlyCostItemId`, löscht mietkartei das Dokument nur dann, wenn es ausschließlich diesem einen Betriebskostenbeleg zugeordnet ist (andernfalls `409`). Möchtest du das Dokument für andere Belege behalten oder nur Zuordnungen ändern, verwende `assign_document`.

Die Antwort auf einen erfolgreichen Upload hat den Status `200` und enthält das angelegte Dokument. Eine zu große Datei beantwortet mietkartei mit `413`, eine unbekannte Zuordnung mit `404` und einen vollen Speicher (auf app.mietkartei.de 1 GB oder 2.000 Dokumente je Konto, selbst gehostet ohne Grenze) mit `403`.

Auf deiner eigenen Instanz kannst du PDFs auch [direkt unter Einstellungen → Paperless-ngx holen](../selbst-hosten.md#paperless-ngx). Verwende für dieselben Dokumente nur einen Importweg, damit du keine doppelten Dateien anlegst.

Ein Beispiel für Paperless-ngx: Das Skript holt alle Dokumente mit den Tags „Mietkartei“ und „Posteingang“, lädt sie hoch und entfernt danach nur das Tag „Posteingang“. Das tut es nur, wenn Paperless wirklich ein PDF geliefert und mietkartei den Upload mit `200` oder `201` bestätigt hat; sonst bleibt das Tag und der nächste Lauf versucht es noch einmal. Kann es die Liste aus Paperless nicht laden, bricht es ab. Es braucht `curl`, `jq` und `uuidgen` aus util-linux (unter Linux meist vorhanden, unter macOS nicht). Bricht die Verbindung zu Paperless oder mietkartei ab, beendet sich das Skript; ein späterer Lauf macht dort weiter, ohne etwas doppelt anzulegen. Die Tag-Ids stehen in Paperless-ngx in der Adresse des jeweiligen Tags. `IMPORT_ID` erzeugst du einmal mit `uuidgen` und behältst sie: Aus ihr und der Paperless-Nummer entsteht die `requestId`, so legt auch ein zweiter Lauf nichts doppelt an. Beliefert ein Paperless mehrere mietkartei-Konten, bekommt jedes Konto seine eigene `IMPORT_ID`.

```sh
#!/bin/sh
set -eu
PAPERLESS=https://paperless.example.org
PAPERLESS_TOKEN=…     # Paperless-ngx: Profil → API-Token
MIETKARTEI=https://app.mietkartei.de
MIETKARTEI_KEY=mk_…   # mietkartei: Einstellungen → KI-Assistenten, mit Schreibrechten
TAG_MIETKARTEI=11     # Id des Tags „Mietkartei“
TAG_POSTEINGANG=12    # Id des Tags „Posteingang“, wird nach dem Upload entfernt
IMPORT_ID=…           # einmal mit uuidgen erzeugen und behalten

FILE=$(mktemp)
LIST=$(mktemp)
trap 'rm -f "$FILE" "$LIST"' EXIT

# Erst alle passenden Dokumente sammeln, Seite für Seite. Scheitert eine Seite, bricht das Skript ab.
url="$PAPERLESS/api/documents/?tags__id__all=$TAG_MIETKARTEI,$TAG_POSTEINGANG&page_size=100"
while [ -n "$url" ]; do
  page=$(curl -sf -H "Authorization: Token $PAPERLESS_TOKEN" "$url")
  printf '%s\n' "$page" | jq -r '.results[] | [.id, .title] | @tsv' >> "$LIST"
  url=$(printf '%s\n' "$page" | jq -r '.next // empty')
done

while IFS="$(printf '\t')" read -r id title; do
  code=$(curl -s -o "$FILE" -w '%{http_code}' -H "Authorization: Token $PAPERLESS_TOKEN" \
    "$PAPERLESS/api/documents/$id/download/")
  if [ "$code" != 200 ] || [ "$(head -c 5 "$FILE")" != "%PDF-" ]; then
    echo "Paperless-Dokument $id: kein PDF erhalten (Status $code), übersprungen." >&2
    continue
  fi
  request_id=$(uuidgen --sha1 --namespace "$IMPORT_ID" --name "$id")
  [ -n "$request_id" ]
  status=$(curl -s -o /dev/null -w '%{http_code}' \
    -H "Authorization: Bearer $MIETKARTEI_KEY" \
    -F "file=@$FILE;filename=beleg.pdf;type=application/pdf" \
    --form-string "name=$title" \
    --form-string "requestId=$request_id" \
    "$MIETKARTEI/api/v1/documents")
  if [ "$status" != 200 ] && [ "$status" != 201 ]; then
    echo "Paperless-Dokument $id: mietkartei antwortet mit $status, das Tag bleibt." >&2
    continue
  fi
  curl -sf -H "Authorization: Token $PAPERLESS_TOKEN" -H "Content-Type: application/json" \
    -d "{\"documents\": [$id], \"method\": \"remove_tag\", \"parameters\": {\"tag\": $TAG_POSTEINGANG}}" \
    "$PAPERLESS/api/documents/bulk_edit/" > /dev/null
done < "$LIST"
```

Bei einer selbst gehosteten Installation setzt du `MIETKARTEI` auf deine Adresse.

### Steuerunterlagen und Belege herunterladen

Mit `get_datev_export` prüfst du Buchungen und übersprungene Umsätze eines Zeitraums. Die Vorschau zeigt je Liste bis zu `limit` Einträge (standardmäßig 50). Solange `more` wahr ist, erhöhst du `offset` um `limit`. Die Gesamtzahlen stehen in `bookingCount` und `skippedCount`. Für die EXTF-Datei verwendest du beispielsweise `GET /api/v1/datev/file?from=2025-01-01&to=2025-12-31`. Mit dem Profil **Lesen und Konto verwalten** kannst du Berater- und Mandantennummer über `set_datev_numbers` hinterlegen.

Die Steuerübersicht eines Objekts bekommst du unter `GET /api/v1/properties/{id}/tax/pdf?year=2025` oder als CSV unter `GET /api/v1/properties/{id}/tax/csv?year=2025`. Als Inhaber siehst du mit `get_tax_overview` auch die Eigentumsanteile. Das PDF für einen einzelnen Anteil (`coOwnerId`) kann die Steuernummer und DATEV-Nummern enthalten. Dafür brauchst du als Inhaber das Profil **Lesen und Konto verwalten** (`manage`).

Das Belegpaket einer Betriebskostenabrechnung erhältst du über `GET /api/v1/statements/{id}/receipts`. Für das gesamte Steuerberaterpaket prüfst du als Inhaber zuerst mit `get_tax_package_review` die offenen Punkte. Für `GET /api/v1/tax-package/file?year=2025` brauchst du einen eigenen Exportschlüssel. Mit `includeOriginals=false` lässt du die Originalbelege weg.

## Dokumentinhalte durchsuchen

Mit `search_document_contents` oder `GET /api/v1/documents/search?query=…` durchsuchst du den indizierten Text deiner hochgeladenen Dokumente (etwa Mietverträge, Teilungserklärungen, ETV-Protokolle, Versicherungen und Rechnungen) direkt nach Begriffen oder Phrasen. Umlaute und Schreibweisen wie `ae`/`ä` oder `ss`/`ß` werden dabei berücksichtigt. Über optionale Filter (`propertyId`, `unitId`, `leaseId`, `tenantId`, `category`, `limit`) grenzt du die Treffer ein.

Jeder Treffer liefert `documentId`, Dokumentname (`name`), Seitenzahl (`page`, ab 1 gezählt), Relevanzwert (`score`) und einen kurzen Textauszug (`excerpt`), sodass der Assistent seine Antwort mit Dokumentname und Seite belegen kann. Einzelne Seiten eines Dokuments liest du danach gezielt mit `get_document_text` oder `GET /api/v1/documents/{id}/text` (paginiert über `fromPage` und `maxPages`).

Das Werkzeug steht über MCP, die REST-API und im eingebauten Hilfe-Assistenten (ab der Rolle **Leser**) zur Verfügung.

## MCP-Prompts und MCP-Ressourcen

Über MCP bietet mietkartei zusätzlich vorgefertigte Arbeitsabläufe (**Prompts**) und direkte Kontext-Schnappschüsse (**Ressourcen**) an:

| Prompt | Optionale Angaben | Zweck |
| --- | --- | --- |
| `monatsabschluss` | `month` (`JJJJ-MM`) | Mieteingänge, Rückstände, offene Bankumsätze und anstehende Fristen prüfen |
| `nebenkosten_pruefen` | `propertyId`, `year` | Abrechnungsentwurf vor Freigabe prüfen (Prüfhinweise, Vorjahr, Betriebskostenspiegel, fehlende Zahlungen, Adressen) |
| `mieterwechsel_abwickeln` | `leaseId` | Checkliste für Aus- und Einzug (Übergabeprotokoll, Zählerstände, Kaution, Nachsendeadresse, Schlussabrechnung) |
| `steuerjahr_pruefen` | `year` | Anlage V und Steuerberaterpaket prüfen (offene Bankumsätze, fehlende Belege, AfA/Zinsen, 10-Tage-Regel, § 82b EStDV) |
| `rueckstand_pruefen` | `leaseId` | Rückstand und Mahnstand prüfen (zuerst offene Bankumsätze, dann Ratenpläne, Verzugszinsen und Rechtsgrundlagen) |

Als Ressourcen stehen bereit:

- `mietkartei://portfolio/summary`: kompakte Bestandsübersicht mit Objekten, Einheiten, aktiven Verträgen und offenen Mietrückständen des Kontos.
- `mietkartei://deadlines/upcoming`: überfällige und in den nächsten 90 Tagen fällige Fristen mit Rechtsgrundlagen.
- `mietkartei://laws/{code}/{section}`: amtlicher Wortlaut einzelner Paragraphen (z. B. `mietkartei://laws/bgb/556` oder `mietkartei://laws/heizkv/9a`).
- `mietkartei://documents/{id}/text`: extrahierte Textseiten eines Dokuments aus deinem Konto.

Alle Prompts und Ressourcen prüfen die Berechtigungen des Schlüssels und liefern ausschließlich Daten des eigenen Kontos.
