---
title: Kontoauszüge importieren
description: "Kontoauszüge als camt.053 oder CSV in mietkartei importieren, Mietzahlungen den Mietverträgen zuordnen, Umsätze auf eigene Gegenkonten buchen, Zuordnungsregeln anlegen und einen DATEV-Buchungsstapel ausgeben."
---

# Kontoauszüge importieren

Statt jede Mietzahlung von Hand einzutragen, importierst du deine Kontoauszüge. mietkartei schlägt vor, welche Zahlung zu welchem Mietvertrag gehört, und bucht sie aufs Mietkonto. So siehst du Rückstände sofort, und die Nebenkostenabrechnung kennt die gezahlten Vorauszahlungen.

![Offene Bankumsätze in mietkartei mit Auswahl des Mietvertrags](../assets/screenshots/bankumsaetze.png)

## 1. Bankverbindung anlegen

Unter **Bank → Konten** legst du mit **Bankverbindung anlegen** das Konto an, auf dem die Mieten eingehen, mit Name und IBAN. Hast du mehrere Konten, legst du jedes an. Führst du eine Buchhaltung, trägst du dazu die Kontonummer des Bankkontos in deinem Kontenplan ein, etwa 1200. Bei einem bestehenden Konto klickst du auf seinen Namen und ergänzt sie dort.

## 2. Kontoauszug herunterladen

Lade im Online-Banking die Umsätze des gewünschten Zeitraums herunter. Am besten eignet sich **camt.053**, ein XML-Format, das jede Bank anbietet. Oft heißt es „Kontoauszug als XML“ oder „camt“. Mehrere Dateien darfst du als ZIP hochladen.

CSV-Exporte von **Sparkasse, Volksbank, ING, DKB und comdirect** erkennt mietkartei ebenfalls. Bei anderen CSV-Dateien ordnest du zu, welche Spalte Datum, Betrag, Name und Verwendungszweck enthält. Heißen die Spalten so wie üblich, etwa „Datum“, „Betrag“, „Name“ und „Verwendungszweck“, schlägt mietkartei die Zuordnung selbst vor und zeigt gleich die Vorschau; du prüfst sie nur noch.

## 3. Importieren

Unter **Bank → Import** wählst du Bankverbindung und Datei und klickst **Datei prüfen**. Die Vorschau zeigt jede Zeile:

- **Neu:** wird übernommen.
- **Duplikat:** gibt es schon, etwa weil sich zwei Auszüge überschneiden. Wird übersprungen.
- **Regel:** wird übernommen und gleich nach einer Zuordnungsregel gebucht.
- **Ungültig:** konnte nicht gelesen werden.

Mit **Importieren** speicherst du die Umsätze.

## 4. Zuordnen

Unter **Bank → Umsätze** stehen die offenen Umsätze. Unter jedem wählst du bei **Buchen als**, was das Geld war:

- **Miete oder Kaution:** Geld von einem Mieter für seinen Mietvertrag.
- **Ausgabe** (bei einer Gutschrift **Erstattung einer Ausgabe**): Kosten der Vermietung, etwa Stadtwerke, Handwerker oder die Hausordnung, auch wenn du sie an einen Mieter zahlst.
- **Privat oder Sonstiges** (bei einer Gutschrift **Zinsen, Privat oder Sonstiges**): alles, was weder Miete noch Ausgabe ist, etwa Zinsen, eine Privatentnahme oder die Einkommensteuer ans Finanzamt.

mietkartei wählt vor, was am besten passt. Zu einer Gutschrift schlägt mietkartei einen Mietvertrag vor, wenn es einen Anhaltspunkt gibt:

- dieselbe IBAN wie bei einer früheren Zahlung,
- der Name des Mieters im Verwendungszweck,
- der Name der Einheit im Verwendungszweck,
- eine Zuordnungsregel.

Passt der Vorschlag, klickst du **Zuordnen**. Ordnest du einen Umsatz als Miete einem Mietvertrag zu, merkt sich mietkartei die IBAN (ohne IBAN den Namen) als bestätigte Regel; die nächste Überweisung ordnet der Import dann selbst zu. Zahlt jemand für mehrere Mietverträge, etwa das Jobcenter, und du ordnest einen Umsatz einem anderen Vertrag zu, als die Regel sagt, wird die Regel wieder zum bloßen Vorschlag. Zahlt ein Paar mit einer Überweisung für zwei Mietverträge, etwa Wohnung und Stellplatz, teilst du den Betrag über **Zahlung für zwei Verträge? Betrag aufteilen** auf. Den Punkt gibt es nur, wenn du mehr als einen Mietvertrag hast. Für Geld, das du überweist, schlägt mietkartei nur dann einen Mietvertrag vor, wenn der Betrag genau einem offenen Guthaben aus einer Nebenkostenabrechnung entspricht; diese Auszahlung gehört aufs Mietkonto. Bezahlst du einen Mieter dagegen für die Hausordnung, ist das eine Ausgabe und gehört nicht auf sein Mietkonto. Ausgaben wie die Rechnung der Stadtwerke buchst du unter **Ausgabe**, sie erscheinen dann in der Auswertung. Fehlt dir ein passendes Gegenkonto oder ein Dienstleister, legst du es direkt am Feld mit **Neues Gegenkonto** oder **Neuer Dienstleister** an; danach kommst du zum Umsatz zurück, und der neue Eintrag ist schon gewählt. Der Dienstleister ist freiwillig: Das Finanzamt oder die Stadtkasse musst du nicht als Dienstleister anlegen. Deckt eine Überweisung mehrere Konten ab, öffnest du dort **Auf mehrere Konten aufteilen?** und trägst bis zu drei weitere Teile ein, der Rest bleibt auf dem Konto oben. So teilst du das Hausgeld in umlagefähige Kosten, nicht umlagefähige Kosten und Rücklage, oder eine Darlehensrate in Zinsen und Tilgung. Beim nächsten Umsatz desselben Empfängers schlägt mietkartei die Aufteilung vom letzten Mal vor. Eine Erstattung, etwa ein Guthaben von den Stadtwerken, buchst du bei der Gutschrift unter **Erstattung einer Ausgabe**; sie senkt die Kosten der Kategorie. Zinsen, Privatentnahmen und andere Einnahmen buchst du unter **Privat oder Sonstiges**. Sie zählen weder als Mieteinnahme noch als Ausgabe. Die Einkommensteuer zahlst du privat, sie ist also eine Privatentnahme; die Grundsteuer dagegen ist eine Ausgabe der Kategorie Betriebskosten. Umsätze, die nichts mit der Vermietung zu tun haben, ignorierst du. Hast du versehentlich ignoriert, klickst du gleich danach **Rückgängig**. Später findest du den Umsatz unter dem Filter **Ignoriert** und holst ihn mit **Wieder öffnen** zurück. Ein erneuter Import öffnet ihn nicht von selbst, die Vorschau zeigt ihn aber als ignoriert an.

### Schon von Hand erfasst?

Hast du eine Zahlung schon von Hand erfasst, etwa als Ausgabe oder beim Beleg mit **Bezahlt am**, und importierst danach den Kontoauszug, zeigt der Umsatz oben **Schon von Hand erfasst?** mit den Ausgaben gleichen Betrags aus 45 Tagen um das Buchungsdatum. Mit **Verbinden** gilt der Umsatz als zugeordnet, und die Ausgabe übernimmt das Buchungsdatum der Bank; ihr Beleg, Dienstleister und ihre Dateien bleiben. So zählt das Geld nur einmal. Eine bestätigte Regel bucht einen solchen Umsatz beim Import nicht selbst, die Vorschau sagt dazu „Schon von Hand erfasst“. Hebst du die Zuordnung später auf, bleibt die von Hand erfasste Ausgabe stehen.

### Zahlung vor einer Erinnerung prüfen

Steht unter **Mietkonto** bei einem Rückstand **Zahlung prüfen**, gibt es offene Bankeingänge, die zu diesem Mietvertrag passen könnten. Ein Klick zeigt Betrag, Buchungstag und Grund für den Vorschlag. Über den Betrag gelangst du direkt zum Umsatz. Prüfe, von wem das Geld kommt und wofür es bestimmt ist.

- Gehört das Geld zum Mietvertrag, ordne es unter **Bank** zu. Bei einer Teilzahlung bleibt der Rest offen. Buchst du die Zahlung zusätzlich von Hand, zählt sie doppelt.
- Gehört es zu einem anderen Vertrag oder auf ein anderes Konto, ordne es dort zu. Private Umsätze kannst du ignorieren.
- Hebst du die Zuordnung wieder auf, wird der offene Eingang erneut geprüft.

Bis zur Klärung bleibt der gebuchte Rückstand sichtbar. **Miete ist da** und **Schreiben erstellen** sind für diesen Rückstand erst danach wieder verfügbar. Auch beim Erstellen prüft mietkartei die Eingänge. Ist der offene Betrag seit dem gewählten Briefdatum gesunken, verwende das heutige Datum.

Die Prüfung nutzt dieselben Vorschläge wie **Bank**. Sie berücksichtigt offene Eingänge ab 31 Tagen vor dem ältesten offenen Posten bis heute. Eine Regel für ein Gegenkonto hat Vorrang. Ein gleicher Betrag allein genügt nicht. Prüfe vor dem Schreiben auch, ob alle Umsätze importiert sind. Eine Zahlung von einem unbekannten Konto ohne erkennbaren Bezug kann unentdeckt bleiben.

### Guthaben vor Fälligkeit auszahlen

Zahlst du ein Guthaben aus der Nebenkostenabrechnung zwischen Freigabe und Fälligkeit in genau einer Überweisung aus, ordne die Auszahlung dem Mietvertrag zu. mietkartei gleicht den Betrag einmal mit einem gleich hohen, nicht stornierten Guthaben dieses Vertrags ab. So entsteht durch die vorzeitige Auszahlung kein Rückstand. Offene Mieten behalten ihr ursprüngliches Fälligkeitsdatum. Prüfe bei Teilbeträgen und Sammelauszahlungen die offenen Posten von Hand.

## 5. Auf Gegenkonten buchen

Führst du deine Buchhaltung mit Kontonummern, etwa nach DATEV, legst du unter **Bank → Gegenkonten** deine Konten an: Nummer, Name, Art und, wo es passt, das Objekt. Zum Beispiel:

| Nummer | Name                 | Art                               | Objekt        |
| ------ | -------------------- | --------------------------------- | ------------- |
| 4401   | Grundsteuer          | Ausgabe, Kategorie Betriebskosten | alle          |
| 4418   | Kosten Lachnerstraße | Ausgabe, Kategorie Instandhaltung | Lachnerstraße |
| 8005   | Mieten Rudolf        | Mieteinnahmen (Kaltmiete)         | Rudolf        |
| 8006   | NK Rudolf            | Nebenkosten-Vorauszahlungen       | Rudolf        |
| 8004   | Nebenkosten Vorjahr  | Nebenkosten Vorjahr               | alle          |
| 1890   | Kapitalerträge       | Kapitalerträge                    | alle          |
| 1800   | Privatentnahmen      | Privatentnahme oder Privateinlage | alle          |

Mieten bucht mietkartei dann selbst auf die Gegenkonten des Objekts: Überweist ein Mieter 900 €, davon 700 € Kaltmiete und 200 € Vorauszahlungen, landen 700 € auf 8005 und 200 € auf 8006. Eine Teilzahlung wird im selben Verhältnis aufgeteilt. Zahlt er genau die Nachzahlung aus einer Nebenkostenabrechnung der letzten anderthalb Jahre, geht sie auf Nebenkosten Vorjahr. Kautionen gehen auf das Konto der Art Kaution. Ein Konto ohne Objekt gilt für alle Objekte, die kein eigenes Konto dieser Art haben.

Bei einer Ausgabe oder einer sonstigen Buchung wählst du das Gegenkonto selbst. Kategorie und Objekt füllt mietkartei aus dem Gegenkonto vor.

Neben jedem Gegenkonto steht, was im gewählten Jahr darauf gebucht wurde, und darunter die Summe der Buchungen ohne Gegenkonto. So gleichst du vor dem DATEV-Export mit deinem Steuerberater ab.

## 6. Regeln anlegen

Unter **Bank → Regeln** legst du fest, dass ein Umsatz, dessen Text etwas Bestimmtes enthält, zu einem Mietvertrag oder einem Gegenkonto gehört, etwa „Miete Gartenweg 3 links“ oder „IBAN der Stadtwerke → 4403 Stadtwerke Wasser/Müll“. Jede Regel hat einen Namen, damit du in der Liste siehst, wofür sie ist. Bestätigte Regeln buchen beim nächsten Import automatisch, unbestätigte machen nur einen Vorschlag. Eine Regel auf einen Mietvertrag bucht nur eingehende Zahlungen. Bei einer Regel auf ein Gegenkonto wählst du die **Richtung**: Eingänge und Ausgänge, nur Eingänge oder nur Ausgänge. Zahlst du einem Mieter Geld, etwa für die Hausordnung, bucht eine Regel mit seiner IBAN und **nur Ausgänge** diese Zahlungen, ohne seine Miete zu berühren.

Buchst du einen Umsatz auf ein Gegenkonto, merkt sich mietkartei den Absender genauso wie bei Mieten, und zwar für die Richtung dieses Umsatzes. Zahlt derselbe Absender später auf ein anderes Konto, etwa die Stadtkasse einmal Grundsteuer und einmal Müll, wird die Regel wieder zum Vorschlag. Ausgaben ohne Gegenkonto bucht mietkartei nie automatisch.

## 7. Als DATEV-Buchungsstapel ausgeben

Unter **Bank → DATEV** trägst du einmal die Beraternummer und die Mandantennummer ein, die dir dein Steuerberater nennt. Dann wählst du den Zeitraum, standardmäßig das Vorjahr, und klickst **Buchungsstapel herunterladen**. Die Datei im DATEV-Format liest dein Steuerberater in DATEV ein.

Jeder zugeordnete Umsatz wird eine Buchung von der Kontonummer der Bankverbindung auf das Gegenkonto, etwa 1200 an 8005. Eine Miete, die mietkartei in Kaltmiete und Vorauszahlungen aufgeteilt hat, ergibt zwei Buchungen. Fehlt der Bankverbindung oder dem Gegenkonto die Nummer, oder ist ein Umsatz ohne Gegenkonto gebucht, kommt er nicht in die Datei. Die Seite listet solche Umsätze mit dem Grund auf, damit du die Nummer ergänzen kannst. Ein Stapel umfasst höchstens ein Kalenderjahr, weil DATEV je Stapel nur ein Wirtschaftsjahr annimmt.

## Bankabruf statt Datei

Wo der Bankabruf eingerichtet ist, musst du keine Kontoauszüge mehr herunterladen. Unter **Bank → Konten** klickst du beim Konto auf **Einrichten**, wählst deine Bank und gibst den Zugriff dort frei, mit derselben Anmeldung und TAN wie im Online-Banking. Den Abruf übernimmt der lizenzierte Kontoinformationsdienst [Enable Banking](https://enablebanking.com). mietkartei liest nur die gebuchten Umsätze, Überweisungen sind damit nicht möglich.

Danach holt mietkartei neue Umsätze, sobald du **Bank → Umsätze** öffnest, höchstens alle sechs Stunden. Mit **Jetzt abrufen** geht es sofort. Beim ersten Abruf kommen die letzten 90 Tage. Die Umsätze durchlaufen denselben Import wie eine Datei: Duplikate werden übersprungen, und bestätigte Regeln ordnen gleich zu. Die Freigabe gilt je nach Bank 90 bis 180 Tage, danach erneuerst du sie mit **Erneuern**. **Beenden** widerruft den Zugriff, die abgerufenen Umsätze bleiben.

Auf app.mietkartei.de gibt es den Bankabruf vorerst nicht für Abo-Konten, dort lädst du Kontoauszüge als Datei hoch. Wer mietkartei selbst betreibt, braucht dafür eine eigene Anwendung bei Enable Banking, siehe [Selbst hosten](../selbst-hosten.md).

## Weiter

Was die gebuchten Zahlungen im Mietkonto bewirken und wie die Vorauszahlungen in die Abrechnung kommen, steht unter [Nebenkostenabrechnung](nebenkostenabrechnung.md).
