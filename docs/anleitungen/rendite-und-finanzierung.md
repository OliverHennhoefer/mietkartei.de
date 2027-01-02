---
title: Rendite, Cashflow und Finanzierung
description: "Brutto-, Netto- und Eigenkapitalrendite nachvollziehen, Darlehen in mietkartei erfassen und die Restschuld am Ende der Zinsbindung schätzen."
---

# Rendite, Cashflow und Finanzierung

Wie viel bringt eine Wohnung im Verhältnis zum Kaufpreis? Wie viel bleibt nach der Darlehensrate auf dem Konto? Unter **Auswertung → Rendite** siehst du beides. Wähle die letzten zwölf Monate oder ein Kalenderjahr und bei mehreren Objekten das gewünschte Objekt.

## Kaufpreis und Darlehen eintragen

1. Trage unter **Kaufpreis und Darlehen** die **Anschaffungskosten** einschließlich Kaufnebenkosten ein. Der Betrag gilt auch für die [Steuerübersicht](steuer.md).
2. Kennst du nur die ursprüngliche **Darlehenssumme**, kannst du sie hier eintragen. Für den Tilgungsverlauf öffne **Finanzierung** beim jeweiligen Objekt. Am Anfang findest du den Reiter auch unter **Objekte → dein Objekt → Mehr**.
3. Wähle **Darlehen anlegen**. Gib Bank, Darlehenssumme, Auszahlungsdatum, jährlichen Sollzins, monatliche Rate und Ende der Zinsbindung aus deinem Vertrag ein. Wähle, wie viele Monate vorher du die Anschlussfinanzierung prüfen möchtest, und speichere.

Bei mehreren Krediten legst du jedes Darlehen einzeln an. Sobald du Darlehen erfasst hast, verwendet die Auswertung die Summe der bis zum Stichtag ausgezahlten Darlehen. Die zuvor von Hand eingetragene Gesamtsumme zählt dann nicht zusätzlich.

## Wie liest du die Renditen?

Das Beispiel rechnet mit einem vollen Jahr ohne Leerstand. Die Wohnung hat einschließlich Nebenkosten 195.000 € gekostet. Davon hast du 150.000 € finanziert. Dein Eigenkapital beträgt 45.000 €.

| Posten im Beispiel | Pro Jahr |
| --- | ---: |
| Eingegangene Kaltmiete | 7.800 € |
| Eingegangene Vorauszahlungen | 2.400 € |
| Bewirtschaftungskosten | 3.000 € |
| Zinsen | 4.500 € |
| Tilgung | 1.500 € |

- Die **Bruttomietrendite** setzt die jährliche Kaltmiete ins Verhältnis zu den Anschaffungskosten. 7.800 € geteilt durch 195.000 € ergeben **4 %**. Der umgekehrte Quotient ist der Kaufpreisfaktor, hier **25**.
- Für die **Nettomietrendite** bleiben von 10.200 € Mieteingang nach 3.000 € Bewirtschaftungskosten noch 7.200 €. Bezogen auf 195.000 € sind das rund **3,69 %**.
- Für die **Eigenkapitalrendite** ziehst du von den 7.200 € noch 4.500 € Zinsen ab. 2.700 € im Verhältnis zu 45.000 € Eigenkapital ergeben **6 %**.

Fehlt eine Rendite, prüfe die Anschaffungskosten. Die Eigenkapitalrendite braucht außerdem positives Eigenkapital und die Aufteilung der Raten in Zins und Tilgung.

## Wie viel Geld bleibt übrig?

Für den **Cashflow** zählen auch die Tilgungen. Im Beispiel bleiben nach 4.500 € Zinsen und 1.500 € Tilgung von den 7.200 € noch **1.200 € im Jahr** oder durchschnittlich **100 € im Monat**.

Unter **Vom Mieteingang zum Cashflow** kannst du die Beträge mit deinen Buchungen abgleichen. Das Anlegen eines Darlehens erzeugt keine Ausgaben. Ordne die [Bankumsätze](kontoauszuege-importieren.md) zu oder erfasse die Ausgaben von Hand. Zieht die Bank eine gemeinsame Rate ein, ergänze unter **Steuer** die Zinsen aus der [Zinsbescheinigung](steuer.md#darlehen).

## Restschuld und Anschlussfinanzierung prüfen

Unter **Finanzierung** siehst du die geschätzte Restschuld heute und am Ende der Zinsbindung. Die Rechnung geht von voller Auszahlung und konstanten Monatsraten aus. Sie beginnt einen Monat nach der Auszahlung. Sondertilgungen sind nicht eingerechnet. Vergleiche die Schätzung deshalb mit dem Tilgungsplan deiner Bank.

Bleibt am Ende der Zinsbindung eine Restschuld, erscheint die Erinnerung zur Anschlussfinanzierung unter **Termine & Fristen**. Den Vorlauf kannst du am Darlehen ändern.

Läuft eine Zinsbindung aus, legst du direkt am bestehenden Darlehen über **Anschlussfinanzierung** die nächste Finanzierungsperiode an. Bank, geschätzte Restschuld und Beginn der neuen Zinsbindung werden vorausgefüllt und lassen sich anpassen. Bereits erfasste Darlehen kannst du auch nachträglich über **Löst Darlehen ab** miteinander verknüpfen. Das abgelöste Darlehen bleibt in der Historie erhalten, erledigt die Erinnerung zur Anschlussfinanzierung und wird in der Renditeauswertung nicht doppelt gezählt: Für das Eigenkapital und die gesamte Tilgung zählt weiter die ursprüngliche Darlehenssumme, für die aktuelle Restschuld die laufende Periode. Wird ein Darlehen ohne Anschlussfinanzierung vollständig zurückgezahlt, trägst du das Datum unter **Vorzeitig abgelöst am** ein.

### Darlehen über MCP und REST verwalten

Mit `list_loans` oder `GET /api/v1/properties/{id}/loans` liest dein [KI-Assistent](ki-assistenten.md) die Finanzierung eines Objekts einschließlich Restschulden und Anschlussfinanzierungen. Für einen einzelnen Plan verwende `get_loan` mit Objekt-ID `id` und `loanId`.

Für `create_loan` oder `POST /api/v1/properties/{id}/loans` brauchst du den Namen der Bank (`bank`), das Auszahlungsdatum (`disbursementDate`), das Ende der Zinsbindung (`fixedUntilDate`) und den Vorlauf für die Erinnerung in Monaten (`leadMonths`). Gib den Darlehensbetrag (`principal`) und die Monatsrate (`payment`) in Cent an, den Jahreszins (`annualRate`) in Prozent. Ein Jahreszins von 3,5 Prozent entspricht im JSON dem Wert `3.5`. Für eine Anschlussfinanzierung gibst du mit `replacesLoanId` das vorherige Darlehen an. Für eine vorzeitige Ablösung verwendest du `settledDate`.

Bei `update_loan` oder `POST /api/v1/properties/{id}/loans/{loanId}` bleiben ausgelassene Felder unverändert. Mit `clearPredecessor` oder `clearSettlement` entfernst du gezielt die Verknüpfung oder das Ablösedatum. Mit `delete_loan` oder `POST /api/v1/properties/{id}/loans/{loanId}/delete` löschst du den Plan. Gebuchte Zahlungen und erfasste Zinsbescheinigungen bleiben erhalten.

### Bankmappe (PDF) für Finanzierungsgespräche

Auf **Auswertung** und **Auswertung → Rendite** öffnest du über **Bankmappe (PDF)** ein druckfertiges Finanzierungs-Exposé als DIN-A4-PDF (wahlweise für den gesamten Bestand oder das gefilterte Objekt). Es fasst Kennzahlen (Einheiten, Fläche, laufende Kaltmiete, Vermietungsquote, Rückstände, Finanzierungsvolumen, geschätzte Restschuld, Cashflow und Renditen), das Objektportfolio, die aktuelle Mieterliste sowie den Darlehensspiegel zusammen. Geschätzte Restschulden beruhen auf einer Annuitätenrechnung ohne Sondertilgungen. Über die REST-API lädst du dasselbe PDF mit `GET /api/v1/analysis/bank-dossier/pdf` (optional mit `propertyId`) herunter.

## Vorschau auf die nächsten zwölf Monate

Unter **Auswertung → Prognose** siehst du, wie sich laufende Mieten und durchschnittliche Kosten auf den künftigen Cashflow auswirken könnten. Prüfe insbesondere, welche [Mieterhöhungen](mietvertrag.md) die Prognose annimmt. Sie zeigt mögliche Indexerhöhungen zum frühesten Termin. Das Schreiben dazu erstellst du im Mietvertrag.

Unter **Nächste Nebenkostenabrechnung** vergleichst du die heutigen Vorauszahlungen mit den voraussichtlichen Kosten. Grundlage ist die letzte freigegebene Abrechnung des Mietvertrags. Bei kurzen Abrechnungszeiträumen berücksichtigt die [Heizkostenprognose](nebenkostenabrechnung.md#5-vorauszahlungen-anpassen), wie viel Heizbedarf auf die abgerechneten Monate entfällt.

Die Spalte **deckend wären** zeigt die monatliche Summe für Betriebs- und Heizkosten, auf volle Euro aufgerundet. Übersteigen Gutschriften die Kosten, beträgt der Vorschlag 0,00 €. Das Guthaben bleibt im erwarteten Saldo enthalten. Fehlen Angaben für die Hochrechnung oder enthält die Abrechnung keine Kosten für die heutigen Vorauszahlungen, zeigt mietkartei den Grund an. Die Summe der erwarteten Nachzahlungen enthält nur Mietverträge mit einer Schätzung.
