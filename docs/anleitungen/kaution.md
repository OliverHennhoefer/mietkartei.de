---
title: Mietkaution buchen und abrechnen
description: "Kautionsraten, Zinsen und Einbehalte in mietkartei erfassen, Mietrückstände berücksichtigen und die Auszahlung in der Kautionsabrechnung prüfen."
---

# Mietkaution buchen und abrechnen

Die im [Mietvertrag](mietvertrag.md) vereinbarte Kaution und der tatsächlich eingegangene Betrag können sich unterscheiden. Öffne den Vertrag und wähle **Kaution**. Unter **Vereinbart** steht die Vertragssumme. **Bestand heute** zeigt, wie viel du derzeit für den Mieter hältst. **Noch offen vom Mieter** zeigt, was er noch einzahlen muss.

## Eingang und Raten erfassen

Bei einer in drei gleichen Raten gezahlten Kaution von 1.950 € gehen dreimal 650 € ein. Buche jede Rate mit ihrem tatsächlichen Datum.

- Hast du den Eingang schon unter **Bank**, ordne ihn dem Mietvertrag als Kaution zu. [So ordnest du Bankumsätze zu](kontoauszuege-importieren.md#4-zuordnen).
- Erfasst du den Eingang von Hand, wähle **Bewegung buchen**. Trage **Datum**, die Art **Erhalten** und den Betrag ein. Als Notiz eignet sich etwa „Erste Rate“.

Gib den Betrag immer ohne Vorzeichen ein. Die Art bestimmt, ob sich der Bestand erhöht oder verringert. Unter **Bewegungen** siehst du, wie sich der Bestand zusammensetzt. Ist eine Zuordnung aus dem Kontoauszug falsch, hebe sie unter **Bank** auf.

## Nach dem Auszug abrechnen

Die **Kautionsabrechnung** erscheint, sobald das im Vertrag hinterlegte Vertragsende erreicht ist. Prüfe zuerst [Übergabe und Schlussabrechnung](neuvermietung.md#den-mieterwechsel-im-blick-behalten) und gleiche das [Mietkonto](mietkonto.md) mit den eingegangenen Zahlungen ab.

1. Wähle das **Datum der Abrechnung**.
2. Trage unter **Zinsen bis heute** nur Zinsen ein, die du noch nicht als Bewegung gebucht hast.
3. Erfasse für jeden Einbehalt **Grund** und **Betrag**. Mit **Weiterer Einbehalt** fügst du eine Zeile hinzu. Prüfe selbst, welche Ansprüche du geltend machen kannst.
4. Bei einem Mietrückstand kannst du die Verrechnung auswählen. Erfasse denselben Rückstand dann nicht zusätzlich als Einbehalt.
5. Prüfe die Vorschau. Klicke erst danach auf **Kaution abrechnen**.

## Beispiel für die Auszahlung

| Posten | Betrag |
| --- | ---: |
| Eingezahlte Kaution | 1.950 € |
| Bisher nicht gebuchte Zinsen | +12 € |
| Begründeter Einbehalt für eine Reparatur | −180 € |
| Verrechneter Mietrückstand | −50 € |
| **Auszahlung** | **1.732 €** |

Unter **Schreiben ansehen** öffnest du die Abrechnung. Stelle sie dem Mieter zu und überweise den ausgewiesenen Betrag selbst. Die Abrechnung hat die Auszahlung bereits als Bewegung erfasst. Eine weitere Buchung würde sie doppelt zählen.

## Abrechnung korrigieren

Prüfe vor **Abrechnung löschen**, wie sich die Korrektur auf bereits ausgezahlte Beträge auswirkt. Beim Löschen entfallen auch die Buchungen, die diese Abrechnung auf der Kaution und dem Mietkonto erzeugt hat. Eine bereits ausgeführte Überweisung bleibt bestehen. Erstelle die Abrechnung mit den berichtigten Angaben erneut.
