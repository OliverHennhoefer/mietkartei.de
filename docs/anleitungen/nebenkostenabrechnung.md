---
title: Nebenkostenabrechnung in mietkartei
description: "Anleitung für die Nebenkostenabrechnung (Betriebskostenabrechnung) in mietkartei: Belege erfassen, Umlageschlüssel wählen, Entwurf prüfen, freigeben und als PDF zustellen."
---

# Nebenkostenabrechnung in mietkartei

Die Nebenkostenabrechnung, genauer Betriebskostenabrechnung, verteilt die Kosten eines Hauses auf die Mieter und verrechnet sie mit den Vorauszahlungen. In mietkartei erfasst du dafür die Rechnungen des Jahres. Den Rest rechnet mietkartei und zeigt zu jedem Betrag den Rechenweg.

![Entwurf einer Betriebskostenabrechnung mit Gesamtkosten, umlagefähigen Kosten, Leerstand, CO₂-Anteil, Nachzahlungen und Guthaben](../assets/screenshots/abrechnung-entwurf.png)

## Bevor du anfängst

Die Abrechnung braucht drei Dinge, die du einmal anlegst und danach jedes Jahr wiederverwendest:

- **Objekt und Einheiten** mit Wohnfläche, unter **Objekte**.
- **Mietverträge** mit Beginn, gegebenenfalls Ende, Personenzahl und monatlicher Vorauszahlung auf Betriebs- und Heizkosten, unter **Mietverträge**.
- **Zähler und Zählerstände**, falls du Kosten nach Verbrauch verteilst, im Objekt unter **Zähler**.

Heizt ein Mieter mit einer Etagenheizung und hat einen eigenen Gas- oder Wärmevertrag, wählst du im Mietvertrag bei **Heizkosten** „Mieter zahlt direkt an den Versorger“. Der Vertrag hat dann keine Heizkostenvorauszahlung, und die Abrechnung sagt dem Mieter, dass Gas und Wärme nicht enthalten sind. Die Wartung der Therme erfasst du unter der Kostenart Heizung (§ 2 Nr. 4d Betriebskostenverordnung); sie wird mit den Betriebskosten abgerechnet. Hängen andere Wohnungen an einer Zentralheizung, nimmst du die Wohnung über einen Abrechnungskreis aus deren Brennstoffkosten heraus; sonst weist der Entwurf darauf hin. Den Anteil des Vermieters an den CO₂-Kosten aus dem Gasvertrag des Mieters teilst du im Mietvertrag unter **CO₂** auf.

Die gezahlten Vorauszahlungen liest mietkartei aus dem Mietkonto. Wenn du deine [Kontoauszüge importierst](kontoauszuege-importieren.md), stimmen sie ohne weitere Arbeit.

Hast du die letzte Abrechnung mit dem kostenlosen Rechner erstellt und dort als Datei gespeichert, übernimmst du sie unter **Einstellungen → Datenübernahme → Abrechnung aus dem kostenlosen Rechner**. mietkartei legt daraus das Objekt mit seinen Einheiten an, dazu die Mieter, die Mietverträge, die Belege mit ihren Umlageschlüsseln und die Verbräuche als Zählerstände. Die Abrechnung erscheint als Entwurf und rechnet dasselbe wie der Rechner. Die Mietkonten beginnen mit dem laufenden Monat. Die Kaltmiete trägst du im Mietvertrag nach.

## 1. Umlageschlüssel prüfen

Für Heizung und Warmwasser ist jeweils ein Schlüssel nach Verbrauch und Fläche (70/30) voreingestellt. Bei einer **verbundenen Heizungs- und Warmwasserversorgung** wählst du im Beleg den Heizschlüssel und trennst die Kosten später im Entwurf. Liegen fertige Beträge vom Messdienst vor, wählst du **Beträge je Einheit**.

Für die übrigen üblichen Kostenarten ist die Wohnfläche voreingestellt. Brauchst du etwas anderes, etwa Müll nach Personen, änderst du das einmal bei der Kostenart, bevor du die Belege erfasst. Jeder Beleg übernimmt den Schlüssel beim Speichern. Bei Belegen, die du schon erfasst hast, änderst du den Schlüssel im Beleg selbst. Welche Schlüssel es gibt und wann welcher passt, steht unter [Umlageschlüssel](umlageschluessel.md).

## 2. Belege erfassen

Unter **Betriebskosten → Belege → Beleg erfassen** trägst du jede Rechnung ein: Objekt, Kostenart, Zeitraum und Betrag, auf Wunsch mit dem eingescannten Beleg. Die 17 Kostenarten aus § 2 Betriebskostenverordnung sind vorbelegt, etwa Grundsteuer, Wasser, Müllabfuhr, Gebäudeversicherung oder Hausmeister.

Mit **Speichern und nächsten Beleg** bleiben Objekt und Zeitraum für die nächste Rechnung stehen. Ab dem zweiten Jahr bietet dir das Formular die Belege der Vorjahre zum Übernehmen an, sodass du oft nur noch den Betrag änderst.

Vermietest du eine Eigentumswohnung, kommen die Kosten aus der Hausgeldabrechnung des Verwalters. Wie du sie mit Gesamtkosten und Schlüssel der WEG erfasst, steht unter [Eigentumswohnung vermieten](eigentumswohnung.md).

### Zahlungen eines Belegs

Ein Beleg sagt, was für welchen Zeitraum berechnet wurde; bezahlt hast du ihn oft in mehreren Teilen, etwa mit zwölf Abschlägen an den Gasversorger und einer Nachzahlung im nächsten Jahr. Diese Zahlungen sind deine Ausgaben, und sie zählen in der Anlage V im Jahr, in dem das Geld geflossen ist. Damit du nichts doppelt eingibst, verbindest du sie mit dem Beleg:

- Unter **Zahlungen** auf der Seite des Belegs wählst du bei **Zahlungen zuordnen** die passenden Ausgaben aus. Angeboten werden Betriebskosten desselben Objekts von sechs Monaten vor bis 18 Monate nach dem Zeitraum, die noch zu keinem Beleg gehören. Oben stehen die, deren Text oder Empfänger zum Beleg passt, etwa „Abschlag Erdgas“ zu „Erdgas 2025“. Die übrigen findest du unter **Weitere Ausgaben**.
- Hast du die Rechnung bar oder von einem Konto bezahlt, das du nicht importierst, trägst du beim Erfassen **Bezahlt am** ein oder später unter **Zahlung erfassen** Datum und Betrag. mietkartei legt dafür die Ausgabe an.
- Kam das Geld von einem importierten Konto, ordnest du lieber den Bankumsatz zu. Hast du die Zahlung schon von Hand erfasst, bietet dir die Bank den Umsatz zum **Verbinden** an, damit sie nicht doppelt zählt.

Buchst du unter **Bank** eine Abbuchung als Ausgabe, schlägt mietkartei bei **Bezahlt den Beleg** offene Belege vor: einen, dessen offener Betrag genau der Abbuchung entspricht (etwa die Nachzahlung), oder einen, dessen Lieferant der Empfänger ist. Passt genau ein Beleg auf den Cent, ist er schon gewählt.

Der Beleg zeigt dann, was bezahlt und was noch offen ist, etwa „3.000 € Abschläge, offen 400 €“. Unter **Auswertung → Ausgaben** steht bei jeder verbundenen Ausgabe der Beleg mit seiner Datei.

Eine Rechnung, die nicht genau das Abrechnungsjahr abdeckt, etwa eine Versicherung von Juli bis Juni, rechnet mietkartei tagesgenau auf den Abrechnungszeitraum herunter.

### Haushaltsnahe Dienstleistungen und Handwerkerleistungen (§ 35a EStG)

Deine Mieter können einen Teil der Betriebskosten von der Einkommensteuer abziehen: die Arbeitskosten von Dienstleistern wie Treppenhausreinigung, Gartenpflege, Hausmeister oder Winterdienst (haushaltsnahe Dienstleistungen, § 35a Abs. 2 EStG) und von Handwerkern wie der Wartung von Aufzug oder Heizung oder dem Schornsteinfeger (Handwerkerleistungen, § 35a Abs. 3 EStG). Dafür brauchen sie ihren Anteil an diesen Kosten schriftlich.

Im Beleg wählst du dazu unter **Steuerermäßigung der Mieter** die Art der Leistung und trägst die Arbeitskosten ein, wie sie auf der Rechnung stehen: Arbeits-, Fahrt- und Maschinenkosten mit Umsatzsteuer, ohne Material. Bei Reinigung, Gartenpflege, Hauswart, Aufzug und Schornsteinreinigung ist die Art schon vorausgewählt. Lässt du die Arbeitskosten leer, bescheinigt die Abrechnung für diesen Beleg nichts. Bei einer Eigentumswohnung findest du die Beträge in der Hausgeldabrechnung des Verwalters.

Die Abrechnung verteilt die Arbeitskosten mit demselben Umlageschlüssel wie den Beleg und hängt für jeden Wohnungsmieter eine **Bescheinigung nach § 35a EStG** an: je Kostenart sein Anteil und die Summen je Absatz für die Steuererklärung. Gewerbemieter bekommen keine, weil die Ermäßigung nur für einen Haushalt gilt.

### Betriebskosten ohne Beleg

Die Belegliste zeigt unter dem Betrag, welche Belege bezahlt oder noch offen sind. Wählst du ein vergangenes Jahr, weist sie auf wiederkehrende Betriebskosten hin, die zu keinem Beleg gehören, etwa „12 Zahlungen Gas über 3.000 €“: Dann fehlt meist die Jahresrechnung, und die Kosten fehlen in der Abrechnung. Derselbe Hinweis steht im Entwurf der Abrechnung, bevor du sie freigibst.

## 3. Entwurf erstellen und prüfen

Unter **Betriebskosten → Abrechnungen** klickst du **Abrechnung erstellen**, wählst Objekt und Zeitraum und klickst **Entwurf erstellen**. Der Zeitraum darf höchstens zwölf Monate lang sein.

Der Entwurf zeigt oben die Summen: Gesamtkosten, umlagefähige Kosten, den Anteil des Leerstands und den CO₂-Anteil des Vermieters. Darunter steht für jeden Mietvertrag, welche Kosten mit welchem Schlüssel auf ihn entfallen, welche Vorauszahlungen er geleistet hat und ob eine Nachzahlung oder ein Guthaben herauskommt.

Dabei gilt:

- **Tagesgenau:** Zieht ein Mieter im Mai aus, trägt er die Kosten bis zu seinem Auszugstag, der Nachmieter ab seinem Einzug. Steht die Wohnung dazwischen leer, trägst du diesen Anteil selbst.
- **Personen über die Zeit:** Ändert sich die Personenzahl im Jahr, rechnet mietkartei mit Personentagen.
- **CO₂-Kosten:** Bei Heizöl und Erdgas teilt mietkartei die CO₂-Kosten nach dem Stufenmodell des CO₂-Kostenaufteilungsgesetzes auf. Mehr dazu steht im Artikel [CO₂-Kosten aufteilen](https://mietkartei.de/ratgeber/co2-kosten-aufteilen/).
- **Hinweise:** Fehlen Zählerstände, ist der Verbrauchsanteil der Heizkosten ungewöhnlich oder droht die Abrechnungsfrist abzulaufen, zeigt der Entwurf einen Hinweis mit einem Link zur Stelle, an der du es behebst. Hast du einen Hinweis geprüft, blendest du ihn mit dem x aus; das gilt nur für dich und bis sich der Hinweis ändert. Hinweise, die die Freigabe blockieren, haben kein x.
- **Vergleich mit dem Mieterbund:** Liegt eine Kostenart je m² und Monat bei mehr als dem Doppelten des Werts aus dem Betriebskostenspiegel des Deutschen Mieterbunds, nennt der Entwurf beide Werte, etwa „Hauswart: 0,54 € je m² und Monat, der Betriebskostenspiegel nennt 0,21 €“. Das ist kein Fehler, aber die Stelle, nach der Mieter zuerst fragen. Die Grundsteuer ist ausgenommen, sie hängt am Hebesatz der Gemeinde.

Gibt es für das Objekt schon eine freigegebene Abrechnung aus einem früheren Zeitraum, steht unter den Belegen der **Vergleich mit dem Vorjahr**: die umlagefähigen Kosten je Kostenart in beiden Jahren und die Veränderung in Prozent. Große Sprünge sind die Stellen, nach denen Mieter zuerst fragen. Derselbe Vergleich steht im PDF für den Mieter, beschränkt auf die Kostenarten, die ihn betreffen.

Ein Entwurf rechnet bei jedem Öffnen neu. Fehlt ein Beleg, trägst du ihn nach und öffnest den Entwurf wieder.

### Heizkosten einer eigenen Anlage aufteilen

Im Entwurf öffnest du **Heizkosten aufteilen**. Wähle die Anlage und ordne ihr die vorhandenen Heizkostenbelege zu. Bei einer gemeinsamen Gasrechnung für Heizung und Warmwasser sind es drei Schritte.

1. Wähle **Brennstoff oder Wärme** für die Gasrechnung. Stehen die Kilowattstunden schon im Beleg, kannst du den Gesamtverbrauch leer lassen. Bei einer Wärmepumpe brauchst du die abgegebene Wärmemenge in kWh.
2. Wähle den Wärmezähler für die Warmwasserbereitung am Haus oder gib seine gemessene Wärmemenge ein. Die Warmwasserzähler der Wohnungen messen dagegen, wie viele Kubikmeter jede Wohnung verbraucht hat.
3. Prüfe die beiden Schlüssel für Heizung und Warmwasser und klicke **In den Entwurf übernehmen**. Auf dem Entwurf zeigt ein Klick auf den Anlagennamen den Rechenweg. Im PDF sieht jeder Mieter die Berechnung für seine Anlage.

#### Beispiel

Die gemeinsamen Kosten betragen nach Abzug des CO₂-Anteils des Vermieters 1.500 €. Von 15.000 kWh entfallen 3.000 kWh auf Warmwasser. Das sind 20 %. Damit gehen 300 € in die Warmwasserabrechnung und 1.200 € in die Heizkostenabrechnung. Eine zusätzliche Rechnung über 80 € nur für die Heizung erhöht allein den Heizkostenanteil auf 1.280 €. Erst jetzt kommen die beiden Umlageschlüssel zum Einsatz.

Bei unzumutbar hohem Messaufwand erlaubt [§ 9 Abs. 2 HeizkostenV](https://www.gesetze-im-internet.de/heizkostenv/__9.html) die Ersatzberechnung aus gemessenem Warmwasservolumen und mittlerer Temperatur. Fehlen ausnahmsweise beide Messmöglichkeiten, kannst du die versorgte Wohn- oder Nutzfläche verwenden. Gib jeweils den Grund an. Er erscheint im Mieter-PDF. Die Faktoren für brennwertbezogenes Erdgas, gewerbliche Wärmelieferung und monovalente Wärmepumpen gelten nur für diese Ersatzberechnungen. Für die Verteilung in den Wohnungen brauchst du weiterhin Verbrauchswerte.

Bei der Flächenformel rechnet mietkartei die 32 kWh je m² und Jahr zeitanteilig um. Für einen Kessel, der vom 1. Januar bis 30. Juni 2025 in Betrieb war, zählen 181 von 365 Tagen. Als Bezugsjahr gelten die zwölf Monate ab Beginn der Abrechnung. Enthalten sie einen Schalttag, sind es 366 Tage. Für den Nachfolger zählt nur die verbleibende Zeit. Ein gemessener Verbrauch für einen Teilzeitraum wird unverändert übernommen.

#### Heizöl und Pellets

Erfasse jede Lieferung mit ihrem Rechnungsbetrag als Beleg. Trage unter **Zeitraum von** und **Zeitraum bis** jeweils den Liefertag ein. So bleibt die Lieferung in einer einzigen Abrechnung, auch wenn dein Abrechnungsjahr vom Kalenderjahr abweicht.

Ergänze bei der Anlage Lieferdatum und Menge, den Anfangsbestand mit seinem Wert und den gemessenen Endbestand. Nutze den Heizwert des Lieferanten. Fehlt er, sind für Heizöl EL 10 kWh/l und für Holzpellets 5 kWh/kg vorbelegt. mietkartei verbraucht die ältesten Vorräte zuerst (FIFO). Hast du beispielsweise 100 l zu 0,90 € und kaufst 1.000 l zu 1,20 € hinzu, kosten die verbrauchten 800 l bei 300 l Restbestand genau 930 €. Die restlichen 360 € bleiben im Tank. In der direkt anschließenden Abrechnung kannst du den Restbestand aus der letzten freigegebenen Version übernehmen. Ergänze auch die zugehörigen CO₂-Mengen und Kosten aus den Belegen, damit der Vermieteranteil für den verbrauchten Teil berechnet wird.

#### Betriebsstrom

Eine eigene Rechnung für den Betriebsstrom ordnest du als Heizkostenbeleg mit der Verwendung **Betriebsstrom** zu. Steht der Strom für die Heizung auf der Rechnung für die Beleuchtung, wähle diesen Beleg. Gib die gesamten kWh an und wähle den Stromzähler der Heizung oder trage dessen Verbrauch ein. Bei 200 von 1.000 kWh und 300 € Gesamtkosten gehen 60 € an die Anlage. Die übrigen 240 € werden nach dem bisherigen Schlüssel für Beleuchtung verteilt. Erstelle dafür keinen zweiten Beleg.

#### Eine Rechnung für zwei Kessel

Der alte Gaskessel läuft bis zum 30. Juni, der neue ab dem 1. Juli. Der Versorger schickt eine Jahresrechnung über 1.250 €. Du erfasst sie einmal.

1. Ordne die Rechnung dem alten Kessel zu. Trage unter **In Betrieb bis** den 30. Juni ein und klicke auf **Nachfolgekessel ab 01.07. anlegen**. Prüfe den Zeitraum, die Wärmeerzeugung und die Schlüssel des Nachfolgers.
2. Prüfe unter **Hauszähler für die Rechnung**, ob der richtige Zähler gewählt ist. Die Ablesungen am Anfang, beim Wechsel und am Ende müssen zum selben Zähler gehören. Ein am letzten Betriebstag erfasster Schlussstand zählt auch als Anfangsstand des Nachfolgers. Ohne hinterlegten Hauszähler kannst du die drei Stände direkt eintragen. Prüfe auch die Zwischenablesungen der Wohnungszähler. Sie bestimmen die Anteile der einzelnen Wohnungen.
3. Stehen auf der Rechnung ein Grundpreis und ein Verbrauchspreis, trägst du den enthaltenen Grundpreis für den gesamten Rechnungszeitraum ein. mietkartei verteilt ihn nach Tagen und den Rest nach Verbrauch. Ohne Grundpreis verteilt sich der Rechnungsbetrag vollständig nach Verbrauch. Bei einem Gaszähler in m³ übernimmt mietkartei die kWh für die Warmwasseraufteilung aus dem Beleg. Fehlen sie dort, ergänze die kWh der gesamten Rechnung.
4. Prüfe den Rechenweg für beide Kessel. Bei Zählerständen von 1.000, 1.600 und 2.000 m³ entfallen 600 m³ auf den alten und 400 m³ auf den neuen Kessel. Ohne Grundpreis sind das 750 € und 500 €. Klicke **In den Entwurf übernehmen**. Beide Anteile führen zum selben Originalbeleg.

Fehlt eine Zwischenablesung, ist sie geschätzt oder sinkt der Stand, prüfe die Messwerte. Für einen durchlaufenden Zähler gelten dieselben Schritte bei mehreren aufeinanderfolgenden Wechseln oder einer Rechnung über die Abrechnungsgrenze. In der angrenzenden Abrechnung wählst du denselben Beleg und Zähler. Wurde der Zähler selbst gewechselt, verwende die getrennten Verbrauchsangaben des Versorgers. Bei Heizöl und Pellets zählt die gelieferte Menge im Lager. Ordne die Lieferung nach Datum zu und erfasse den Restbestand beim Wechsel.

#### Mehrere Heizungen und Hybridanlagen

Versorgen die Heizungen verschiedene Wohnungen, wählst du je Anlage und Beleg den passenden **Abrechnungskreis**.

Wechselst du von einem Gaskessel zu einer Hybridanlage mit Gas und Wärmepumpe, ordne die durchgehende Gasrechnung einmal dem Gaskessel der Hybridanlage zu. Die Zwischenablesung bestimmt auch den Anteil des alten Kessels.

Speisen etwa Gaskessel und Wärmepumpe gemeinsam dieselben Wohnungen, wähle **Hybridanlage mit gemeinsamem Heizkreis**. Erfasse jeden Wärmeerzeuger mit einem eigenen Namen. Wähle je Erzeuger den Wärmezähler am Ausgang oder trage die gemessene abgegebene Wärmemenge ein. Ordne die Brennstoff- und Stromrechnungen dem jeweiligen Erzeuger zu. Den Strom zum Heizen mit der Wärmepumpe erfasst du als **Brennstoff oder Wärme**, den Strom für die Umwälzpumpe als **Betriebsstrom**.

Liefern der Kessel 4.000 kWh und die Wärmepumpe 6.000 kWh Wärme, stehen zusammen 10.000 kWh zur Verfügung. 2.500 kWh für Warmwasser entsprechen 25 % der gemeinsamen Kosten. Der Stromverbrauch der Wärmepumpe geht in die Kosten ein. Für die Quote zählt ihre Wärmeabgabe. Die Korrektur für eine monovalente Wärmepumpe entfällt.

Prüfe bei gemeinsamer Warmwasserbereitung anhand des Messkonzepts, ob die Aufteilung nach abgegebener Wärme für deine Anlage den anerkannten Regeln der Technik entspricht (§ 9 Abs. 1 HeizkostenV). Begründe sie unter **Technische Grundlage der Aufteilung**. Der Text erscheint in der Abrechnung. Für getrennte Wärmeströme mit abweichenden Verteilungsregeln kannst du die fertigen Beträge des Messdienstes je Einheit verwenden.

## 4. Freigeben und zustellen

Stimmt alles, klickst du **Freigeben**. Ab dann ändert sich die Abrechnung nicht mehr, und Nachzahlungen und Guthaben werden auf den Mietkonten gebucht. Für jeden Mietvertrag steht dann ein PDF mit Kostenaufstellung, Umlageschlüsseln, CO₂-Angaben und Vorauszahlungen bereit. Als Anlage hat es ein Prüfprotokoll: eine Seite, die zeigt, worauf die Abrechnung geprüft wurde, etwa Abrechnungszeitraum und Frist, Umlagefähigkeit, Heizkostenverordnung, CO₂-Aufteilung und Nutzungszeitraum.

Die Freigabe verschickt nichts. Lade die PDFs herunter und stell sie deinen Mietern selbst zu, per Post, per E-Mail oder persönlich. Trag danach ein, wann die Abrechnung beim Mieter angekommen ist. Davon hängen zwei Fristen ab:

- **Abrechnungsfrist:** Die Abrechnung muss dem Mieter spätestens zwölf Monate nach Ende des Abrechnungszeitraums zugehen (§ 556 Abs. 3 BGB). Kommt sie später an, kannst du eine Nachzahlung in der Regel nicht mehr verlangen. mietkartei bucht sie dann wieder aus.
- **Einwendungsfrist:** Der Mieter kann bis zum Ende des zwölften Monats nach Zugang Einwände erheben.

Ein Guthaben steht nach der Freigabe als Gutschrift auf dem Mietkonto. Verrechnet der Mieter es mit der nächsten Miete, ist nichts weiter zu tun. Überweist du es ihm, ordnest du die Überweisung unter **Bank** als Miete seinem Mietvertrag zu; mietkartei schlägt den Vertrag vor, wenn der Betrag genau dem Guthaben entspricht. Ohne Kontoauszüge buchst du sie im Mietkonto unter **Zahlung buchen** als Rückzahlung.

Eine Nachzahlung wird 30 Tage nach Zugang fällig. Hast du unter **Einstellungen → Profil** deine IBAN eingetragen, steht neben der Nachzahlung ein GiroCode. Der Mieter scannt ihn mit seiner Banking-App, Empfänger, Betrag und Verwendungszweck sind dann schon ausgefüllt. Weil der Verwendungszweck die Einheit und den Namen des Mieters nennt, ordnet der Bankabgleich die Zahlung von selbst zu.

Will ein Mieter die Belege sehen (§ 259 BGB), lädst du über **Belegpaket (ZIP)** neben der Überschrift „Belege im Zeitraum“ alles in einer Datei herunter: vorn eine Belegübersicht als PDF mit jeder umgelegten Kostenart, dahinter die eingescannten Belege, nummeriert wie in der Übersicht. Belege nicht umlagefähiger Kosten bleiben draußen. Die Schaltfläche erscheint, sobald mindestens ein Beleg eine Datei hat.

## 5. Vorauszahlungen anpassen

Zu jedem Mietvertrag schlägt die Abrechnung eine neue monatliche Vorauszahlung vor, ein Zwölftel der Jahreskosten (§ 560 Abs. 4 BGB). Mit **Vorauszahlung anpassen** übernimmst du sie in den Mietvertrag. Möchte der Mieter unabhängig davon mehr oder weniger vorauszahlen, trägst du den neuen Betrag im Mietvertrag unter **Miethöhe → Änderung ab Datum** ein.

## Fehler entdeckt?

Eine freigegebene Abrechnung bleibt, wie sie ist. Mit **Korrektur erstellen** legst du einen neuen Entwurf mit den aktuellen Belegen an. Nach der Freigabe der Korrektur bucht mietkartei nur den Unterschied zur ersten Version.

## Ausprobieren

In der [Demo](https://demo.mietkartei.de/demo?ziel=abrechnung) liegt eine fertige Abrechnung für ein Beispielhaus; der Link öffnet sie direkt. Dort kannst du jeden Schritt ohne Anmeldung durchklicken. Wie das PDF für einen Mieter aussieht, zeigt die [Muster-Nebenkostenabrechnung](https://mietkartei.de/rechenbeispiele/mieterwechsel/muster-nebenkostenabrechnung.pdf) aus den [Rechenbeispielen](https://mietkartei.de/rechenbeispiele/).
