# In 90 Tagen vom Kontoauszug zur Probeabrechnung

**Vorschlag für einen Pilotbetrieb mit privaten Vermietern von 3 bis 30 Einheiten.** Die Zeiträume sind Ziele für die Planung. Entscheidend für den nächsten Schritt sind die Abnahmekriterien. Der Pilot soll zeigen, ob ein Vermieter ein Objekt vom Eingang der Unterlagen bis zum erklärbaren Mietergebnis ohne begleitende Tabelle verwalten kann.

## Was schon da ist

Stand [v0.16.0](../CHANGELOG.md). Diese Bausteine bestimmen die Reihenfolge.

| Bereits nutzbar | Was im Pilot dazukommt |
| --- | --- |
| [Bank](../docs/anleitungen/kontoauszuege-importieren.md) mit Dateieinlesung, Regeln, Aufteilung auf zwei Verträge und Aufheben einer Zuordnung | Ungebuchte Eingänge vor dem Schreiben erkennen. Mehrere Zuordnungen zunächst als Vorschau prüfen. |
| [Hausgeld und WEG-Belege](../docs/anleitungen/eigentumswohnung.md) mit Gesamtkosten, Verteilerschlüssel, Wohnungsanteil und Abgleich | Das PDF befüllt einen prüfbaren Entwurf für diese vorhandenen Felder. |
| [Belege, Zahlungen und fehlende Jahresrechnungen](../app/src/lib/server/operating-costs/cost-item-payments.ts) sowie [Vorschläge im Bankabgleich](../app/src/lib/server/bank/cost-item-suggestions.ts) | Rechnungsdaten einmal einlesen und mit den vorhandenen Ausgaben verbinden. |
| [Abrechnungsentwurf](../app/src/lib/domain/statement.ts) und [Prognose aus früheren Daten](../app/src/lib/domain/forecast.ts) | Ein laufender Stand je Objekt mit prüfbaren Annahmen und konkreten nächsten Schritten. |

[Gebäude-AfA](../docs/anleitungen/steuer.md), DATEV-Buchungsstapel und § 35a EStG sind vorhanden. Ein Jahrespaket mit verknüpften Belegbildern und die Übernahme durch eine Kanzlei bleiben eigene Vorhaben.

## Tag 1–14 · Fehlmahnungen vermeiden und Beispiele prüfen

**Abnahmetest für das Mietkonto.** Demodaten mit Stichtag 24.12.2026 verwenden. Die Beträge gelten für diesen Stichtag, da die Demo ihre Buchungen relativ zum Tagesdatum anlegt.

1. Vier Verträge zeigen zusammen 4.635,55 € fällige Rückstände. Für zwei davon liegen offene Eingänge über 990,00 € und 970,61 € vor. Ein Hinweis führt jeweils zum Umsatz. Vor der Zuordnung bleiben die gebuchten Beträge unverändert.
2. Erinnerung und beide Mahnstufen auch bei bereits geöffnetem Formular prüfen. Eine erkannte offene Zahlung muss vor dem Schreiben geklärt werden. Nach einer Teilzahlung darf nur der Rest im Schreiben erscheinen.
3. Beide Eingänge zuordnen. Zwei Verträge mit zusammen 3.008,65 € bleiben offen. Die Zahlung über 990,00 € übersteigt den fälligen Teil dieses Vertrags. Daher die Summe je Vertrag neu berechnen.
4. Die vorzeitige Auszahlung von 6,54 € dem Mietkonto mit dem entsprechenden Abrechnungsguthaben zuordnen. Gesamtsaldo, Rückstand und Zinsen dieses Vertrags betragen jeweils 0,00 €. Kein neues Schreiben. Nach Aufheben der Zuordnung ist das Guthaben wieder offen.
5. Gegenproben mit identischem Betrag eines anderen Vertrags, stornierter Gutschrift, zweiter Auszahlung und unabhängigem Mietrückstand durchführen. Frühere Schreiben behalten ihren damaligen Inhalt.

**Bankabruf vorbereiten.** Der [vorhandene Abruf](../app/src/lib/server/bank/sync.ts) läuft beim Öffnen der Umsätze oder auf Anforderung. Vor einer Ausweitung auf gehostete Konten die Freigabe des Anbieters, die Einwilligung und den Widerruf je Verbindung klären. Der Dateiupload bleibt nutzbar. Einen geplanten Abruf zunächst mit Testzugängen prüfen. Zweifacher Abruf mit überlappenden Tagen darf nichts verdoppeln. Ein abgelaufener Zugang muss sichtbar sein. Ein fehlgeschlagener Abruf darf keine neue Datenaktualität vortäuschen.

Für die erste Stapelvorschau je Umsatz Betrag, Grund, betroffene Verträge und Saldo vor und nach Zuordnung zeigen. Bei mehrdeutigem Namen, gemeinsam genutzter IBAN oder Sammelzahlung nichts automatisch verteilen. Nur unveränderte offene Umsätze übernehmen. Rücknahme darf vorher manuell erfasste Buchungen nicht löschen. Testfall mit 1.050 € für Wohnung und Stellplatz auf 990 € und 60 € aufteilen, erneut bestätigen und wieder aufheben.

**Beispielsammlung.** Vor dem PDF-Import je ein freigegebenes, vollständig anonymisiertes Beispiel für verschiedene Verwalterlayouts, eine Korrektur und einen Scan beschaffen. Je Beispiel Einheit, Zeitraum, Seiten, Sollwerte und Sonderfälle getrennt erfassen. Mindestens ein Layout erst für die Abnahme verwenden. Originale, personenbezogene Daten und echte Abrechnungen gehören weder in dieses öffentliche Repository noch in Issues oder Testprotokolle. Auch Textschichten, Anhänge, QR-Codes, Dateinamen und Metadaten kontrollieren. Für die automatisierten Tests dienen nachgebaute Unterlagen mit fiktiven Werten.

## Tag 15–45 · Eine Hausgeldabrechnung übernehmen

**Tag 15–24.** Unter **Objekt → Hausgeld** ein Text-PDF auswählen. Wohnung und Zeitraum bestätigen lassen. Bei mehreren Wohnungen keine vermischen. Die [Dokumentenablage](../app/src/lib/server/documents.ts) für das Original nutzen. Für jede vorgeschlagene Zahl Seite, Originalausschnitt, Spalte und ausgelesenen Wert festhalten. Kann die Software die Zahl nicht zuordnen, bleibt das Feld offen. Bei reinen Scans zunächst manuelle Eingabe anbieten.

**Tag 25–35.** In der Prüfung stehen Original und bearbeitbare Position nebeneinander, mobil nacheinander. Gesamtkosten, Schlüssel, Wohnungsanteil und Summenzeilen unterscheiden. Die Einstufung des Verwalters ist ein Vorschlag. Mietvertrag, Zeitraum und tatsächlich schon erfasste Kosten prüfen. Verwaltung, Instandhaltung und Rücklagen getrennt halten. Für § 35a nur ausgewiesene Arbeitskosten übernehmen. Heizkosten mit einer separaten Messdienstabrechnung abgleichen.

**Tag 36–45.** Erst nach Bestätigung Hausgeldwerte und ausgewählte Belege gemeinsam speichern. Dabei den [bestehenden Abgleich](../app/src/lib/domain/association.ts) verwenden. Ein Abbruch hinterlässt keine Buchungen. Wiederholte Bestätigung erzeugt keine weiteren Belege. Eine geänderte Datei für dieselbe Wohnung und Periode führt zum Vergleich mit der Vorfassung. Bereits freigegebene Abrechnungen bleiben unverändert.

### Fiktiver Prüffall für die Abnahme

Die Einzelabrechnung betrifft eine ganzjährig vermietete Wohnung. Alle Beträge in der letzten Spalte beziehen sich auf die Wohnung. Die Seitenangaben sind Vorgaben für ein Testdokument.

| Seite | Position | Prüfentscheidung | Anteil |
| --- | --- | --- | ---: |
| 2 | Gebäudeversicherung | 4.200 € × 85 / 1.000 MEA | 357 € |
| 2 | Hausreinigung | 5.040 € × 1 / 12 Einheiten, davon 300 € Arbeitskosten laut Seite 5 | 420 € |
| 3 | Verwaltervergütung | Vermieterkosten | 360 € |
| 3 | Zuführung zur Erhaltungsrücklage | Gesondert ausweisen | 900 € |
| 4 | Heizung | Bereits beim Messdienst erfasst, nur einmal zählen | 1.240 € |

- **Erwartetes Ergebnis im Hausgeldabgleich** sind 2.017 € umlagefähige Kosten laut WEG, 360 € nicht umlagefähige Kosten und 900 € Rücklagenzuführung. Zusammen ergeben sie 3.277 €. Bei 3.200 € Soll-Hausgeld beträgt die Abrechnungsspitze 77 €. Wurden tatsächlich 3.100 € gezahlt, sind 100 € Hausgeld offen und insgesamt 177 € an die WEG zu zahlen.
- **Erwartete Übernahme** sind zwei neue Belege über zusammen 777 € und die Verbindung zur bereits erfassten Heizung. Fehlt dieser Nachweis, bleiben 1.240 € zu klären. Die 177 € sind keine Forderung an den Mieter.
- **Fehlerproben** sind ein vertauschter Gesamt- und Einzelbetrag, eine wiederholte Zwischensumme, ein abgeschnittenes Minuszeichen, ein fremdes Wirtschaftsjahr und ein zweiter Import derselben Datei. Ungeklärte Positionen müssen auffindbar bleiben. Keine Schätzung darf unbemerkt zu einem gebuchten Wert werden.

## Tag 46–70 · Belege und Bankumsätze zusammenführen

1. Strukturierte Rechnungsdaten aus XRechnung und ZUGFeRD zuerst lesen. Widersprüche zwischen XML und sichtbarer Rechnung markieren. Den PDF-Prüfdialog aus dem WEG-Import wiederverwenden. OCR für Bilder und Scans erst mit überprüfbaren Fundstellen ergänzen. Keine stillschweigende Weitergabe an Dritte.
2. Lieferant, Rechnungsnummer, Betrag, Objekt, Leistungszeitraum und Kostenart vorschlagen. Identische Dateien erkennen und bei abweichenden Dateien mit gleichen Rechnungsdaten warnen. Eine Korrektur muss als solche erkennbar bleiben.
3. Vorhandene Ausgaben zuerst zum Verbinden anbieten. Eine Rechnung kann mehrere Zahlungen haben. Leistungszeitraum und Zahlungsdatum getrennt halten.

**Abnahme.** Eine Gasrechnung über 1.350 € steht zwölf Abschlägen zu je 100 € und einer Nachzahlung von 150 € gegenüber. Vor der letzten Buchung sind 150 € offen, danach 0 €. Die Abrechnung enthält einmal 1.350 €. Erneuter Import, ein bereits von Hand gebuchter Abschlag und das Lösen einer Verbindung erzeugen keine zusätzliche Ausgabe.

## Tag 71–90 · Ein Objekt ohne Nebenrechnung abrechnen

Ein Objekt mit Vorjahr, mehreren Einheiten, einem Mieterwechsel und einer eigenen, fehlenden Jahresrechnung auswählen. Zuerst ein abgeschlossenes Jahr mit bekannten Ergebnissen nachspielen. Dann den laufenden Zeitraum bis zum Stichtag prüfen.

- Der Vermieter sieht pro Objekt und Jahr, welche Kosten belegt sind, wo eine Rechnung fehlt, welche Ablesung aussteht und welche Vorauszahlungen noch zu klären sind. Jeder Hinweis führt direkt zur Eingabe.
- Pro Vertrag gebuchte Werte, Hochrechnung und Datenlücken trennen. Prognosen mit Stichtag, Quelle und Annahmen kennzeichnen. Ohne belastbare Basis bleibt der Betrag offen. Die Vorschau erzeugt weder Forderungen noch Schreiben.
- Beispiel für einen einzelnen Vertrag bei vollständig bestätigter Zuordnung und ohne weitere Abzüge oder Kosten. 2.017 € Kostenanteil abzüglich 1.920 € anrechenbarer Vorauszahlungen ergeben 97 € Nachzahlung. Ändert sich der Kostenanteil um 10 €, muss sich das Ergebnis nachvollziehbar um genau 10 € ändern.

**Entscheidung an Tag 90.** Den Pilot erst ausweiten, wenn sich das abgeschlossene Jahr je Vertrag centgenau reproduzieren lässt, alle übernommenen Werte bis zum Ursprung verfolgbar sind und keine doppelte Buchung auftritt. Im zweiten Durchlauf Bearbeitungszeit, manuelle Korrekturen und jede außerhalb der App benötigte Rechnung protokollieren. Die nächste Priorität ergibt sich aus den verbliebenen Arbeitsschritten. Wenn Messdienstabrechnungen oder eigene Heizungsanlagen die Fertigstellung verhindern, diese Fälle vor weiteren Importformaten bearbeiten.
