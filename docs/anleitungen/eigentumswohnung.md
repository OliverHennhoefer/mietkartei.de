---
title: Eigentumswohnung vermieten
description: "Eine vermietete Eigentumswohnung in einer WEG in mietkartei abbilden: Verwalter und Miteigentumsanteile erfassen und die Kosten aus der Hausgeldabrechnung so übernehmen, dass der Mieter sie nachrechnen kann."
---

# Eigentumswohnung vermieten

Bei einer Eigentumswohnung bekommst du die Rechnungen des Hauses nicht selbst. Der Verwalter der Wohnungseigentümergemeinschaft (WEG) verteilt sie und schickt dir einmal im Jahr die Hausgeldabrechnung. Daraus übernimmst du die umlagefähigen Kosten in die Nebenkostenabrechnung deines Mieters.

Der Mieter muss dabei sehen können, wie sein Anteil zustande kommt: die Gesamtkosten der Anlage, den Schlüssel und den Anteil der Wohnung daran (§ 556a Abs. 3 BGB). Nur „72,3 m² von 72,3 m²“ reicht dafür nicht. mietkartei druckt deshalb zu jeder Kostenart aus der Hausgeldabrechnung eine Zeile wie „Gesamt 4.200,00 € · MEA 85 von 1.000 · Anteil 357,00 €“.

## 1. Wohnung als Objekt anlegen

Unter **Objekte → Objekt anlegen** wählst du als Art **Eigentumswohnung in einer WEG**. Dann kommt der Abschnitt **Wohnungseigentümergemeinschaft (WEG)** mit drei Feldern dazu:

- **Verwalter:** wer die WEG verwaltet und die Hausgeldabrechnung schickt.
- **MEA dieser Wohnung:** der Miteigentumsanteil deiner Wohnung laut Teilungserklärung. Steht dort „85/1.000“, ist das die erste Zahl, also 85.
- **MEA der ganzen WEG:** die zweite Zahl, die Summe der Anteile aller Wohnungen, meist 1000 oder 10000. Gib sie ohne Tausenderpunkt ein.

Unter den Feldern steht dann, wie viel Prozent der WEG deine Wohnung hält, bei 85/1.000 also 8,5 %.

Lege danach die Wohnung als Einheit an, mit Wohnfläche. Gehört ein Stellplatz dazu, legst du ihn als zweite Einheit an.

## 2. Kosten aus der Hausgeldabrechnung erfassen

### WEG-Abrechnung aus einer PDF übernehmen

Öffne die Eigentumswohnung unter **Objekte → Hausgeld → WEG-Abrechnung importieren**. Wähle die Einzelabrechnung als PDF mit auswählbarem Text (bis 10 MB und 100 Seiten). Bei einem Scan brauchst du vorher eine Texterkennung. Bis zur Bestätigung liest dein Browser die Datei lokal.

1. Enthält die PDF weitere Wohnungen oder lange Anhänge, grenze den Seitenbereich ein und wähle **Seiten auswerten**. Das setzt die bisherigen Eingaben zurück. Pro Import kannst du bis zu 200 Positionen prüfen.
2. Prüfe das Wirtschaftsjahr und klicke bei jeder Position auf die Seitenzahl. Die markierte Zeile zeigt die Fundstelle im Original. Als Wohnungsanteil schlägt mietkartei den letzten erkannten Eurobetrag der Zeile vor. Steht dort etwa der Vorjahreswert, korrigiere den Betrag.
3. Prüfe die **Zuordnung**. Die Verwaltervergütung gehört zu den Vermieterkosten. Zuführungen zur Rücklage und Entnahmen erfasst du getrennt. Kontrollsummen dienen nur zum Vergleich. Unklare oder wiederholte Zeilen kannst du auslassen und fehlende Positionen ergänzen.
4. Setze **Beleg anlegen** bei jeder Position, die du laut Mietvertrag umlegen darfst und noch nicht als Beleg erfasst hast. Prüfe Gesamtkosten und Verteilerschlüssel der WEG sowie den Umlageschlüssel für die Mieter. Gleiche Heizkosten mit dem Messdienst ab. Bei der Hausreinigung kannst du die ausgewiesenen Arbeitskosten für § 35a EStG ergänzen.
5. Vergleiche die Summen und die Abrechnungsspitze mit dem Original. Ein Guthaben bekommt ein Minuszeichen. Bestätige deine Prüfung und wähle **Abrechnung übernehmen**.

Die vollständige PDF wird einmal am Objekt abgelegt. Unter **Hausgeld** findest du die beim Import bestätigten Positionen mit Seitenzahlen und den Links zu den angelegten Belegen. Das Original bleibt privat. Der Import bucht keine Hausgeldzahlung. Wenn du später eine Summe in der Hausgeldabrechnung änderst, korrigiere den zugehörigen Beleg bei Bedarf separat.

### Belege von Hand erfassen

Eine fehlende umlagefähige Position kannst du unter **Betriebskosten → Belege → Beleg erfassen** ergänzen. Übernimm dafür die Angaben aus der Hausgeldabrechnung.

- **Betrag:** der Anteil deiner Wohnung laut Hausgeldabrechnung, zum Beispiel 357,00 €.
- **Gesamtkosten der WEG:** die Kosten der ganzen Anlage, zum Beispiel 4.200,00 €.
- **Schlüssel der WEG**, **Summe des Schlüssels** und **Anteil der Wohnung:** so, wie der Verwalter verteilt hat. mietkartei schlägt dafür die Miteigentumsanteile des Objekts vor. Verteilt der Verwalter eine Position anders, etwa nach Wohnfläche oder nach Einheiten, trägst du diesen Schlüssel mit seinen Zahlen ein.

Unter dem Anteil zeigt das Formular, welcher Betrag sich aus dem Schlüssel ergibt. Weicht dein Betrag um mehr als einen Euro davon ab, weist dich auch der Entwurf der Abrechnung darauf hin. Oft steckt dahinter ein Tippfehler oder eine Position, die der Verwalter anders verteilt hat.

Kosten, die du selbst bezahlst, erfasst du wie bei einem eigenen Haus ohne die Felder der WEG, etwa die Grundsteuer, die die Gemeinde dir direkt schickt.

Nicht umlagefähige Positionen der Hausgeldabrechnung, etwa die Verwaltervergütung, die Instandhaltung oder die Zuführung zur Erhaltungsrücklage, gehören nicht in die Nebenkostenabrechnung.

## 3. Abrechnung erstellen

Nach dem Import kommst du über **Nebenkostenabrechnung vorbereiten** zum Entwurf, sobald WEG-Belege für das Objekt vorliegen. Objekt und Zeitraum sind vorausgewählt. Prüfe, ob alle umlagefähigen Kosten erfasst sind und der Zeitraum zum Mietvertrag passt.

Den Entwurf erstellst du wie bei jedem Objekt, siehe [Nebenkostenabrechnung](nebenkostenabrechnung.md). In der Kostenaufstellung stehen bei den Positionen aus der Hausgeldabrechnung die Gesamtkosten der WEG, der Schlüssel des Verwalters und der Anteil deiner Wohnung. Hat das Objekt mehrere Einheiten, etwa Wohnung und Stellplatz, folgt dahinter, wie der Anteil auf die Einheiten verteilt ist.

## 4. Hausgeldabrechnung abgleichen

Bei einer Eigentumswohnung hat das Objekt den Reiter **Hausgeld**. Dort erfasst du je Wirtschaftsjahr die Summen der Hausgeldabrechnung, jeweils mit dem Anteil deiner Wohnung:

- umlagefähige Kosten,
- nicht umlagefähige Kosten,
- Zuführung zur Erhaltungsrücklage,
- Hausgeld laut Wirtschaftsplan, also die Vorauszahlungen, die du im Jahr zahlen solltest,
- auf Wunsch die Entnahme aus der Erhaltungsrücklage, also was der Verwalter im Jahr aus der Rücklage für Reparaturen ausgegeben hat,
- auf Wunsch das Ergebnis laut Verwalter, als Nachzahlung oder Guthaben.

Das monatliche Hausgeld erfasst du als Ausgabe mit der Kategorie **Hausgeld (WEG)**, von Hand oder aus deinen [Kontoauszügen](kontoauszuege-importieren.md). mietkartei gleicht dann drei Dinge ab:

- **Ergebnis:** Stimmt das Ergebnis des Verwalters mit Kosten minus Hausgeld laut Wirtschaftsplan überein?
- **Hausgeld:** Hast du so viel gezahlt, wie der Wirtschaftsplan vorsieht? Fehlt etwas, zeigt mietkartei den Rückstand. Unter **Mit dem gezahlten Hausgeld** steht, was du nach deinen tatsächlichen Zahlungen noch zahlst oder zurückbekommst.
- **Belege:** Sind die umlagefähigen Kosten vollständig als Belege mit den Zahlen der WEG erfasst? Fehlt ein Teil, fehlt er auch in der Nebenkostenabrechnung deines Mieters.

Die Zuführung zur Erhaltungsrücklage zählt bei der Steuer erst, wenn der Verwalter das Geld für eine Maßnahme ausgibt. mietkartei führt sie deshalb getrennt: Die [Steuerübersicht](steuer.md) zieht das gezahlte Hausgeld ohne die Zuführung ab und dafür die Entnahme aus der Rücklage.

Eine Sonderumlage buchst du als Ausgabe mit der Kategorie **Sonderumlage für Erhaltung (WEG)**, wenn die WEG damit gleich eine Reparatur bezahlt, oder **Sonderumlage in die Rücklage (WEG)**, wenn das Geld erst in die Rücklage geht. Dient sie einer Modernisierung, etwa einem neuen Aufzug, nimm **Modernisierung und Anschaffungen**.

## Über die Schnittstelle

KI-Assistenten und eigene Programme können solche Belege über die [Schnittstelle](ki-assistenten.md) anlegen. `create_cost_item` nimmt dafür `associationTotal`, `associationKey`, `associationKeyTotal` und `associationKeyShare` entgegen. `list_association_statements` liefert die Hausgeldabrechnungen mit dem Abgleich.
