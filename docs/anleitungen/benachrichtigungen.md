---
title: Benachrichtigungen einrichten
description: "Wie mietkartei dich von selbst an Fristen und Aufgaben erinnert und meldet, wenn eine Miete ausbleibt: per E-Mail, als Mitteilung auf Handy und Computer oder per Webhook an n8n, Make, Zapier, Home Assistant und darüber auch an WhatsApp oder Telegram."
---

# Benachrichtigungen einrichten

mietkartei meldet sich von selbst, wenn bei einer Frist oder Aufgabe etwas ansteht und wenn eine Miete nicht eingegangen ist. Du musst also nicht jeden Tag in die App schauen, um nichts zu verpassen. Damit die Hinweise nicht nerven, gelten feste Regeln:

- **Höchstens dreimal je Frist.** Ein Hinweis kommt mit Vorlauf, bei gesetzlichen Fristen noch einmal drei Tage vorher und einmal, wenn die Frist überfällig ist. Danach steht sie nur noch in der wöchentlichen Übersicht.
- **Eine Nachricht am Tag.** Was an einem Tag zusammenkommt, kommt gesammelt. Ist nichts neu, kommt nichts.
- **Zu deiner Uhrzeit.** Du wählst, ab wann die Hinweise kommen (Vorschlag: 7 Uhr) und ob auch am Wochenende.

Du richtest alles unter **Einstellungen → Benachrichtigungen** ein. Jeder Zugang stellt seine Hinweise selbst ein, auch Mitverwalter.

## Automatische Fristen anpassen

Unter **Termine & Fristen → Fristen** wählst du einen, drei oder zwölf Monate oder alle berechneten Fristen. Die Auswahl bleibt in diesem Browser auch für **Aufgaben** gespeichert. Überfällige Fristen bleiben sichtbar.

Unter **Erinnerung bearbeiten** kannst du eine Notiz ergänzen, die Erinnerung auf später verschieben oder die Frist ausblenden. Termin und Sichtbarkeit gelten für alle Zugänge des Kontos, auch im Kalender, in der Wochenübersicht und bei Hinweisen. Die Notiz ist nur unter **Fristen** zu sehen. Gesetzliche und vertragliche Termine verschieben sich dadurch nicht. Prüfe deshalb zuerst, ob du bis zum ursprünglichen Datum handeln musst.

Über **Ausgeblendet** findest du ausgeblendete Fristen unabhängig vom Zeitraum. Entferne das Häkchen und speichere, um eine Frist wieder einzublenden. Leere das Datumsfeld, um wieder zum ursprünglichen Termin erinnert zu werden.

## Wann ein Hinweis kommt

| Frist oder Aufgabe                                          | Vorlauf         | Drei Tage vorher |
| ----------------------------------------------------------- | --------------- | ---------------- |
| Betriebskostenabrechnung                                    | 6 Wochen        | ja               |
| Kündigungsfrist einer Versicherung                          | 4 Wochen        | ja               |
| Wartungsvertrag prüfen                                      | 4 Wochen        | ja               |
| [Eichfrist eines Zählers prüfen](nebenkostenabrechnung.md#eichfrist-eines-zahlers-prufen) | 4 Wochen | ja |
| Vertragsende, Kaution abrechnen, CO₂-Kostenanteil erstatten | 30 Tage         | ja               |
| Zustimmung zur Mieterhöhung, Klagefrist                     | 14 Tage         | ja               |
| Zählerstände bei Auszug                                     | 7 Tage          | ja               |
| Nächste Mietstaffel, Ende einer Versicherung                | 30 bzw. 28 Tage | nein             |
| Indexanpassung ohne Mindeststeigerung oder Mieterhöhung auf die Vergleichsmiete | 14 Tage | nein |
| [Indexanpassung mit Mindeststeigerung](mietvertrag.md#an-eine-indexanpassung-erinnern-lassen) | sobald Wartefrist und Steigerung passen | nein |
| Einwendungsfrist, Kautionsrate                              | 7 Tage          | nein             |
| Eigene Aufgaben mit Fälligkeit                              | 7 Tage          | nein             |

Ohne Mindeststeigerung genügt der Hinweis vor dem frühestmöglichen Termin. Mit Mindeststeigerung bekommst du **einmal einen Hinweis mit der möglichen neuen Kaltmiete**, sobald die Wartefrist ein Schreiben erlaubt und der Index die Schwelle erreicht. Das gilt auch, wenn du schon einen allgemeinen Hinweis zum Termin bekommen hast, weil damals noch Indexwerte fehlten oder du die Mindeststeigerung erst später eingetragen hast.

Steigt der Index weiter oder fällt er zwischenzeitlich unter die Schwelle und erreicht sie erneut, folgt kein weiterer Hinweis zur selben Anpassung. Unter **Fristen** siehst du den aktuellen Betrag. Über **Später erinnern** kannst du dir gezielt einen weiteren Hinweis schicken lassen.

## Wenn eine Miete ausbleibt

Ist eine Miete zwei Werktage nach ihrer Fälligkeit noch nicht eingegangen, kommt der Hinweis **Miete ausgeblieben**, mit Mieter, Betrag und dem ganzen Rückstand. Das gilt auch für eine fällige Nachzahlung („Zahlung ausgeblieben“). Für jede ausgebliebene Miete kommt der Hinweis einmal. Ist nur ein Teil offen, heißt er **Rückstand**. Er kommt einmal im Monat, solange der Teil offen bleibt.

Dabei geht mietkartei vom Mietkonto aus: Was dort als Zahlung steht, gilt als eingegangen. Führst du Bankkonten in mietkartei, wartet der Hinweis, bis die Umsätze bis zu diesem Tag da sind. So meldet mietkartei keine Miete als ausgeblieben, nur weil der Kontoauszug noch nicht importiert ist. Mit dem Bankabruf holt mietkartei die neuen Umsätze vor jedem Hinweis selbst. Die Zahlungen ordnet es nach deinen bestätigten Regeln gleich zu. Das passiert, sobald du die erste Miete eines Mieters zugeordnet hast. Liegen noch nicht zugeordnete Umsätze unter **Bank**, sagt der Hinweis das dazu, denn vielleicht ist die Zahlung darunter.

Ohne **Mit Namen der Mieter** steht in Mitteilungen und Webhooks nur „Miete ausgeblieben“ mit dem Datum, ohne Namen und Betrag.

„Drei Tage vorher“ und „überfällig“ gelten als dringend. Ein Hinweis zu einer ausgebliebenen Miete ist immer dringend. Für jeden Kanal kannst du wählen, ob er alle Hinweise bekommt oder nur die dringenden. Bewährt hat sich: alles per E-Mail, nur Dringendes aufs Handy.

Jeder Hinweis per E-Mail hat einen Link **Später erinnern**. Darüber verschiebst du einen Hinweis um drei Tage, eine oder zwei Wochen; eine Aufgabe kannst du dort auch gleich als erledigt markieren.

## Per E-Mail

Unter **Kanal hinzufügen → E-Mail** schaltest du die Hinweise an deine Anmeldeadresse ein. Die E-Mail nennt Mieter und Einheit und verlinkt direkt auf die Stelle in mietkartei. Die wöchentliche Übersicht am Montag gibt es weiterhin, unabhängig davon.

## Als Mitteilung auf Handy und Computer

mietkartei kann Hinweise selbst als Mitteilung anzeigen, wie eine App. Du brauchst dafür keine weitere App und kein Konto. Richte die Mitteilungen auf jedem Gerät ein, auf dem du sie haben willst.

**Android, Windows, Mac und Linux:**

1. Öffne mietkartei im Browser und gehe zu **Einstellungen → Benachrichtigungen**.
2. Tippe bei **Mitteilungen auf diesem Gerät** auf **Mitteilungen einschalten** und erlaube sie, wenn der Browser fragt.
3. Gleich darauf erscheint „mietkartei: Test“. Fertig.

**iPhone und iPad:** Apple erlaubt Mitteilungen nur, wenn mietkartei auf dem Home-Bildschirm liegt.

1. Öffne mietkartei in Safari und tippe unten auf **Teilen** (das Quadrat mit dem Pfeil).
2. Wähle **Zum Home-Bildschirm** und tippe auf **Hinzufügen**.
3. Öffne mietkartei über das neue Symbol, melde dich an und schalte unter **Einstellungen → Benachrichtigungen** die Mitteilungen ein, wie oben.

Auf Android und am Computer kannst du mietkartei ebenso als App installieren: im Menü des Browsers über **App installieren** oder **Zum Startbildschirm hinzufügen**. Nötig ist das dort nicht.

Kommen keine Mitteilungen mehr, hast du sie vielleicht in den Einstellungen des Browsers oder des Handys abgeschaltet. Erlaube sie dort wieder und schalte sie in mietkartei neu ein. Meldet ein Gerät die Mitteilungen ab, etwa weil du mietkartei vom Home-Bildschirm gelöscht hast, entfernt mietkartei den Kanal von selbst.

## Was mitgeht

Ohne das Häkchen **Mit Namen der Mieter** gehen bei Mitteilungen und Webhooks nur Art der Frist, Datum und Link mit, keine Namen. Eigene Aufgaben heißen dann nur „Aufgabe“, weil in ihrem Titel ein Name stehen kann.

## Per Webhook

Der Webhook ist für Technikfreunde gedacht und steht in mietkartei zugeklappt unter **Für Technikfreunde: Webhook an n8n, Home Assistant und Co.** Ein Webhook schickt jeden Hinweis als JSON an eine Adresse deiner Wahl. So verbindest du mietkartei mit [n8n](https://n8n.io/), Make, Zapier, Home Assistant oder Slack, und über diese Dienste auch mit WhatsApp oder Telegram.

mietkartei schickt eine `POST`-Anfrage mit diesem Inhalt:

```json
{
  "version": 1,
  "event": "notices",
  "sentAt": "2026-12-28T06:00:12.000Z",
  "summary": "1 bald fällig",
  "notices": [
    {
      "id": "deadline-3f9a1c2b7d4e5f60a1b2c3d4",
      "kind": "statement",
      "stage": "soon",
      "urgent": true,
      "date": "2026-12-31",
      "title": "Betriebskostenabrechnung 2025",
      "url": "https://app.mietkartei.de/betriebskosten"
    }
  ]
}
```

- `stage` ist `lead` (mit Vorlauf), `soon` (drei Tage vorher) oder `overdue` (überfällig).
- `kind` ist `task` für eigene Aufgaben, `arrears` für eine ausgebliebene Miete oder einen Rückstand, sonst die Art der Frist, etwa `statement`, `insurance_notice` oder `lease_end`.
- `detail` mit Mietern und Einheit ist nur dabei, wenn du **Mit Namen der Mieter** wählst. Ohne das Häkchen ist `title` bei eigenen Aufgaben nur `Aufgabe`, da du den Titel selbst schreibst und darin ein Name stehen kann.
- **Test senden** schickt eine Anfrage mit `"event": "test"` und leerer Liste.

Antwortet die Adresse nicht mit einem Status 2xx, zählt mietkartei das als Fehler. Kam der Hinweis auch über keinen anderen Kanal an, versucht mietkartei es in der nächsten Stunde noch einmal. Nach fünf Fehlern in Folge pausiert der Kanal; ein erfolgreicher Test schaltet ihn wieder ein. Unter **Verlauf** siehst du jede Zustellung mit Ergebnis.

### Signatur prüfen

Beim Anlegen zeigt mietkartei einmalig einen Schlüssel, der mit `whsec_` beginnt. Jede Anfrage trägt die Kopfzeile `X-Mietkartei-Signature: t=<Zeitpunkt>,v1=<Signatur>`. Die Signatur ist ein HMAC-SHA256 über `<Zeitpunkt>.<Inhalt der Anfrage>` mit diesem Schlüssel, als Hexadezimalzahl. So prüfst du sie in JavaScript (etwa in einem Code-Knoten von n8n):

```js
import { createHmac, timingSafeEqual } from "node:crypto";

function valid(header, body, secret) {
  const { t, v1 } = Object.fromEntries(
    header.split(",").map((part) => part.split("=")),
  );
  const expected = createHmac("sha256", secret)
    .update(`${t}.${body}`)
    .digest("hex");
  const fresh = Math.abs(Date.now() / 1000 - Number(t)) < 300;
  return fresh && timingSafeEqual(Buffer.from(expected), Buffer.from(v1));
}
```

Prüfe den Inhalt so, wie er ankam, bevor du ihn als JSON liest. Hast du den Schlüssel verloren, entfernst du den Webhook und legst ihn neu an.

### Beispiel: WhatsApp über n8n

1. Lege in n8n einen Workflow mit dem Knoten **Webhook** (Methode POST) an und kopiere seine Produktions-Adresse.
2. Trage sie in mietkartei als Webhook ein, am besten mit **Nur Dringendes**.
3. Hänge in n8n den Knoten **WhatsApp Business Cloud** an und schicke als Text etwa `{{ $json.body.summary }}: {{ $json.body.notices[0].title }} am {{ $json.body.notices[0].date }}`.

WhatsApp verlangt dafür ein eigenes Konto bei Meta mit einer freigegebenen Nachrichtenvorlage und berechnet jede Nachricht. Telegram ist kostenlos: Der Knoten **Telegram** schickt mit einem eigenen Bot an deinen Chat.

### Beispiel: Home Assistant

Lege in Home Assistant eine Automation mit dem Auslöser **Webhook** an und trage `https://<dein-home-assistant>/api/webhook/<webhook-id>` in mietkartei ein. Betreibst du mietkartei selbst, geht auch eine `http`-Adresse im eigenen Netz. In der Automation erreichst du die Hinweise als `trigger.json.notices`.

## Datenschutz

E-Mails gehen wie alle Mails von mietkartei über den Versanddienst der Instanz. Mitteilungen laufen über den Zustelldienst deines Browsers (Apple, Google, Mozilla oder Microsoft). mietkartei verschlüsselt jede Mitteilung für dein Gerät, sodass der Zustelldienst ihren Inhalt nicht lesen kann. Die Dienste hinter einem Webhook sind eigene Anbieter, die du selbst wählst. Deshalb gehen dorthin ohne dein Häkchen keine Namen von Mietern, nur die Art der Frist, das Datum und ein Link. Wer dem Link folgt, muss sich bei mietkartei anmelden.
