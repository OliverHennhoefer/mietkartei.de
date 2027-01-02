---
title: Mietkonto, Rückstände und Mahnungen
description: "Mietzahlungen in mietkartei buchen, einen Anfangssaldo übernehmen, offene Bankumsätze prüfen und eine Zahlungserinnerung oder Mahnung mit Frist erstellen."
---

# Mietkonto, Rückstände und Mahnungen

Unter **Mietkonto** siehst du die Salden der Mietverträge. Öffne das Mietkonto eines Vertrags, um die einzelnen Forderungen und Zahlungen nachzuvollziehen. Du erreichst es auch direkt im **Mietvertrag → Mietkonto**.

## Was ist noch offen?

Im **Soll** steht, was der Mieter zahlen soll, etwa die monatliche Miete. Im **Haben** stehen Zahlungen und Gutschriften. Prüfe bei einem offenen Saldo die Fälligkeit. Eine bereits gebuchte Forderung kann noch in der Zukunft liegen.

Bei 850 € fälliger Miete und 800 € Zahlung beträgt der Rückstand 50 €. Unter **Zahlungserinnerung und Mahnung** siehst du die offenen Posten mit Fälligkeit und Restbetrag. Eine Nachzahlung aus einer [Nebenkostenabrechnung](nebenkostenabrechnung.md) bekommt ihre Fälligkeit erst, wenn du die Zustellung erfasst hast.

## Zahlungen erfassen

- **Per Kontoauszug** ordnest du den Eingang unter **Bank** dem Mietvertrag zu. Prüfe den vorgeschlagenen Mietmonat, gerade wenn die Januarmiete schon im Dezember kommt. [So funktioniert die Zuordnung](kontoauszuege-importieren.md#4-zuordnen).
- **Von Hand** wählst du im Mietkonto **Zahlung buchen**. Trage das tatsächliche Zahlungsdatum und den eingegangenen Betrag ein. Der vorgeschlagene Betrag kann mehrere offene Monate enthalten. Mit **Wie letzte Zahlung** übernimmst du Betrag und Vermerk der letzten Zahlung.
- **Bei einer Rückzahlung** an den Mieter, etwa einem ausgezahlten Guthaben, wähle beim manuellen Buchen **Rückzahlung (Soll)**. Gib den Betrag ohne Minuszeichen ein.

Hast du den falschen Vertrag gewählt? Bei einem importierten Umsatz löst du die Zuordnung unter **Bank** und ordnest ihn neu zu. Eine von Hand erfasste Zahlung bearbeitest du im Mietkonto.

### Mehrere Mieten mit demselben Zahlungsdatum buchen

Hast du die Eingänge auf deinem Konto geprüft, öffne **Mietkonto → Offene Mietzahlungen**. Dort stehen die Verträge, bei denen du auch **Miete ist da** anklicken kannst. Bei einer laufenden Ratenvereinbarung erfasst du den tatsächlichen Betrag einzeln. Einen passenden offenen Bankumsatz [ordnest du unter Bank zu](kontoauszuege-importieren.md#mehrere-vorschlage-bestatigen).

1. Sind fast alle Mieten eingegangen, klicke auf **Alle auswählen** und entferne die Häkchen bei den Ausnahmen. Zum An- und Abwählen kannst du auch auf den Betrag oder eine freie Stelle in der Zeile tippen.
2. Vergleiche die Beträge mit den Eingängen. Pro Vertrag buchst du höchstens eine Monatsmiete. Sind von 800 € nur noch 120 € offen, schlägt mietkartei 120 € vor. Weicht der Eingang davon ab, buche ihn einzeln im Vertrag.
3. Wähle das gemeinsame **Zahlungsdatum**. Prüfe Anzahl und Summe auf der Schaltfläche und bestätige die Buchung.

![Vier von fünf Mietzahlungen mit gemeinsamem Zahlungsdatum und Gesamtbetrag](../assets/screenshots/mietzahlungen-auswahl.png)

Über den Namen öffnest du das Mietkonto des Vertrags. Gehst du im Browser zurück, bleiben das Zahlungsdatum und die Häkchen bei unveränderten Einträgen erhalten.

In der [Ansicht auf dem Smartphone](../assets/screenshots/mietzahlungen-auswahl-mobil.png) steht der Zahlungsbetrag rechts neben dem Namen. Ist der offene Saldo höher, siehst du ihn zusätzlich unter dem Mietvertrag.

Jeder Vertrag erhält eine eigene Zahlung. Hat sich ein ausgewählter Saldo inzwischen geändert, wird keine der ausgewählten Zahlungen gebucht. Prüfe dann die aktualisierte Liste und wähle erneut aus.

## SEPA-XML für Auszahlungen und Mieteinzug

Als Kontoinhaber erzeugst du unter **Bank → SEPA** (auch direkt über **SEPA-Lastschrift** im Mietkonto oder **Guthaben als SEPA-XML** an einer freigegebenen Nebenkostenabrechnung) standardkonforme ISO-20022-Dateien für dein Online-Banking:

- **Überweisungen (`pain.001.001.09`):** Sammelt offene Betriebskosten-Guthaben und Kautionsauszahlungen. Bekannte Mieter-IBANs werden aus dem Bankabgleich vorgeschlagen und lassen sich vor dem Export prüfen oder ergänzen.
- **Basis-Lastschriften / CORE (`pain.008.001.08`):** Erstellt den monatlichen Mieteinzug für ausgewählte laufende Mietverträge. Gib deine SEPA-Gläubiger-ID, das Einzugsdatum, die Sequenzart (`RCUR`, `FRST` oder `OOFF`) sowie je Vertrag Mandatsreferenz, Mandatsdatum und Mieter-IBAN an.

Umlaute und Sonderzeichen werden automatisch SEPA-konform umgeschrieben (`ä` → `ae` usw.). mietkartei sendet keine Aufträge an deine Bank; lade die XML-Datei selbst im Online-Banking hoch und prüfe die Buchungen vor der Freigabe.

## Mit einem bestehenden Saldo anfangen

Beim [Anlegen des Mietvertrags](mietvertrag.md) bestimmst du mit **Mietkonto führen ab**, ab welchem Tag mietkartei die Miete ins Soll stellt. Übernimm den bis dahin offenen Betrag einmal als **Anfangssaldo**. Wähle **Rückstand (Soll)** oder **Guthaben (Haben)**.

Hast du den Saldo beim Anlegen ausgelassen, wähle **Korrektur oder Anfangssaldo** im Mietkonto. Startest du am 1. Januar mit 120 € Rückstand aus dem Vorjahr, buche an diesem Tag 120 € als **Forderung (Soll)** mit dem Vermerk „Anfangssaldo“. Ein Guthaben übernimmst du als **Gutschrift (Haben)**. Prüfe vorher, ob der Betrag schon in den Buchungen steht.

## Eine Ratenvereinbarung festhalten

Wenn du dich mit dem Mieter auf neue Zahlungstermine geeinigt hast, kannst du als Kontoinhaber die Vereinbarung unter **Mietvertrag → Mietkonto → Ratenvereinbarung erfassen** eintragen. Du veränderst damit die Fälligkeiten ab heute. Der Saldo bleibt gleich. Es wird keine Zahlung gebucht, keine Forderung erlassen und kein Schreiben versendet.

1. Prüfe zuerst die Zahlungseingänge und die angezeigte Monatsmiete. Angeboten wird die älteste überfällige Monatsmiete ohne bisherige Vereinbarung mit mindestens zwei Cent Rest. Andere Monate, Korrekturen und Nachzahlungen bleiben eigenständige Posten.
2. Trage für den gesamten offenen Teil dieser Miete zwei bis sechs Raten ein. Die erste darf heute fällig sein. Jedes weitere Datum muss später liegen. Die Summe muss centgenau stimmen.
3. Bestätige die Absprache und wähle **Vereinbarung speichern**. Bei einer zwischenzeitlichen Buchung musst du den Stand neu prüfen.

**Beispiel mit fiktiven Beträgen.** Von 800 € Januarmiete sind 300 € bezahlt. Am 10. Januar vereinbart ihr 200 € zum 20. Januar und 300 € zum 20. Februar. Der offene Saldo bleibt bei 500 €. Am 19. Januar ist davon noch nichts fällig. Gehen am 20. Januar 150 € ein, bleiben von der ersten Rate 50 € fällig. Die Februarmiete ist zum üblichen Termin zusätzlich fällig.

Buche im Vertrag die tatsächlichen Zahlungseingänge. Eine Zahlung mit ausdrücklich zugeordnetem Mietmonat bleibt für diesen Monat reserviert, auch wenn sie vorzeitig eingeht. Andere Zahlungen und fällige Gutschriften decken zuerst die ältesten fälligen Posten. Bei gleichem Termin geht die laufende Miete der Rate vor. Für Raten berechnet mietkartei keine Verzugszinsen. Prüfe rechtliche Folgen im Einzelfall.

**Ratenvereinbarung prüfen** weist auf einen vorläufigen Rückstand hin. Das kann etwa nach einer Änderung der ursprünglichen Miete, einer gelöschten Zahlung oder einer Rückbuchung passieren. Strittige Beträge können in der Summe fehlen. Prüfe die Buchungen und die vereinbarten Termine. Bis zur Klärung lassen sich keine neuen Mahnungen erstellen und die Kaution lässt sich nicht abrechnen. Auch nach einer Klärung verrechnet die Kautionsabrechnung Rückstände bei einer Ratenvereinbarung nur zum heutigen Datum.

Auch bei **0,00 €** kann die Prüfung noch ausstehen. In der Mieterliste, auf der Seite des Mieters, auf der Straßenkarte, in der Vertragsübersicht, beim Mieterwechsel und in der Auswertung ist der Rückstand dann als vorläufig gekennzeichnet. In Summen bleiben die Beträge der anderen Mietverträge enthalten. **Ratenvereinbarung prüfen** führt dich direkt ins betroffene Mietkonto oder bei mehreren Verträgen zur Liste **nur Rückstände**.

Unter **Aufgaben** hat jeder betroffene Mietvertrag einen eigenen Prüfhinweis. Die Anzahl und die Summe der übrigen Rückstände enthalten diese Verträge nicht.

Pro Vertrag kann eine Vereinbarung laufen, pro Mietmonat kannst du eine Vereinbarung erfassen. Die letzte Fälligkeit beendet sie nicht automatisch. Wähle **Vereinbarung beenden** erst, wenn alle Raten erfüllt sind oder ihr euch auf die Beendigung und die Fälligkeit des Rests ab heute geeinigt habt. Die ursprünglichen Termine, das Ende und bisherige Schreiben bleiben nachvollziehbar. Danach kannst du für einen anderen Monat eine neue Vereinbarung erfassen.

### Raten über die Schnittstelle erfassen

Mit `get_instalment_agreements` oder `GET /api/v1/leases/{id}/instalments` siehst du die Vereinbarungen und die für Raten infrage kommende Monatsmiete (`candidate`). Prüfe unter `pendingPayments` auch mögliche Zahlungseingänge. Das sind Hinweise, die du erst zuordnen musst, wenn sie zu dieser Miete gehören. Beträge sind ganze Eurocent.

Nur als Kontoinhaber mit Schreibrechten kannst du eine bereits mit dem Mieter getroffene Vereinbarung mit `record_instalment_agreement` oder per `POST` an denselben Pfad festhalten. Übernimm die `chargeId` des Vorschlags und die aktuelle `revision`. Gib unter `terms` zwei bis sechs Raten mit `dueDate` und `amount` an. Bestätige die Absprache mit `confirmed=true`. Wenn sich das Mietkonto inzwischen geändert hat, prüfe den neuen Stand, bevor du es erneut versuchst.

Mit `end_instalment_agreement` oder `POST /api/v1/leases/{id}/instalments/end` beendest du die Vereinbarung. Gib ihre `id` als `agreementId` an, dazu die aktuelle `revision` und `confirmed=true`. **Ein offener Rest wird heute fällig.** Beide Aufrufe ändern die Fälligkeiten, buchen keine Zahlung und versenden kein Schreiben.

## Vor einer Mahnung

1. Prüfe die offenen Posten. Wenn **Zahlung prüfen** erscheint, öffne den vorgeschlagenen Umsatz. [Prüfe auch den Stand der Kontoauszüge](kontoauszuege-importieren.md#vor-einer-zahlungserinnerung-oder-mahnung).
2. Gehört der Eingang zum Vertrag, ordne ihn zu. Deckt er alles ab, entfällt das Schreiben. Betrifft er etwas anderes, kannst du das Schreiben mit einer internen Begründung erstellen.
3. Wähle unter **Zahlungserinnerung und Mahnung** die **Art des Schreibens**. Prüfe die vorgeschlagene Stufe, das Datum des Schreibens und die Zahlungsfrist.
4. Klicke auf **Schreiben erstellen**. Öffne das PDF über **Schreiben ansehen** und prüfe Empfänger, Betrag und Bankverbindung. Verschicke das Schreiben selbst.

Die bisherigen Schreiben findest du mit Datum und Frist im Mietkonto. Zahlt der Mieter danach nur einen Teil, ordne die Zahlung zuerst zu. So siehst du vor dem nächsten Schreiben den verbleibenden Rückstand.
