---
title: Kontoauszüge importieren
description: "Kontoauszüge als camt.053 oder CSV in mietkartei importieren, Mietzahlungen den Mietverträgen zuordnen, Umsätze auf eigene Gegenkonten buchen, Zuordnungsregeln anlegen und einen DATEV-Buchungsstapel ausgeben."
---

# Kontoauszüge importieren

Statt jede Mietzahlung von Hand einzutragen, importierst du deine Kontoauszüge. mietkartei schlägt vor, welche Zahlung zu welchem Mietvertrag gehört, und bucht sie aufs Mietkonto. So siehst du Rückstände sofort, und die Nebenkostenabrechnung kennt die gezahlten Vorauszahlungen.

![Offene Bankumsätze in mietkartei mit Auswahl des Mietvertrags](../assets/screenshots/bankumsaetze.png)

## 1. Bankverbindung anlegen

Unter **Bank → Konten** legst du mit **Bankverbindung anlegen** das Konto an, auf dem die Mieten eingehen, mit Name und IBAN. Hast du mehrere Konten, legst du jedes an. Führst du eine Buchhaltung, trägst du dazu die Kontonummer des Bankkontos in deinem Kontenplan ein, etwa 1200. Bei einem bestehenden Konto klickst du auf seinen Namen und ergänzt sie dort.

Auch für den [automatischen Bankabruf](#bankabruf-statt-datei) legst du zuerst das Konto an. Ist der Abruf für dich verfügbar, kannst du danach direkt **Bankabruf einrichten** wählen und die nächsten beiden Schritte überspringen.

## 2. Kontoauszug herunterladen

Lade im Online-Banking die Umsätze des gewünschten Zeitraums herunter. Am besten eignet sich **camt.053**, ein XML-Format, das jede Bank anbietet. Oft heißt es „Kontoauszug als XML“ oder „camt“. Mehrere Dateien darfst du als ZIP hochladen.

CSV-Exporte von **Sparkasse, Volksbank, ING, DKB und comdirect** erkennt mietkartei ebenfalls. Bei anderen CSV-Dateien ordnest du zu, welche Spalte Datum, Betrag, Name und Verwendungszweck enthält. Heißen die Spalten so wie üblich, etwa „Datum“, „Betrag“, „Name“ und „Verwendungszweck“, schlägt mietkartei die Zuordnung selbst vor und zeigt gleich die Vorschau; du prüfst sie nur noch.

Ist der Hilfe-Assistent mit Datenzugriff und deiner Zustimmung eingerichtet (siehe [KI-Assistenten](ki-assistenten.md#der-hilfe-assistent-in-der-app)), kannst du unter **Bank → Import** optional auch einen **PDF-Kontoauszug** hochladen und mit **Mit KI auslesen** in dieselbe Vorschau überführen. Prüfe dabei jedes Datum, jeden Betrag und jedes Vorzeichen vor dem Import sorgfältig gegen das Original.

## 3. Importieren

Unter **Bank → Import** wählst du Bankverbindung und Datei und klickst **Datei prüfen**. Die Vorschau zeigt jede Zeile:

- **Neu:** wird übernommen.
- **Duplikat:** gibt es schon, etwa weil sich zwei Auszüge überschneiden. Wird übersprungen.
- **Regel:** wird übernommen und gleich nach einer Zuordnungsregel gebucht.
- **Ungültig:** konnte nicht gelesen werden.

Mit **Importieren** speicherst du die Umsätze.

## 4. Zuordnen

Unter **Bank → Umsätze** stehen die offenen Umsätze. Auf dem Handy öffnest du beim gewünschten Umsatz **Zuordnung prüfen**. Bei **Buchen als** wählst du, was das Geld war:

- **Miete oder Kaution:** Geld von einem Mieter für seinen Mietvertrag.
- **Ausgabe** (bei einer Gutschrift **Erstattung einer Ausgabe**): Kosten der Vermietung, etwa Stadtwerke, Handwerker oder die Hausordnung, auch wenn du sie an einen Mieter zahlst.
- **Privat oder Sonstiges** (bei einer Gutschrift **Zinsen, Privat oder Sonstiges**): alles, was weder Miete noch Ausgabe ist, etwa Zinsen, eine Privatentnahme oder die Einkommensteuer ans Finanzamt.

mietkartei wählt vor, was am besten passt. Zu einer Gutschrift schlägt mietkartei einen Mietvertrag vor, wenn es einen Anhaltspunkt gibt:

- dieselbe IBAN wie bei einer früheren Zahlung,
- der Name des Mieters im Verwendungszweck,
- der Name der Einheit im Verwendungszweck,
- eine Zuordnungsregel.

Passt der Nachname zu mehreren Mietverträgen und helfen weder Regel noch IBAN weiter, prüft mietkartei zusätzlich die Einheit. Bleibt die Zuordnung mehrdeutig, wählst du den Vertrag selbst.

Passt der Vorschlag, klickst du **Zuordnen**. Ordnest du einen Umsatz als Miete einem Mietvertrag zu, merkt sich mietkartei die IBAN (ohne IBAN den Namen) als bestätigte Regel; die nächste Überweisung ordnet der Import dann selbst zu. Zahlt jemand für mehrere Mietverträge, etwa das Jobcenter, und du ordnest einen Umsatz einem anderen Vertrag zu, als die Regel sagt, wird die Regel wieder zum bloßen Vorschlag. Zahlt ein Paar mit einer Überweisung für zwei Mietverträge, etwa Wohnung und Stellplatz, teilst du den Betrag über **Zahlung für zwei Verträge? Betrag aufteilen** auf. Den Punkt gibt es nur, wenn du mehr als einen Mietvertrag hast. Für Geld, das du überweist, schlägt mietkartei nur dann einen Mietvertrag vor, wenn der Betrag genau einem offenen Guthaben aus einer Nebenkostenabrechnung entspricht; diese Auszahlung gehört aufs Mietkonto. Bezahlst du einen Mieter dagegen für die Hausordnung, ist das eine Ausgabe und gehört nicht auf sein Mietkonto. Ausgaben wie die Rechnung der Stadtwerke buchst du unter **Ausgabe**, sie erscheinen dann in der Auswertung. Fehlt dir ein passendes Gegenkonto oder ein Dienstleister, legst du es direkt am Feld mit **Neues Gegenkonto** oder **Neuer Dienstleister** an; danach kommst du zum Umsatz zurück, und der neue Eintrag ist schon gewählt. Der Dienstleister ist freiwillig: Das Finanzamt oder die Stadtkasse musst du nicht als Dienstleister anlegen. Deckt eine Überweisung mehrere Konten ab, öffnest du dort **Auf mehrere Konten aufteilen?** und trägst bis zu drei weitere Teile ein, der Rest bleibt auf dem Konto oben. So teilst du das Hausgeld in umlagefähige Kosten, nicht umlagefähige Kosten und Rücklage, oder eine Darlehensrate in Zinsen und Tilgung. Beim nächsten Umsatz desselben Empfängers schlägt mietkartei die Aufteilung vom letzten Mal vor. Eine Erstattung, etwa ein Guthaben von den Stadtwerken, buchst du bei der Gutschrift unter **Erstattung einer Ausgabe**; sie senkt die Kosten der Kategorie. Zinsen, Privatentnahmen und andere Einnahmen buchst du unter **Privat oder Sonstiges**. Sie zählen weder als Mieteinnahme noch als Ausgabe. Die Einkommensteuer zahlst du privat, sie ist also eine Privatentnahme; die Grundsteuer dagegen ist eine Ausgabe der Kategorie Betriebskosten. Umsätze, die nichts mit der Vermietung zu tun haben, ignorierst du. Hast du versehentlich ignoriert, klickst du gleich danach **Rückgängig**. Später findest du den Umsatz unter dem Filter **Ignoriert** und holst ihn mit **Wieder öffnen** zurück. Ein erneuter Import öffnet ihn nicht von selbst, die Vorschau zeigt ihn aber als ignoriert an.

### Mehrere Vorschläge bestätigen

Unter **Bank → Umsätze → Mit Zuordnungsvorschlag** kannst du mehrere offene Eingänge als Miete zuordnen. Hast du mehrere Bankverbindungen, kannst du die Liste auf ein Konto eingrenzen.

Hake die passenden Umsätze an oder nutze **Alle auswählen** für die angezeigten Vorschläge. Zum An- und Abwählen kannst du auch auf den Betrag oder eine freie Stelle in der Zeile tippen. Entferne das Häkchen, wenn du einen Eingang aufteilen oder den Mietmonat ändern möchtest.

Über den Buchungstag öffnest du den einzelnen Umsatz. Gehst du im Browser zurück, bleiben deine Häkchen bei unveränderten Vorschlägen erhalten.

Prüfe Betrag, Mietvertrag und Mietmonat der Auswahl und klicke auf **Zuordnungen bestätigen**. In der [Ansicht auf dem Smartphone](../assets/screenshots/zuordnungen-auswahl-mobil.png) steht der Buchungstag unten beim jeweiligen Umsatz. Hat mietkartei einen Mietmonat erkannt, siehst du ihn daneben.

![Ausgewählte Mieteingänge mit Buchungstag, vorgeschlagenem Mietvertrag und Mietmonat](../assets/screenshots/zuordnungen-auswahl.png)

Jeder Umsatz behält seinen Buchungstag. Die gemeinsame Bestätigung legt keine automatischen Regeln für spätere Importe an. Unter **Zugeordnet** kannst du jede Zuordnung einzeln aufheben.

Unter **Offen** prüfst du die übrigen Umsätze einzeln. Das gilt etwa, wenn Name und Wohnung auf unterschiedliche Verträge hinweisen oder du denselben Betrag im Buchungs- oder Mietmonat schon von Hand erfasst hast. Zahlt jemand von derselben IBAN für verschiedene Verträge, berücksichtigt mietkartei das auch über mehrere Konten und Seiten hinweg. Ist ein ausgewählter Vorschlag beim Bestätigen veraltet, bleibt die gesamte Auswahl ungebucht.

### Mietmonat prüfen

Eine Miete für Januar kann bereits im Dezember eingehen. Bei einer eindeutigen Angabe wie „Miete Januar 2027“ oder „Miete 01/2027“ erkennt mietkartei den Monat im Buchungsmonat, Vormonat oder Folgemonat. Prüfe **Mietmonat laut Verwendungszweck** vor dem Zuordnen. Den Monat kannst du ändern oder leer lassen. Ohne bestimmten Monat werden zuerst die ältesten fälligen Forderungen ausgeglichen.

Die Januarmiete deckt bis zur Höhe des Monatssolls den Januar. Eine offene Dezembermiete bleibt damit in der Mahnung und bei der Abrechnung der Vorauszahlungen dem Dezember zugeordnet. Auch eine bestätigte Bankregel berücksichtigt den erkannten Mietmonat. Liegt der Monat außerhalb des Mietvertrags, bleibt der Umsatz zur Prüfung offen. Bei einer Fehlzuordnung öffnest du den Umsatz, hebst die Zuordnung auf und ordnest ihn mit dem richtigen Monat erneut zu.

### Vor einer Zahlungserinnerung oder Mahnung

Fehlt zu Beginn eines Halbjahrs der neue Basiszinssatz, erscheint im Mietkonto ein Hinweis. Eine Mahnung nennt bis dahin keinen geschätzten Zinsbetrag.

Im [Mietkonto](mietkonto.md) des Vertrags siehst du unter **Zahlungserinnerung und Mahnung**, ob ein offener Bankumsatz zum Rückstand passen könnte. Auch in der **Mietkonto**-Übersicht (einschließlich **Miete ist da**) und in den Hinweisen weist mietkartei mit **Zahlung prüfen** auf passende offene Eingänge hin, damit du keine Zahlung doppelt buchst oder vorschnell mahnst. Fehlen Bankdaten oder haben die genutzten Konten den erwarteten Zahlungstag noch nicht erreicht, zeigt mietkartei einen Hinweis. Prüfe dann unter **Bank**, ob du noch Umsätze importieren oder abrufen musst. Ohne Bankverbindung zählen wie bisher die von Hand gebuchten Zahlungen.

Die Suche beginnt 31 Tage vor der Fälligkeit des ältesten offenen Postens (bzw. vor heute bei noch nicht fälliger Miete) und reicht bis heute. Sie berücksichtigt Zuordnungsregeln, bekannte IBANs, Mieternamen und Einheiten. Gibt es keinen Zuordnungsvorschlag, kann im Mietvertrag auch der genaue Betrag eines offenen Postens oder des gesamten Rückstands ein Hinweis sein. Zwei gleich hohe Eingänge bleiben einzeln sichtbar.

Hast du zum Beispiel 1.040 € auf Wohnung und Garage aufgeteilt, kann die nächste Überweisung über 1.040 € von derselben IBAN bei beiden Verträgen erscheinen. Prüfe unter **Bank**, ob du den Betrag wieder aufteilen musst, auch wenn dort nur ein Vertrag vorausgewählt ist.

- **Die Zahlung gehört zum Vertrag.** Öffne den Umsatz mit **Prüfen und zuordnen** und bestätige die Zuordnung unter **Bank**. Von 990 € Rückstand bleiben nach einer Zahlung von 600 € noch 390 € offen. Ist alles bezahlt, entfällt das Schreiben. Hebst du die Zuordnung auf, prüft mietkartei den Eingang wieder.
- **Die offenen Treffer betreffen etwas anderes.** Begründe kurz, warum du das Schreiben trotzdem erstellst. Die Begründung steht nur im internen Protokoll. Die Umsätze bleiben für die nächste Prüfung offen.

Beim Erstellen prüft mietkartei die Eingänge erneut. Ist inzwischen eine passende Zahlung hinzugekommen, siehst du sie vor dem Speichern. Das gilt auch für eine letzte Mahnung. Rückdatierte Schreiben lehnt mietkartei ab, wenn sich der damalige Rückstand inzwischen verringert hat.

### Schon von Hand erfasst?

Hast du eine Zahlung schon von Hand erfasst, etwa als Ausgabe oder beim Beleg mit **Bezahlt am**, und importierst danach den Kontoauszug, zeigt der Umsatz oben **Schon von Hand erfasst?** mit den Ausgaben gleichen Betrags aus 45 Tagen um das Buchungsdatum. Mit **Verbinden** gilt der Umsatz als zugeordnet, und die Ausgabe übernimmt das Buchungsdatum der Bank; ihr Beleg, Dienstleister und ihre Dateien bleiben. So zählt das Geld nur einmal. Eine bestätigte Regel bucht einen solchen Umsatz beim Import nicht selbst, die Vorschau sagt dazu „Schon von Hand erfasst“. Hebst du die Zuordnung später auf, bleibt die von Hand erfasste Ausgabe stehen.

## 5. Auf Gegenkonten buchen

Unter **Bank → Mehr** findest du **Gegenkonten** und **DATEV**. Beide Reiter erscheinen direkt unter **Bank**, sobald du ein Gegenkonto anlegst, bei einer Bankverbindung die Kontonummer in der Buchhaltung einträgst oder die DATEV-Nummern speicherst.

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

Wenn du eine Ausgabe aufteilst, gilt deine Auswahl unter **Betrifft** für alle Teile. Wählst du **Gesamter Bestand**, bleibt die Ausgabe auch dann beim gesamten Bestand, wenn ein Gegenkonto ein Objekt vorgibt. Gehören die Gegenkonten zu verschiedenen Objekten, musst du ein gemeinsames Objekt oder eine Einheit wählen. Bezahlst du einen Beleg, gehört die Ausgabe zum Objekt des Belegs.

Für manuelle Zuordnungen und Bankregeln gilt die freigegebene Miethöhe des zugeordneten Monats, sonst die des Buchungsmonats. Steigt zum Januar die Vorauszahlung von 200 € auf 300 € bei 600 € Kaltmiete, wird die vorab gezahlte Januarmiete in 600 € und 300 € geteilt. Die Bankbuchung behält ihr Dezemberdatum. Prüfe die steuerliche Zuordnung in der [Steuerübersicht](steuer.md).

Neben jedem Gegenkonto steht, was im gewählten Jahr darauf gebucht wurde, und darunter die Summe der Buchungen ohne Gegenkonto. So gleichst du vor dem DATEV-Export mit deinem Steuerberater ab.

## 6. Regeln anlegen

Unter **Bank → Regeln** legst du fest, dass ein Umsatz, dessen Text etwas Bestimmtes enthält, zu einem Mietvertrag oder einem Gegenkonto gehört, etwa „Miete Gartenweg 3 links“ oder „IBAN der Stadtwerke → 4403 Stadtwerke Wasser/Müll“. Jede Regel hat einen Namen, damit du in der Liste siehst, wofür sie ist. Bestätigte Regeln buchen beim nächsten Import automatisch, unbestätigte machen nur einen Vorschlag. Eine Regel auf einen Mietvertrag bucht nur eingehende Zahlungen. Bei einer Regel auf ein Gegenkonto wählst du die **Richtung**: Eingänge und Ausgänge, nur Eingänge oder nur Ausgänge. Zahlst du einem Mieter Geld, etwa für die Hausordnung, bucht eine Regel mit seiner IBAN und **nur Ausgänge** diese Zahlungen, ohne seine Miete zu berühren.

Buchst du einen Umsatz auf ein Gegenkonto, merkt sich mietkartei den Absender genauso wie bei Mieten, und zwar für die Richtung dieses Umsatzes. Zahlt derselbe Absender später auf ein anderes Konto, etwa die Stadtkasse einmal Grundsteuer und einmal Müll, wird die Regel wieder zum Vorschlag. Ausgaben ohne Gegenkonto bucht mietkartei nie automatisch.

## 7. Als DATEV-Buchungsstapel ausgeben

Unter **Bank → DATEV** (anfangs unter **Mehr**) trägst du einmal die Beraternummer und die Mandantennummer ein, die dir dein Steuerberater nennt. Dann wählst du den Zeitraum, standardmäßig das Vorjahr, und klickst **Buchungsstapel herunterladen**. Die Datei im DATEV-Format liest dein Steuerberater in DATEV ein.

Jeder zugeordnete Umsatz wird eine Buchung von der Kontonummer der Bankverbindung auf das Gegenkonto, etwa 1200 an 8005. Eine Miete, die mietkartei in Kaltmiete und Vorauszahlungen aufgeteilt hat, ergibt zwei Buchungen. Fehlt der Bankverbindung oder dem Gegenkonto die Nummer, oder ist ein Umsatz ohne Gegenkonto gebucht, kommt er nicht in die Datei. Die Seite listet solche Umsätze mit dem Grund auf, damit du die Nummer ergänzen kannst. Ein Stapel umfasst höchstens ein Kalenderjahr, weil DATEV je Stapel nur ein Wirtschaftsjahr annimmt.

Für die Jahresübergabe öffnest du als Kontoinhaber **Steuerberaterpaket prüfen**. Das [Steuerberaterpaket für alle Objekte](steuer.md#steuerberaterpaket-fur-alle-objekte) enthält zusätzlich die passenden Belegdateien, das Belegjournal, die Steuerübersichten und eine Liste offener Punkte. Stimmen die Teilbeträge einer Buchung nicht mit dem Umsatz überein, bleibt der Umsatz in beiden Exporten aus dem Stapel.

Kontrolliere vor dem Jahresabschluss **Nicht im Stapel**. Bereits früher importierte Mieten ohne Gegenkonto bleiben unverändert. Öffne den jeweiligen Umsatz, prüfe die Konten und ordne ihn bei Bedarf erneut zu. Stimme schon übernommene Buchungen vorher mit der Buchhaltung ab, damit keine Doppelbuchungen entstehen.

## Bankabruf statt Datei

Wo der Bankabruf eingerichtet ist, musst du keine Kontoauszüge mehr herunterladen. Unter **Bank → Konten** klickst du beim Konto auf **Einrichten**, wählst bei Bedarf **Kontotyp** (**Privatkonto** oder **Geschäftskonto**) und **Land** (unterstützte Länder des Europäischen Wirtschaftsraums, vorbelegt anhand der IBAN, sonst Deutschland) und klickst **Banken anzeigen**. Danach wählst du deine Bank und gibst den Zugriff dort frei, mit derselben Anmeldung und TAN wie im Online-Banking. Den Abruf übernimmt der lizenzierte Kontoinformationsdienst [Enable Banking](https://enablebanking.com). mietkartei liest nur die gebuchten Umsätze, Überweisungen sind damit nicht möglich.

Gibt deine Bank in derselben Freigabe mehrere deiner Konten frei und aktivierst du die Option **Weitere Konten derselben Bank mit passender IBAN automatisch mitverknüpfen**, verknüpft mietkartei auch diese bestehenden Bankverbindungen in einem Schritt, sofern dort noch kein aktiver Abruf läuft oder dieselbe Bank erneuert wird.

Danach holt mietkartei neue Umsätze, sobald du **Bank → Umsätze** öffnest, höchstens alle sechs Stunden. Bei interaktiven Abrufen durch den Kontoinhaber leitet mietkartei eine öffentliche IP-Adresse (und den Browser-User-Agent) weiter, um strenge PSD2-Tageslimits bei deutschen Banken zu schonen; lehnt eine Bank diese Header mit HTTP 422 ab, wird der Abruf einmal ohne sie wiederholt. Für einen sofortigen Abruf öffnest du unter **Bank → Konten** den Status **Aktiv bis …** oder **Abruf fehlgeschlagen** und klickst auf **Jetzt abrufen**. Beim ersten Abruf kommen die letzten 90 Tage. Die Umsätze durchlaufen denselben Import wie eine Datei: Duplikate werden übersprungen, und bestätigte Regeln ordnen gleich zu.

Die Freigabe gilt je nach Bank 90 bis 180 Tage, danach erneuerst du sie mit **Erneuern**. Abruffehler erscheinen sofort unter **Bank → Konten**. Läuft eine Freigabe in den nächsten 14 Tagen ab, ist sie abgelaufen oder schlägt der Abruf seit mindestens 24 Stunden fehl, erinnert mietkartei den Kontoinhaber unter **Aufgaben**, **Fristen** und – bei eingeschalteten Benachrichtigungen – per Hinweis (7 Tage und 3 Tage vor Ablauf, bei Ablauf sowie bei anhaltenden Abruffehlern) mit direktem Link zu **Bank → Konten**. Mitverwalter und Leser sehen diese Bankhinweise nicht. **Beenden** widerruft den Zugriff, die abgerufenen Umsätze bleiben. Gibt es für weitere Konten noch dieselbe aktive Freigabe, bleibt sie für die übrigen Konten bestehen.

Auf app.mietkartei.de gibt es den Bankabruf vorerst nicht für Abo-Konten, dort lädst du Kontoauszüge als Datei hoch. Wer mietkartei selbst betreibt, braucht dafür eine eigene Anwendung bei Enable Banking, siehe [Selbst hosten](../selbst-hosten.md).

## Automatischer Import aus MoneyMoney, Hibiscus oder FinTS

Wenn du deinen Kontoauszug lieber über ein lokales Banking-Programm wie **MoneyMoney**, **Hibiscus (Jameica)** oder ein eigenes **FinTS/HBCI**-Skript abholst, kannst du exportierte **camt.053**- (XML oder ZIP) oder CSV-Dateien automatisiert an die REST-API von mietkartei senden.

Dafür brauchst du als Kontoinhaber:

1. Unter **Einstellungen → KI-Assistenten** einen API-Schlüssel mit dem Profil **Lesen und Konto verwalten** (`manage`).
2. Die `id` der gewünschten Bankverbindung aus `GET /api/v1/bank-accounts`.
3. Einen Export deines Banking-Programms als **camt.053** (für MoneyMoney und Hibiscus dringend empfohlen) oder CSV (höchstens 2 MB und 10.000 Zeilen).

!!! tip "CSV-Exporte aus MoneyMoney und Hibiscus"

    Nutze möglichst **camt.053 (XML)**, da dieses Format ohne Spaltenzuordnung auskommt. Bei generischen CSV-Exporten aus MoneyMoney oder Hibiscus meldet die Vorschau sonst `mappingError`; dann musst du beim Vorschau- und Import-Aufruf die Spaltennamen explizit mit `--form-string` angeben (etwa `--form-string "bookingDate=…" --form-string "amount=…" --form-string "counterpartIban=…"`).

Der Import läuft in zwei Schritten, genau wie in der Oberfläche und beim [MCP-Import](ki-assistenten.md#kontoauszuge-prufen-und-importieren): Zuerst lädst du die Datei an `POST /api/v1/bank-accounts/{id}/imports/preview` hoch und erhältst eine `previewVersion` sowie die Zählwerte (`new`, `rules`, `duplicates`, `invalid`). Gibt es neue Umsätze (`new + rules > 0`), bestätigst du den Import mit derselben Datei, derselben `previewVersion` und `confirm=true` an `POST /api/v1/bank-accounts/{id}/imports`. Weil mietkartei jeden Umsatz anhand eines Fingerabdrucks wiedererkennt, kannst du denselben oder einen überlappenden Export beliebig oft schicken – Duplikate werden übersprungen.

Das folgende Beispielskript braucht `curl` und `jq`, liest `MIETKARTEI_KEY` aus der Umgebung (übergibt ihn per `curl -K -` über stdin, damit er nicht in `ps aux` auftaucht; alternativ in einer Datei mit `chmod 600`), kopiert Dateien mit Kommas oder Semikolons im Namen sicher in einen temporären Ordner, prüft HTTP-Status je Datei und meldet ungültige Zeilen (`invalid > 0`):

```sh
#!/bin/sh
set -eu
MIETKARTEI="${MIETKARTEI:-https://app.mietkartei.de}"
: "${MIETKARTEI_KEY:?MIETKARTEI_KEY muss gesetzt sein (Einstellungen → KI-Assistenten, Profil manage)}"
: "${BANK_ACCOUNT_ID:?BANK_ACCOUNT_ID muss gesetzt sein (id aus GET /api/v1/bank-accounts)}"
EXPORT_DIR="${EXPORT_DIR:-/pfad/zu/exporten}"

TMP_DIR=$(mktemp -d)
RESP=$(mktemp)
trap 'rm -rf "$TMP_DIR" "$RESP"' EXIT

curl_auth() {
  printf 'header = "Authorization: Bearer %s"\n' "$MIETKARTEI_KEY" | curl -sS -K - "$@"
}

for file in "$EXPORT_DIR"/*; do
  [ -f "$file" ] || continue
  lower=$(printf '%s' "$file" | tr '[:upper:]' '[:lower:]')
  case "$lower" in
    *.xml) ext=xml ;;
    *.zip) ext=zip ;;
    *.csv) ext=csv ;;
    *) continue ;;
  esac

  # Sicherer Dateiname ohne Kommas oder Semikolons für curl -F.
  staged="$TMP_DIR/export.$ext"
  cp -- "$file" "$staged"

  code=$(curl_auth -o "$RESP" -w '%{http_code}' \
    --form "file=@$staged" \
    "$MIETKARTEI/api/v1/bank-accounts/$BANK_ACCOUNT_ID/imports/preview") || {
    echo "$file: Vorschau fehlgeschlagen (Netzwerkfehler), übersprungen." >&2
    continue
  }
  if [ "$code" != 200 ]; then
    echo "$file: Vorschau abgelehnt (HTTP $code), übersprungen." >&2
    continue
  fi

  mapping_error=$(jq -r '.data.mappingError // empty' "$RESP")
  if [ -n "$mapping_error" ]; then
    echo "$file: Spaltenzuordnung fehlt ($mapping_error), übersprungen." >&2
    continue
  fi

  invalid=$(jq -r '.data.counts.invalid // 0' "$RESP")
  if [ "$invalid" -gt 0 ]; then
    echo "$file: Hinweis – $invalid ungültige Zeile(n) werden übersprungen." >&2
  fi

  pending=$(jq -r '(.data.counts.new // 0) + (.data.counts.rules // 0)' "$RESP")
  if [ "$pending" -eq 0 ]; then
    echo "$file: keine neuen Umsätze."
    continue
  fi

  version=$(jq -r '.data.previewVersion' "$RESP")
  code=$(curl_auth -o "$RESP" -w '%{http_code}' \
    --form "file=@$staged" \
    --form-string "previewVersion=$version" \
    --form-string "confirm=true" \
    "$MIETKARTEI/api/v1/bank-accounts/$BANK_ACCOUNT_ID/imports") || {
    echo "$file: Import fehlgeschlagen (Netzwerkfehler), übersprungen." >&2
    continue
  }
  if [ "$code" != 200 ]; then
    echo "$file: Import abgelehnt (HTTP $code), übersprungen." >&2
    continue
  fi
  echo "$file: $pending neue Umsätze importiert."
done
```

Auf macOS kannst du das Skript etwa nach einem MoneyMoney-Export per `launchd` oder Automator aufrufen, unter Linux neben Hibiscus/FinTS als Cron-Job oder systemd-Timer.

## Weiter

Was die gebuchten Zahlungen im Mietkonto bewirken und wie die Vorauszahlungen in die Abrechnung kommen, steht unter [Nebenkostenabrechnung](nebenkostenabrechnung.md).
