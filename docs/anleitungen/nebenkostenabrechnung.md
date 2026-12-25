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

Jede Kostenart gibt einen Umlageschlüssel vor: Heizung und Warmwasser nach Verbrauch und Fläche (70/30), alles andere nach Wohnfläche. Brauchst du etwas anderes, etwa Müll nach Personen, änderst du das einmal bei der Kostenart, bevor du die Belege erfasst. Jeder Beleg übernimmt den Schlüssel beim Speichern. Bei Belegen, die du schon erfasst hast, änderst du den Schlüssel im Beleg selbst. Welche Schlüssel es gibt und wann welcher passt, steht unter [Umlageschlüssel](umlageschluessel.md).

## 2. Belege erfassen

Unter **Betriebskosten → Belege → Beleg erfassen** trägst du jede Rechnung ein: Objekt, Kostenart, Zeitraum und Betrag, auf Wunsch mit dem eingescannten Beleg. Die 17 Kostenarten aus § 2 Betriebskostenverordnung sind vorbelegt, etwa Grundsteuer, Wasser, Müllabfuhr, Gebäudeversicherung oder Hausmeister.

Mit **Speichern und nächsten Beleg** bleiben Objekt und Zeitraum für die nächste Rechnung stehen. Ab dem zweiten Jahr bietet dir das Formular die Belege der Vorjahre zum Übernehmen an, sodass du oft nur noch den Betrag änderst.

Vermietest du eine Eigentumswohnung, kommen die Kosten aus der Hausgeldabrechnung des Verwalters. Wie du sie mit Gesamtkosten und Schlüssel der WEG erfasst, steht unter [Eigentumswohnung vermieten](eigentumswohnung.md).

### Rechnungen im Belegeingang prüfen

Öffne **Betriebskosten → Belege → Belegeingang**. Du kannst mehrere Rechnungen auf einmal ablegen oder auf dem Handy ein Foto aufnehmen. Jede Datei darf bis zu 10 MB groß sein. Unter **Aus Dokumente übernehmen** findest du auch noch nicht zugeordnete Dateien, etwa aus der API. Ein Entwurf zählt noch nicht zur Nebenkostenabrechnung. Unter **Aufgaben** siehst du, wie viele Entwürfe auf die Prüfung warten.

1. Vergleiche Lieferant, Rechnungsnummer, Datum und Leistungszeitraum mit dem Original. Bei einer Jahresrechnung mit Abschlägen gehört der **Bruttobetrag für den gesamten Zeitraum** in den Beleg. Die Nachzahlung allein wäre zu wenig.
2. Prüfe Objekt, Kostenart, Umlageschlüssel und die Auswahl **Auf Mieter umlegen**. Vorschläge stammen aus dem Leistungsort, der Beschreibung und früheren Belegen dieses Lieferanten. Ob die Kosten nach deinem Mietvertrag umgelegt werden dürfen, entscheidest du. Bei Heizkosten ergänzt du Verbrauch und CO₂-Daten nach der Übernahme am Beleg.
3. Enthält eine Rechnung mehrere Kostenarten, wähle **Betrag aufteilen**. Gib je Position den Bruttobetrag und die Verteilung an. Die Summe muss centgenau stimmen. Bis zu zehn Positionen teilen sich ein Original, dasselbe Objekt und denselben Zeitraum. Das Belegpaket enthält die Datei einmal. Prüfe vor der Weitergabe, ob das ganze Original für die Belegeinsicht geeignet ist.
4. Bei einem Beleg mit einer Position kannst du passende Ausgaben direkt ankreuzen. Bei mehreren Positionen ordnest du Zahlungen später jeweils am einzelnen Beleg zu. Eine einzelne Ausgabe kann nur mit einem Beleg verknüpft sein.
5. Mit **Beleg übernehmen** erscheint die Rechnung unter **Belege**. **Entwurf speichern** hebt deine Änderungen für später auf. **Nur ablegen** verwirft den Entwurf und behält die Datei unter **Dokumente**.

Der Eingang erkennt identische Dateien auch nach dem Umbenennen, sofern beim Hochladen bereits eine Prüfsumme gespeichert wurde. Die Kombination aus Lieferant und Rechnungsnummer kann im Eingang nur einmal übernommen werden. Bei ähnlichen Belegen vergleiche zuerst Datum, Betrag und Zeitraum.

#### Was wird ausgelesen?

PDFs und Bilder (JPG, PNG, WebP) werden im Browser gelesen. Das gilt auch für eingebettete Rechnungsdaten in ZUGFeRD oder Factur-X. Die deutsche Texterkennung lädt ihre Sprachdaten von deiner mietkartei-Instanz. Sie berücksichtigt bei Scans die ersten drei Seiten, bei PDFs mit Text werden die ersten 15 Seiten gelesen. Reine XML-Rechnungen (UBL oder CII, etwa XRechnung) liest die Instanz aus. Das ist keine Prüfung aller Anforderungen an eine E-Rechnung. Original und Entwurf werden im Konto gespeichert. Es gehen keine Rechnungsdaten an einen externen KI-Dienst.

#### Einen Wert direkt im Original prüfen

Wähle im Formular zum Beispiel den **Bruttobetrag**. Wenn mietkartei die Fundstelle in einem PDF oder Bild zuordnen konnte, markiert die Vorschau sie. Bei einer unsicheren Lesung erscheint zusätzlich ein Hinweis. Auch eine gut lesbare Zahl kann der falsche Betrag sein. Prüfe deshalb, ob die Markierung zur Bruttosumme gehört.

Mit **Bereich markieren** ziehst du einen Rahmen um den Wert. Die Pfeiltasten verschieben ihn, mit Umschalt und Pfeiltasten änderst du seine Größe. Wähle **Bereich auslesen**, prüfe den Vorschlag und korrigiere ihn bei Bedarf. Erst **Wert übernehmen** schreibt ihn ins Formular. Das Original bleibt unverändert. Du kannst einen Wert auch direkt eintippen.

#### Zuordnung und Markierungen merken

Bei einer einzelnen Position kannst du vor der Übernahme **Zuordnung für künftige Rechnungen merken** wählen. Dann schlägt mietkartei bei passendem Lieferanten, Objekt und gleicher Beschreibung Kostenart, Umlageschlüssel, Abrechnungskreis und Umlagefähigkeit vor. Bei PDFs und Bildern kann die Regel außerdem eine korrigierte Schreibweise vorschlagen, wenn derselbe Lesefehler erneut auftritt.

Markierte Bereiche lassen sich für wiederkehrende Layouts als Vorlage verwenden. Wenn die Erkennung genau eine passende Vorlage findet, ergänzt sie daraus fehlende Angaben. Prüfe besonders die markierte Zeile, wenn der Lieferant sein Layout geändert hat. Bei mehreren Vorlagen kannst du einen Bereich selbst auswählen. Unter **Regeln & Vorlagen** kannst du einzelne Markierungen und die gemerkte Schreibweise entfernen, eine Regel bearbeiten, pausieren oder löschen. Eine leere Beschreibung in einer Zuordnungsregel gilt für alle Leistungen des Lieferanten an diesem Objekt.

#### Gleichbleibende Rechnungen automatisch übernehmen

Bei einer passenden XML-Rechnung kannst du bei der ersten Übernahme **Folgerechnungen automatisch übernehmen** einschalten. Das eignet sich zum Beispiel für eine monatliche Gartenpflege zum Festpreis. Die Regel gilt für eine einzelne Leistung über einen vollen Monat, drei Monate oder ein Jahr. Die nächste Rechnung muss unmittelbar anschließen und eine neue Rechnungsnummer haben. Unter anderem müssen Lieferant, Empfänger, Leistungsort, Leistung, Netto, Steuer und Brutto übereinstimmen. Änderungen und unklare Fälle bleiben zur Prüfung im Eingang. Auch Fotos, PDFs und verbrauchsabhängige Kosten prüfst du selbst.

Eine Folgeregel legt keine Zahlung an und verknüpft keine Ausgaben. Unter **Regeln & Vorlagen** kannst du die Verteilung für künftige Rechnungen ändern, die Regel pausieren, wieder aktivieren oder löschen. Die Ansicht zeigt den erwarteten Zeitraum und vergleichbare frühere Belege. Ein geänderter Rechnungsbetrag erfordert eine neue Prüfung. Bearbeitest du die zuletzt mit der Regel verbundene Rechnung, endet diese Regel.

#### Übernommene Rechnungen korrigieren

Öffne unter **Betriebskosten → Belege** eine Position und wähle **Rechnung bearbeiten**. Hier kannst du auch die Rechnungsnummer, die Schreibweise des Lieferanten und alle Positionen gemeinsam korrigieren. Bei einer Änderung von Lieferant oder Nummer prüft mietkartei die Dubletten erneut. Mit **Änderungen speichern** aktualisierst du die gesamte Rechnung. Bestehende Zahlungen bleiben an ihren Positionen. Wenn du das Objekt wechselst oder eine bezahlte Position entfernst, musst du das Lösen dieser Verknüpfungen bestätigen. Die Ausgaben bleiben erhalten.

Bei einer automatisch übernommenen Rechnung kannst du **Übernahme rückgängig machen** wählen. Das Original und die aktuellen Angaben kehren als Entwurf in den Belegeingang zurück. Verknüpfte Zahlungen werden gelöst und eine Folgeregel dieser Rechnung endet. Bei zusätzlichen Dateien, Einzelbeträgen oder Sonderangaben, etwa für Heizkosten oder die WEG, prüfe die Verknüpfungen zuerst direkt am Beleg. Eine freigegebene Abrechnung bleibt unverändert. Wenn sie angepasst werden muss, wähle bei der Abrechnung **Korrektur erstellen**.

#### Frühere Zuordnungen gesammelt ändern

1. Öffne am Beleg **Zuordnung merken und frühere Belege prüfen** oder wähle im Eingang unter **Regeln & Vorlagen** eine Zuordnung aus.
2. Prüfe die Zielwerte und speichere die Regel. Darunter siehst du die bisherigen Zuordnungen passender Belege. Das Speichern allein ändert frühere Belege nicht.
3. Wähle bis zu 30 Belege aus und bestätige **Auswahl aktualisieren**. Die Beträge bleiben erhalten. Belege in freigegebenen Zeiträumen, Belege mit aktiver Folgeregel und bestimmte Sonderfälle sind von der Sammeländerung ausgenommen. Bei zwischenzeitlichen Änderungen prüfst du die Auswahl erneut.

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
