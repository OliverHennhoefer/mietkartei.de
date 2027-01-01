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

Im Objekt findest du **Hausgeld** und **Steuer** direkt. Sobald die Wohnung vermietet ist, führt **Mietkonto** neben dem Mieternamen zu den Buchungen. Eigene Zähler für diese Wohnung legst du unter **Mehr → Zähler** an. Ab dem ersten Zähler erscheint der Reiter direkt am Objekt.

## 2. Kosten aus der Hausgeldabrechnung erfassen

### Schlüssel der WEG hinterlegen

Öffne im Objekt **Hausgeld → Schlüssel der WEG → Schlüssel anlegen**. Gib dem Schlüssel einen Namen und trage den Anteil deiner Wohnung, die Summe der Anlage und das erste gültige Jahr ein. Für „Rauchmelder“ könnten das 3 von 240 ab 2024 sein. Für „MEA“ stehen die Miteigentumsanteile aus dem Objekt schon zur Auswahl.

Ändert sich die Verteilung, wähle **Neue Fassung** und gib das neue Jahr ein, etwa 3 von 250 ab 2025. Für jeden Namen gilt die letzte Fassung, die beim Beginn des Belegzeitraums schon gültig war. Mit **Bearbeiten** kannst du eine Fassung korrigieren oder löschen. Gespeicherte Belege und freigegebene Abrechnungen bleiben dabei unverändert.

Am Beleg und beim PDF-Import kannst du unter **Vorlage der WEG** den passenden Schlüssel einsetzen. Für den abweichenden Schlüssel laut Mietvertrag gibt es dieselbe Auswahl. Prüfe jeweils Name, Anteil und Summe. Du kannst alle drei Angaben für diesen Beleg ändern oder von Hand eintragen. Erkannte Angaben aus der PDF bleiben stehen, bis du selbst eine Vorlage auswählst oder die Felder änderst.

### WEG-Abrechnung aus einer PDF übernehmen

Öffne die Eigentumswohnung unter **Objekte → Hausgeld → WEG-Abrechnung importieren**. Wähle die Einzelabrechnung als PDF mit auswählbarem Text (bis 10 MB und 100 Seiten). Bei einem Scan brauchst du vorher eine Texterkennung. Bis zur Bestätigung liest dein Browser die Datei lokal.

1. **Wohnung und Zeitraum prüfen.** Enthält die PDF mehrere Wohnungen oder Wirtschaftsjahre, zeigt mietkartei einen Warnhinweis. Grenze den Seitenbereich ein und wähle **Seiten auswerten** (das setzt deine bisherigen Eingaben zurück) oder prüfe Zeitraum und Positionen besonders sorgfältig. Vergleiche die Angaben immer selbst mit dem gewählten Objekt. Pro Import kannst du bis zu 200 Positionen prüfen.
2. **Wohnungsanteile vergleichen.** Klicke bei jeder Position auf die Seitenzahl. Die Vorschau markiert die Zeile im Original und hebt den erkannten Betrag im Text darüber hervor. Mit **Vergrößern** prüfst du Details. **Seitenbreite** zeigt wieder alle Spalten. Als Wohnungsanteil schlägt mietkartei den letzten erkannten Eurobetrag der Zeile vor. Steht dort etwa der Vorjahreswert, korrigiere den Betrag. Prüfe bei getrennter Angabe von Gesamtanteilen und Wohnungsanteilen auch die Reihenfolge der beiden Spalten.
3. **Kosten und Erträge zuordnen.** Die Verwaltervergütung gehört zu den Vermieterkosten. Zuführungen zur Rücklage und Entnahmen erfasst du getrennt. Für **Erträge** zählt nur die Gutschrift auf den Anteil deiner Wohnung. Kontrollsummen dienen nur zum Vergleich. Unklare oder wiederholte Zeilen kannst du auslassen und fehlende Positionen ergänzen.
4. **Belege auswählen.** Setze **Beleg anlegen** nur für Kosten, die du laut Mietvertrag umlegen darfst und noch nicht erfasst hast. Prüfe den Verteilerschlüssel der WEG und den Umlageschlüssel für die Mieter getrennt. Weicht ein Wohnungsanteil um mehr als einen Euro vom errechneten Schlüssel ab, weist dich mietkartei mit einer Warnung darauf hin. Für § 35a kannst du eindeutig zugeordnete Arbeitskosten auf ihrer eigenen Seite prüfen und per Klick einsetzen. Sie sind im Rechnungsbetrag bereits enthalten.
5. **Heizung abgleichen.** Ist die Heizung als umlagefähiger Beleg derselben Wohnung mit identischem Zeitraum und Betrag erfasst, kannst du den passenden Beleg des Messdienstes zuordnen. Er zählt einmal. Fehlt der Nachweis, lasse die Position ohne Beleg und prüfe sie separat – oder wähle ausdrücklich **Trotzdem neuen Beleg anlegen**, falls es sich um eine andere Position handelt.
6. **Summen bestätigen.** Trage ein Guthaben mit Minuszeichen ein. Ergänze fehlendes Soll-Hausgeld, ausdrücklich auch 0 €, falls keines fällig war. Bei mehr als einem Euro Differenz zu den Kontrollsummen oder zur Abrechnungsspitze korrigierst du die Werte vor der Übernahme. Prüfe mögliche Dubletten. Bestätige deine Prüfung und wähle **Abrechnung übernehmen**.

**Erträge prüfen.** Bei Waschmarkenverkäufen, Habenzinsen oder der Vermietung von Gemeinschaftseigentum prüfst du, ob der Verwalter den Betrag deiner Wohnung gutschreibt. Trage ihn dann unter **Erträge** positiv ein, auch wenn in der PDF ein Minus steht. Die Beträge mindern deinen Saldo gegenüber der WEG. Daraus entstehen keine Belege für deine Mieter.

- Sind die Erträge schon von den Kosten abgezogen oder bleiben Zinsen in der Rücklage, wähle **Auslassen**. Eine Erstattung zu einer bestimmten Rechnung bleibt bei der zugehörigen Kostenart.
- Stehen Einzelbeträge und eine Summe in der Abrechnung, ordne die Summe der **Kontrollsumme Erträge** zu. Steht dort nur die Summe, kannst du sie einmal als **Erträge** übernehmen.
- Vergleiche die Gesamtkosten vor und nach Abzug der Erträge mit der jeweils passenden Kontrollsumme. Bei 1.200 € Kosten, 100 € Erträgen und 1.150 € Soll-Hausgeld ergibt sich ein Guthaben von 50 €.

Den abweichenden Schlüssel laut Mietvertrag füllt mietkartei nur bei einem eindeutigen Vorjahresbeleg vor. Dafür müssen Objekt, Kostenart, Abrechnungskreis, Lieferant, Beschreibung und der um ein Jahr versetzte Zeitraum zusammenpassen. Prüfe, ob die Vereinbarung noch gilt. Bei einer anderen Position derselben Kostenart kannst du bei Bedarf selbst eine Vorlage auswählen.

**Beispiel.** Du übernimmst 357 € Gebäudeversicherung und 420 € Hausreinigung. Mit einem vorhandenen Heizkostenbeleg über 1.240 € sind die 2.017 € umlagefähigen Kosten abgedeckt. Bei 360 € Verwaltung, 900 € Rücklagenzuführung und 3.200 € Soll-Hausgeld beträgt die Abrechnungsspitze 77 €. Hast du 3.100 € gezahlt, ergibt sich für dich gegenüber der WEG eine Nachzahlung von 177 €. Den Saldo deines Mieters berechnet erst die Nebenkostenabrechnung.

Die vollständige PDF wird einmal am Objekt abgelegt. Unter **Hausgeld** findest du die bestätigten Positionen mit Seitenzahlen und den Links zu den Belegen. Das Original bleibt privat. Der Import bucht keine Hausgeldzahlung. Für bereits erfasste Zeiträume zeigt mietkartei die bisherigen Werte zum Vergleich. Korrigiere bei Bedarf die vorhandene Hausgeldabrechnung und betroffene Belege separat.

### Belege von Hand erfassen

Eine fehlende umlagefähige Position kannst du unter **Betriebskosten → Belege → Beleg erfassen** ergänzen. Übernimm dafür die Angaben aus der Hausgeldabrechnung.

Mit **Vom Vorjahr übernehmen** kannst du einen früheren Beleg desselben Objekts und derselben Kostenart als Ausgangspunkt verwenden. Der Beginn des neuen Belegzeitraums bestimmt das Vorjahr. Wenn es mehrere Belege gibt, wähle zum Beispiel zwischen Wartung und Miete der Rauchmelder. Auch die Gesamtkosten der WEG und beide Schlüssel samt Anteil und Summe werden übernommen. Gleiche die Werte mit der neuen Hausgeldabrechnung ab.

- **Betrag:** der Anteil deiner Wohnung laut Hausgeldabrechnung, zum Beispiel 357,00 €.
- **Gesamtkosten der WEG:** die Kosten der ganzen Anlage, zum Beispiel 4.200,00 €.
- **Schlüssel der WEG**, **Summe des Schlüssels** und **Anteil der Wohnung:** so, wie der Verwalter verteilt hat. mietkartei schlägt dafür die Miteigentumsanteile des Objekts vor. Verteilt der Verwalter eine Position anders, etwa nach Wohnfläche oder nach Einheiten, trägst du diesen Schlüssel mit seinen Zahlen ein.
- **Abweichender Schlüssel laut Mietvertrag (§ 556a Abs. 3 BGB):** Ist im Mietvertrag ein anderer Schlüssel vereinbart als in der WEG – etwa Wohnfläche (72,3 von 900 m²) statt MEA –, trägst du ihn in dem ausklappbaren Abschnitt ein. Die Nebenkostenabrechnung rechnet dann mit diesem Schlüssel (ohne den Zusatz „der WEG“) und dem daraus errechneten Anteil, während der Abgleich unter **Hausgeld** weiter den Betrag laut Hausgeldabrechnung nutzt.

Im Beispiel ergeben 72,3 von 900 m² für die Abrechnung 337,40 €. Der Hausgeld-Abgleich berücksichtigt weiterhin die 357,00 € des Verwalters. Bei **Beträge je Einheit** gibst du die Beträge direkt vor. Einen abweichenden Schlüssel kannst du deshalb nur mit einer anderen Verteilung kombinieren.

Unter dem Anteil zeigt das Formular, welcher Betrag sich aus dem Schlüssel ergibt. Weicht dein Betrag um mehr als einen Euro davon ab, weist dich auch der Entwurf der Abrechnung darauf hin. Oft steckt dahinter ein Tippfehler oder eine Position, die der Verwalter anders verteilt hat.

Kosten, die du selbst bezahlst, erfasst du wie bei einem eigenen Haus ohne die Felder der WEG, etwa die Grundsteuer, die die Gemeinde dir direkt schickt.

Nicht umlagefähige Positionen der Hausgeldabrechnung, etwa die Verwaltervergütung, die Instandhaltung oder die Zuführung zur Erhaltungsrücklage, gehören nicht in die Nebenkostenabrechnung.

## 3. Abrechnung erstellen

Nach dem Import kommst du über **Nebenkostenabrechnung vorbereiten** zum Entwurf, sobald WEG-Belege für das Objekt vorliegen. Objekt und Zeitraum sind vorausgewählt. Prüfe, ob alle umlagefähigen Kosten erfasst sind und der Zeitraum zum Mietvertrag passt.

Der Entwurf vergleicht Anteil und Summe beider Schlüssel mit der jeweils gültigen Vorlage gleichen Namens und mit dem passenden Vorjahresbeleg. Für den Vorjahresvergleich müssen Objekt, Kostenart, Abrechnungskreis, Lieferant, Beschreibung und der um ein Jahr versetzte Zeitraum eindeutig zusammenpassen. Auch ein voller Februar im Schaltjahr passt zum vollen Februar im Vorjahr. Beim Kopieren und Vergleichen wird aus „Wartung 2024/25“ im Folgejahr „Wartung 2025/26“.

Fehlt im neuen Beleg der abweichende Schlüssel laut Mietvertrag, rechnet mietkartei mit dem Wohnungsanteil laut WEG. Ändert sich dadurch die Verteilung gegenüber dem Vorjahr, zeigt der Entwurf beide Schlüssel an. Prüfe besonders nach dem PDF-Import, ob die Vereinbarung weiter gilt. Trage sie gegebenenfalls im Beleg ein. Der Hinweis ändert keine Belege.

Bei 1.800 € Gesamtkosten entfallen auf 3 von 240 Rauchmeldern 22,50 €, auf 3 von 250 nur 21,60 €. Der Hinweis auf die geänderte Summe erscheint auch bei diesen 90 Cent Unterschied. Prüfe die Zahlen und korrigiere bei Bedarf den Beleg. Der Hinweis verhindert die Freigabe nicht.

Den Entwurf erstellst du wie bei jedem Objekt, siehe [Nebenkostenabrechnung](nebenkostenabrechnung.md). In der Kostenaufstellung stehen bei den Positionen aus der Hausgeldabrechnung die Gesamtkosten der WEG, der Schlüssel des Verwalters und der Anteil deiner Wohnung. Hat das Objekt mehrere Einheiten, etwa Wohnung und Stellplatz, folgt dahinter, wie der Anteil auf die Einheiten verteilt ist.

## 4. Hausgeldabrechnung abgleichen

Bei einer Eigentumswohnung hat das Objekt den Reiter **Hausgeld**. Dort erfasst du je Wirtschaftsjahr die Summen der Hausgeldabrechnung, jeweils mit dem Anteil deiner Wohnung:

- umlagefähige Kosten,
- nicht umlagefähige Kosten,
- gesondert gutgeschriebene Erträge als positiven Betrag,
- Zuführung zur Erhaltungsrücklage,
- Hausgeld laut Wirtschaftsplan, also die Vorauszahlungen, die du im Jahr zahlen solltest,
- auf Wunsch die Entnahme aus der Erhaltungsrücklage, also was der Verwalter im Jahr aus der Rücklage für Reparaturen ausgegeben hat,
- auf Wunsch das Ergebnis laut Verwalter, als Nachzahlung oder Guthaben.

Das monatliche Hausgeld erfasst du als Ausgabe mit der Kategorie **Hausgeld (WEG)**, von Hand oder aus deinen [Kontoauszügen](kontoauszuege-importieren.md). mietkartei gleicht dann drei Dinge ab:

- **Ergebnis:** Stimmt das Ergebnis des Verwalters mit den Kosten einschließlich Rücklagenzuführung abzüglich Erträgen und Hausgeld laut Wirtschaftsplan überein?
- **Hausgeld:** Hast du so viel gezahlt, wie der Wirtschaftsplan vorsieht? Fehlt etwas, zeigt mietkartei den Rückstand. Unter **Mit dem gezahlten Hausgeld** steht, was du nach deinen tatsächlichen Zahlungen noch zahlst oder zurückbekommst.
- **Belege:** Decken die Belege mit WEG-Angaben und die beim Import verknüpften Heizkostenbelege die umlagefähigen Kosten ab? Fehlt ein Teil, fehlt er auch in der Nebenkostenabrechnung deines Mieters.

Die Zuführung zur Erhaltungsrücklage zählt bei der Steuer erst, wenn der Verwalter das Geld für eine Maßnahme ausgibt. mietkartei führt sie deshalb getrennt: Die [Steuerübersicht](steuer.md) zieht das gezahlte Hausgeld ohne die Zuführung ab und dafür die Entnahme aus der Rücklage.

Eine Sonderumlage buchst du als Ausgabe mit der Kategorie **Sonderumlage für Erhaltung (WEG)**, wenn die WEG damit gleich eine Reparatur bezahlt, oder **Sonderumlage in die Rücklage (WEG)**, wenn das Geld erst in die Rücklage geht. Dient sie einer Modernisierung, etwa einem neuen Aufzug, nimm **Modernisierung und Anschaffungen**.

## Über die Schnittstelle

KI-Assistenten und eigene Programme können solche Belege über die [Schnittstelle](ki-assistenten.md) anlegen und ändern. `create_cost_item` und `update_cost_item` nehmen dafür `associationTotal`, `associationKey`, `associationKeyTotal` und `associationKeyShare` entgegen. Für den abweichenden Schlüssel laut Mietvertrag gibt es zusätzlich `agreedKey`, `agreedKeyTotal` und `agreedKeyShare`. Bei Änderungen bleiben ausgelassene Felder erhalten. Bei `create_association_statement` und `update_association_statement` übergibst du gutgeschriebene Erträge mit `associationIncome` in Cent. `list_association_statements` liefert die Hausgeldabrechnungen mit dem Abgleich. `costsTotal` enthält die Kosten einschließlich Rücklagenzuführung, `netCosts` den Betrag nach Abzug der Erträge.
