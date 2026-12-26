---
title: Umlageschlüssel
description: "Welche Umlageschlüssel es für die Nebenkostenabrechnung gibt (Wohnfläche, Personen, Einheiten, Verbrauch, eigene Anteile) und wie du sie in mietkartei einrichtest."
---

# Umlageschlüssel

Der Umlageschlüssel legt fest, wie eine Kostenart in der Nebenkostenabrechnung auf die Wohnungen verteilt wird. Steht im Mietvertrag nichts anderes, gilt nach § 556a BGB die Wohnfläche. Für Heizung und Warmwasser schreibt die Heizkostenverordnung vor, dass ein Teil nach Verbrauch verteilt wird.

![Liste der Umlageschlüssel in mietkartei mit Art, Objekt, Zählerart und Verbrauchsanteil](../assets/screenshots/umlageschluessel.png)

## Die Schlüssel in mietkartei

Unter **Betriebskosten → Umlageschlüssel** sind diese Schlüssel vorbelegt. Sie gelten für alle Objekte:

| Schlüssel          | Verteilt nach                         | Typisch für                                          |
| ------------------ | ------------------------------------- | ---------------------------------------------------- |
| Wohnfläche         | Quadratmetern der Einheit             | Grundsteuer, Versicherung, Gartenpflege, Hausmeister |
| Personen           | Personentagen laut Mietvertrag        | Müllabfuhr, Wasser ohne Wohnungszähler               |
| Einheiten          | gleichen Teilen je Einheit            | Kabelanschluss, Wartung je Wohnung                   |
| Heizung 70/30      | 70 % Wärmeverbrauch, 30 % Fläche      | Heizkosten                                           |
| Warmwasser 70/30   | 70 % Warmwasserverbrauch, 30 % Fläche | Warmwasserkosten                                     |
| Beträge je Einheit | Beträgen, die du je Einheit einträgst | Abrechnungen vom Messdienst                          |

Beim Schlüssel **Personen** zählen die Personen eines Mietvertrags einmal, auch wenn er einen Stellplatz mit der Wohnung vermietet. Ein Stellplatz allein trägt nur dann Personentage, wenn er einen eigenen Mietvertrag hat.

Bei **Wohnfläche** und **Einheiten** zählen Stellplätze nicht mit, solange im Abrechnungskreis auch Wohnungen oder Gewerbe liegen. Ein Mietvertrag über Wohnung und Stellplatz hat dort also einen Anteil, und ein leerer Stellplatz kostet dich nichts. Kosten nur für die Stellplätze, etwa die Wartung des Garagentors, verteilst du über einen Abrechnungskreis, in dem nur die Stellplätze liegen. Dort zählt jeder Stellplatz als Einheit.

Für die eigene Heizkostenabrechnung im Entwurf stehen Schlüssel mit 50 bis 70 Prozent Verbrauch zur Auswahl. Prüfe, ob für dein Gebäude nach [§ 7 Abs. 1 HeizkostenV](https://www.gesetze-im-internet.de/heizkostenv/__7.html) zwingend 70 Prozent gelten. Versorgt eine Anlage das Haus auch mit Warmwasser, trennst du die [gemeinsamen Kosten](nebenkostenabrechnung.md#heizkosten-einer-eigenen-anlage-aufteilen) vor der Verteilung.

## Heizkosten nach beheizter Fläche

Den Teil der Heizkosten, der nicht nach Verbrauch verteilt wird, darfst du statt nach der Wohnfläche auch nach der Fläche der beheizten Räume verteilen (§ 7 Abs. 1 Heizkostenverordnung). Das lohnt sich, wenn beides auseinanderfällt: Ein unbeheizter Wintergarten oder Balkon zählt anteilig zur Wohnfläche, aber nicht zur beheizten Fläche, ein beheizter Hobbyraum im Keller umgekehrt nur zur beheizten Fläche.

1. Trag in der Einheit unter **Bearbeiten** die **beheizte Fläche** ein, nur bei den Einheiten, bei denen sie von der Wohnfläche abweicht.
2. Setz im Umlageschlüssel für die Heizung (Art **Fläche** oder **Verbrauch und Fläche**) das Häkchen **nach beheizter Fläche verteilen**.

Einheiten ohne beheizte Fläche zählen in diesem Schlüssel mit ihrer Wohnfläche. Die Abrechnung nennt dann „nach beheizter Fläche“ und die Quadratmeter, mit denen jede Einheit zählt. Für Warmwasser bietet mietkartei das Häkchen nicht an: Dort schreibt die Heizkostenverordnung die Wohnfläche vor (§ 8 Abs. 1). Auch die Stufe der CO₂-Kostenaufteilung richtet sich weiter nach der Wohnfläche.

Den Maßstab darfst du nicht beliebig wechseln: Nach § 6 Abs. 4 Heizkostenverordnung gilt eine Änderung nur ab dem Beginn eines Abrechnungszeitraums, aus sachgerechtem Grund und mit einer Erklärung an die Mieter vorab. Setz das Häkchen also zum Jahreswechsel und schreib deinen Mietern, dass die Grundkosten ab dann nach beheizter Fläche verteilt werden.

Die beheizte Fläche kannst du auch per Tabelle übernehmen: Der Import von Objekten und Einheiten kennt die Spalte **Beheizte Fläche**, und der Export schreibt sie mit.

Hat eine Einheit im Zeitraum des Belegs den Mieter gewechselt oder stand sie leer, fragt der Beleg beim Schlüssel **Beträge je Einheit** die Beträge je Mietvertrag ab, so wie sie der Messdienst nach der Zwischenablesung ausweist (§ 9b Heizkostenverordnung). Was auf den Leerstand entfällt, trägst du nicht ein; es bleibt bei dir. Gibt es keine Zwischenablesung, trägst du stattdessen den Betrag der ganzen Einheit ein; er wird dann nach Tagen auf die Mietverträge und den Leerstand verteilt.

## Eigene Schlüssel anlegen

Mit **Umlageschlüssel anlegen** oben auf derselben Seite legst du weitere Schlüssel an. Zur Wahl stehen:

- **nach Verbrauch** oder **Verbrauch und Fläche** mit einer Zählerart (Wasser gesamt, Kaltwasser, Warmwasser, Wärme, Gas oder Strom). Der Verbrauch kommt aus den Zählerständen, die du im Objekt unter **Zähler** erfasst. **Wasser gesamt** zählt Kalt- und Warmwasserzähler einer Einheit zusammen – passend für Frisch- und Abwasser. Gibt es je Einheit nur einen gemeinsamen Wasserzähler, legst du ihn als **Kaltwasser** an.
- **eigene Anteile** für ein Objekt, zum Beispiel Miteigentumsanteile. Die Anteile je Einheit trägst du danach im Schlüssel ein.

## Schlüssel einer Kostenart festlegen

Unter **Betriebskosten → Kostenarten** hat jede Kostenart einen Umlageschlüssel als Vorgabe, den jeder neue Beleg übernimmt; im Beleg ist er mit „Vorgabe“ markiert. Für einzelne Belege kannst du einen anderen Schlüssel wählen.

Teilen sich nicht alle Einheiten eines Hauses eine Kostenart, etwa der Aufzug, den die Erdgeschosswohnungen nicht nutzen, legst du im Objekt einen **Abrechnungskreis** mit den betroffenen Einheiten an und ordnest ihn der Kostenart oder dem Beleg zu. Ist er bei der Kostenart hinterlegt, wählt ein neuer Beleg dieses Objekts ihn vor und markiert ihn mit „Vorgabe“; Belege anderer Objekte werden auf alle ihre Einheiten verteilt. Hat ein Objekt keine Abrechnungskreise, zeigt der Beleg das Feld gar nicht.

## Leerstand

Auch eine leere Wohnung bekommt ihren Anteil. Diesen Anteil trägst du als Vermieter, er wird nicht auf die anderen Mieter umgelegt. Die Abrechnung weist ihn als „Leerstand (Vermieter)“ aus. Beim Schlüssel nach Personen zählt eine leere Wohnung mit der Personenzahl, die du im Objekt unter „Personen bei Leerstand“ einträgst.

## Weiter

Wie die Schlüssel in der Abrechnung zusammenkommen, zeigt die Anleitung zur [Nebenkostenabrechnung](nebenkostenabrechnung.md).
