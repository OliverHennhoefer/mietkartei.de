---
title: Nebenkostenabrechnung in mietkartei
description: "Anleitung für die Nebenkostenabrechnung (Betriebskostenabrechnung) in mietkartei: Belege erfassen, Umlageschlüssel wählen, Entwurf prüfen, freigeben und als PDF zustellen."
---

# Nebenkostenabrechnung in mietkartei

Die Nebenkostenabrechnung, genauer Betriebskostenabrechnung, verteilt die Kosten eines Hauses auf die Mieter und verrechnet sie mit den Vorauszahlungen. In mietkartei erfasst du dafür die Rechnungen des Jahres. Den Rest rechnet mietkartei und zeigt zu jedem Betrag den Rechenweg.

![Entwurf einer Betriebskostenabrechnung mit Gesamtkosten, umlagefähigen Kosten, Leerstand, CO₂-Anteil, Nachzahlungen und Guthaben](../assets/screenshots/abrechnung-entwurf.png)

## Bevor du anfängst

Die Abrechnung braucht drei Dinge, die du einmal anlegst und danach jedes Jahr wiederverwendest:

- **Objekt und Einheiten** mit Wohnfläche, unter **Objekte**. Um eine Wohnfläche zu korrigieren, öffne das Objekt und wähle im Reiter **Einheiten** das Stiftsymbol bei der Wohnung. Ändere unter **Größe** die **Fläche in m²** und speichere.
- **Mietverträge** mit Beginn, gegebenenfalls Ende, Personenzahl und monatlicher Vorauszahlung auf Betriebs- und Heizkosten, unter **Mietverträge**.
- **Zähler und Zählerstände**, falls du Kosten nach Verbrauch verteilst, im Objekt unter **Zähler**.

Heizt ein Mieter mit einer Etagenheizung und hat einen eigenen Gas- oder Wärmevertrag, wählst du im Mietvertrag bei **Heizkosten** „Mieter zahlt direkt an den Versorger“. Der Vertrag hat dann keine Heizkostenvorauszahlung, und die Abrechnung sagt dem Mieter, dass Gas und Wärme nicht enthalten sind. Die Wartung der Therme erfasst du unter der Kostenart Heizung (§ 2 Nr. 4d Betriebskostenverordnung); sie wird mit den Betriebskosten abgerechnet. Hängen andere Wohnungen an einer Zentralheizung, nimmst du die Wohnung über einen Abrechnungskreis aus deren Brennstoffkosten heraus; sonst weist der Entwurf darauf hin. Den Anteil des Vermieters an den CO₂-Kosten aus dem Gasvertrag des Mieters teilst du im Mietvertrag unter **CO₂** auf.

Die gezahlten Vorauszahlungen liest mietkartei aus dem Mietkonto. Wenn du deine [Kontoauszüge importierst](kontoauszuege-importieren.md), stimmen sie ohne weitere Arbeit.

Hast du die letzte Abrechnung mit dem kostenlosen Rechner erstellt und dort als Datei gespeichert, übernimmst du sie unter **Einstellungen → Datenübernahme → Abrechnung aus dem kostenlosen Rechner**. mietkartei legt daraus das Objekt mit seinen Einheiten an, dazu die Mieter, die Mietverträge, die Belege mit ihren Umlageschlüsseln und die Verbräuche als Zählerstände. Die Abrechnung erscheint als Entwurf und rechnet dasselbe wie der Rechner. Die Mietkonten beginnen mit dem laufenden Monat. Die Kaltmiete trägst du im Mietvertrag nach.

### Englische Übersetzung beilegen

Wähle im Mietvertrag unter **Schreiben und Notizen → Sprache für Schreiben** die Option **Deutsch + Englisch**. Die Abrechnung enthält dann nach dem deutschen Schreiben und dem Prüfprotokoll eine englische Übersetzung mit denselben Beträgen und Rechenschritten. Die deutsche Fassung bleibt maßgeblich. Eigene Bezeichnungen und Freitexte bleiben erhalten.

Die Voreinstellung ist **Deutsch**. Die Auswahl gilt für diesen Mietvertrag und wird bei der Freigabe mit der Abrechnung gespeichert. Eine spätere Änderung der Sprache lässt bereits freigegebene Abrechnungen unverändert.

### Eichfrist eines Zählers prüfen

Im Objekt unter **Zähler** kannst du beim Anlegen oder unter **Stände → Bearbeiten** für jeden Gebäude- und Wohnungszähler eine Frist hinterlegen.

- **Eichfrist laut Nachweis bis** übernimmt das genaue Datum aus den Unterlagen. Es hat Vorrang, auch bei einer [Verlängerung durch Stichproben](https://www.gesetze-im-internet.de/messev/__35.html) oder einem vorzeitigen Ende.
- **Regelfrist ab** nutzt du für einen Vorschlag, wenn du den Fristbeginn bei einem üblichen Kalt- oder Warmwasserzähler in m³ oder einem Wärmezähler in kWh oder MWh kennst. Bei einem neuen, konformitätsbewerteten Zähler gilt das Jahr des Inverkehrbringens. Dafür wird das Kennzeichnungsjahr vermutet. Bei einer rechtzeitigen Nacheichung zählt das Eichjahr. Das Einbaujahr allein reicht nicht.

Trägt ein Warmwasserzähler die Kennzeichnung **M22** und wurde er erst 2024 eingebaut, ergibt sich im Regelfall aus 2022 der Vorschlag **31.12.2028**. Die sechs Jahre enden zum Jahresende ([§ 37 MessEG](https://www.gesetze-im-internet.de/messeg/__37.html), [§ 34 Abs. 1 und 2 MessEV](https://www.gesetze-im-internet.de/messev/__34.html) und [Anlage 7 Nr. 5.5.1, 5.5.2 und 7.1](https://www.gesetze-im-internet.de/messev/anlage_7.html)).

Vorschläge gibt es ab 2022. Für 2021 fehlt bei einer bloßen Jahresangabe der genaue Tag zur Einordnung der Änderung vom 3. November 2021. Frage bei älteren oder besonderen Geräten, verspäteter Eichung oder unklarem Fristbeginn den Messdienst nach dem genauen Fristende. Für Heizkostenverteiler am Heizkörper gilt diese Regelfrist nicht.

Unter **Termine & Fristen → Fristen** führt **Eichfrist prüfen** zum Zähler. Wähle **Alle**, um auch spätere Termine zu sehen. [Erinnerungen](benachrichtigungen.md) lassen sich verschieben oder ausblenden. Die Frist am Zähler und eigene Aufgaben bleiben dabei unverändert. Leerst du beide Felder, entfällt die Erinnerung. Beim Austausch erfasst du den Ausbau und legst den neuen Zähler mit eigenen Angaben an. Die alten Zählerstände und Abrechnungen bleiben erhalten.

## 1. Umlageschlüssel prüfen

Für Heizung und Warmwasser ist jeweils ein Schlüssel nach Verbrauch und Fläche (70/30) voreingestellt. Bei einer **verbundenen Heizungs- und Warmwasserversorgung** wählst du im Beleg den Heizschlüssel und trennst die Kosten später im Entwurf. Liegen fertige Beträge vom Messdienst vor, wählst du **Beträge je Einheit**.

Für die übrigen üblichen Kostenarten ist die Wohnfläche voreingestellt. Brauchst du etwas anderes, etwa Müll nach Personen, änderst du das einmal bei der Kostenart, bevor du die Belege erfasst. Jeder Beleg übernimmt den Schlüssel beim Speichern. Bei Belegen, die du schon erfasst hast, änderst du den Schlüssel im Beleg selbst. Welche Schlüssel es gibt und wann welcher passt, steht unter [Umlageschlüssel](umlageschluessel.md).

## 2. Belege erfassen

Unter **Betriebskosten → Belege → Beleg erfassen** trägst du jede Rechnung ein: Objekt, Kostenart, Zeitraum und Betrag, auf Wunsch mit dem eingescannten Beleg. Die 17 Kostenarten aus § 2 Betriebskostenverordnung sind vorbelegt, etwa Grundsteuer, Wasser, Müllabfuhr, Gebäudeversicherung oder Hausmeister.

Mit **Speichern und nächsten Beleg** bleiben Objekt und Zeitraum für die nächste Rechnung stehen. Unter **Vom Vorjahr übernehmen** kannst du jeden Beleg desselben Objekts und derselben Kostenart auswählen, dessen Zeitraum im Vorjahr beginnt. Bei einer [Eigentumswohnung](eigentumswohnung.md#schlussel-der-weg-hinterlegen) übernimmt das Formular auch die Gesamtkosten der WEG und die Zahlen zum Schlüssel der WEG und zum vereinbarten Schlüssel laut Mietvertrag. Prüfe sie anhand der aktuellen Hausgeldabrechnung.

Vermietest du eine Eigentumswohnung, kommen die Kosten aus der Hausgeldabrechnung des Verwalters. Wie du sie mit Gesamtkosten und Schlüssel der WEG erfasst, steht unter [Eigentumswohnung vermieten](eigentumswohnung.md).

### Belegeingang für Rechnungen

Erfasst du etwa Heizung und Warmwasser als getrennte Belege, kannst du [dieselbe Rechnung beiden Belegen zuordnen](dokumente.md#eine-rechnung-fur-mehrere-belege). Im Belegpaket steht die Datei einmal, die weiteren Positionen verweisen auf sie.

Unter **Betriebskosten → Belege → Belegeingang** kannst du Rechnungen als PDF, JPG, PNG, WebP oder E-Rechnung (UBL, CII, ZUGFeRD) hochladen oder noch nicht zugeordnete Dateien aus **Dokumente** übernehmen. Dein Browser liest den Text und bei Scans auch die ersten drei Seiten per Texterkennung lokal aus.

Prüfe die vorgeschlagenen Werte direkt neben dem Original. mietkartei warnt bei doppelten Dateien oder Rechnungsnummern, überlappenden Zeiträumen und starken Betragsabweichungen und bietet passende offene Ausgaben zum Verknüpfen an. Erst mit **Als Beleg übernehmen** wird der Beleg angelegt; mit **Nur ablegen** wandert die Datei zurück in **Dokumente**.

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

Unter **Aufgaben → Betriebskostenabrechnungen** wählst du einen vorhandenen Entwurf nach Objekt, Zeitraum und Version aus. Mit **Entwurf prüfen** siehst du dieselbe Prüfliste wie im Entwurf. Der erste Link führt dich direkt zum nächsten offenen Punkt. Über **Hilfe** öffnest du die passende Anleitung.

- **Freigabe blockiert** bedeutet, dass du zum Beispiel noch einen Zählerstand ergänzen oder das Ende des Zeitraums abwarten musst.
- **Bestätigungen** gibst du im Entwurf ab. Prüfe etwa nach einem Auszug die Anschrift für jedes betroffene Schreiben.
- **Hinweise** verhindern die Freigabe nicht. Ein gemeinsames Problem beim Zahlungsweg zählt einmal für alle betroffenen Mietverträge. Jede Reihe wiederkehrender Zahlungen ohne Beleg zählt einmal. Fehlt bei einem erfassten Beleg nur die Datei für das Belegpaket, kannst du sie freiwillig ergänzen.

Bei mehreren gleichartigen Punkten führt der Link zum ersten. Öffne nach der Korrektur die Prüfliste erneut. Ausgeblendete Hinweise zählen nur für dich nicht mehr mit.

In **Fällige Abrechnungen** führt jede Frist zum passenden Objekt und Zeitraum. Einen vorhandenen Entwurf kannst du direkt öffnen. Fehlt der erste Beleg, kannst du das Vorjahr auch schon im Januar im Belegfilter wählen. Sind Vorauszahlungen geleistet und im Zeitraum gar keine Belege erfasst, erfordert die Freigabe eine ausdrückliche Bestätigung und eine Begründung.

Bei einem durchgehend eingebauten Zähler nutzt mietkartei denselben Stand für den Abschluss am 31. Dezember und den Beginn am 1. Januar. Liegt die nächste Ablesung erst am 4. Januar vor, wird der Jahresendstand mit der vorherigen Ablesung interpoliert. Trage einen tatsächlich gemessenen Stichtagswert ein, wenn er vorliegt.

Unter **Betriebskosten → Abrechnungen** klickst du **Abrechnung erstellen**, wählst Objekt und Zeitraum und klickst **Entwurf erstellen**. Der Zeitraum darf höchstens zwölf Monate lang sein.

Der Entwurf zeigt zuerst das Ergebnis je Mietvertrag. Suche nach Name oder Einheit. Beim Mieterwechsel unterscheidest du die Verträge am Namen und am Nutzungszeitraum. Unter **Rechenweg** siehst du die einzelnen Kosten, die Umlageschlüssel und die geleisteten Vorauszahlungen. Unter **Kosten und Belege** klappst du die Summen für das gesamte Objekt und die Belege im Zeitraum auf. Dort findest du auch die Anteile für Leerstand und CO₂.

Öffne am Mietvertrag die **PDF-Vorschau**. Sie zeigt das Schreiben so, wie es bei einer Freigabe heute aussehen würde. Dabei berücksichtigt sie auch deine Auswahl bei **Verspätung nicht zu vertreten**. Jede Seite trägt den Aufdruck **ENTWURF**, auch das Prüfprotokoll und die englische Übersetzung. Die Vorschau speichert kein Ergebnis und bucht nichts auf dem Mietkonto.

Die **Kostenaufstellung** im PDF folgt den Nummern in § 2 BetrKV. Belege derselben Kostenart mit gleichem Umlageschlüssel und Abrechnungskreis stehen zusammen in einer Zeile, etwa **Gartenpflege (3 Belege)**. Dafür addiert mietkartei die bereits auf Cent verteilten Einzelbeträge. Positionen mit CO₂-Aufteilung, WEG-Angaben, festen Beträgen je Einheit, Aufteilung auf WG-Zimmer oder eigener Heizkostenberechnung bleiben einzeln. Die Bescheinigung nach § 35a EStG führt die Arbeitskosten weiterhin je Beleg auf.

Fasst das PDF Belege zusammen oder reicht ein Beleg über den Abrechnungszeitraum hinaus, enthält es die **Anlage Belegübersicht**. Dort stehen zu jedem Beleg der ursprüngliche Zeitraum, der Rechnungsbetrag, die Tage im Abrechnungszeitraum, die Kosten für diese Tage und der Anteil des Mieters. Unterscheiden sich etwa die Personentage zweier Rechnungen, siehst du die Verteilung für jeden Zeitraum einzeln. Bei einer Versicherung über 900 € vom 1. April 2024 bis zum 31. März 2025 entfallen auf die Abrechnung 2025 beispielsweise 90 von 365 Tagen und damit 221,92 €. Früher freigegebene Abrechnungen behalten beim erneuten Drucken ihre bisherige Darstellung.

**Prüfung und Freigabe** führt dich zu den Hinweisen und den nächsten Schritten. Auch wenn du die Liste filterst, bleiben ungeprüfte Anschriften nach Vertragsende sichtbar. Die Freigabe gilt immer für alle Mietverträge der Abrechnung.

Dabei gilt:

- **Tagesgenau:** Zieht ein Mieter im Mai aus, trägt er die Kosten bis zu seinem Auszugstag, der Nachmieter ab seinem Einzug. Steht die Wohnung dazwischen leer, trägst du diesen Anteil selbst.
- **Personen über die Zeit:** Ändert sich die Personenzahl im Jahr, rechnet mietkartei mit Personentagen.
- **CO₂-Kosten:** Bei Heizöl und Erdgas teilt mietkartei die CO₂-Kosten nach dem Stufenmodell des CO₂-Kostenaufteilungsgesetzes auf. Mehr dazu steht im Artikel [CO₂-Kosten aufteilen](https://mietkartei.de/ratgeber/co2-kosten-aufteilen/).
- **Hinweise** führen dich zum Beispiel direkt zum fehlenden Zählerstand. Mit dem x blendest du einen geprüften Hinweis nur für dich aus. Das gilt auch bei einer Korrektur für dasselbe Objekt und denselben Zeitraum. Ändert sich nur der Wortlaut, bleibt der Hinweis ausgeblendet. Ändert sich der geprüfte Wert oder betrifft der Hinweis einen anderen Mietvertrag, siehst du ihn wieder. Mit **wieder anzeigen** holst du ausgeblendete Hinweise zurück. Was die Freigabe blockiert, bleibt immer sichtbar.
- **Vergleich mit dem Mieterbund:** Liegt eine Kostenart je m² und Monat bei mehr als dem Doppelten des Werts aus dem Betriebskostenspiegel des Deutschen Mieterbunds, nennt der Entwurf beide Werte, etwa „Hauswart: 0,54 € je m² und Monat, der Betriebskostenspiegel nennt 0,21 €“. Das ist kein Fehler, aber die Stelle, nach der Mieter zuerst fragen. Die Grundsteuer ist ausgenommen, sie hängt am Hebesatz der Gemeinde.
- **WG-Zimmer:** Bei einzeln vermieteten Zimmern einer Wohnung zählt die Wohnung im Haus einmal; ihren Anteil teilst du über die hinterlegte Zimmerverteilung auf Verträge und Leerstand auf. Heiz- und Verbrauchskosten erfordern zusätzlich dokumentierte [Nachweise je Zimmer](mietvertrag.md#heizkosten-warmwasser-und-nachweise). Details stehen unter [Betriebskosten auf Zimmer verteilen](mietvertrag.md#betriebskosten-auf-zimmer-verteilen).

Gibt es für das Objekt schon eine freigegebene Abrechnung aus einem früheren Zeitraum, steht unter den Belegen der **Vergleich mit dem Vorjahr**: die umlagefähigen Kosten je Kostenart in beiden Jahren und die Veränderung in Prozent. Große Sprünge sind die Stellen, nach denen Mieter zuerst fragen. Derselbe Vergleich steht im PDF für den Mieter, beschränkt auf die Kostenarten, die ihn betreffen.

Ein Entwurf rechnet bei jedem Öffnen neu. Fehlt ein Beleg, trägst du ihn nach und öffnest den Entwurf wieder.

### Heizkosten einer eigenen Anlage aufteilen

Im Entwurf öffnest du **Heizkosten aufteilen**. Wähle die Anlage und ordne ihr die vorhandenen Heizkostenbelege zu. Ab dem zweiten Jahr sind Energieträger, Verfahren und Schlüssel aus der letzten freigegebenen Abrechnung vorbelegt. Prüfe die Angaben und ordne die neuen Belege zu. Bei einer gemeinsamen Gasrechnung für Heizung und Warmwasser sind es drei Schritte.

1. Wähle **Brennstoff oder Wärme** für die Gasrechnung. Stehen die Kilowattstunden schon im Beleg, kannst du den Gesamtverbrauch leer lassen.
2. Wähle den Wärmezähler für die Warmwasserbereitung am Haus oder gib seine gemessene Wärmemenge ein. Die Warmwasserzähler der Wohnungen messen dagegen, wie viele Kubikmeter jede Wohnung verbraucht hat.
3. Prüfe die beiden Schlüssel für Heizung und Warmwasser und klicke **In den Entwurf übernehmen**. Auf dem Entwurf zeigt ein Klick auf den Anlagennamen den Rechenweg. Im PDF sieht jeder Mieter die Berechnung für seine Anlage.

Bei einer **Wärmepumpe** gibst du für die Abrechnung mit Wärmezähler die insgesamt abgegebene Wärme in kWh ein. Für die Ersatzberechnung zählt der Stromverbrauch der Wärmepumpe. Wechselst du zwischen Messung und Ersatzberechnung, leert mietkartei das Feld. Den Stromverbrauch kann mietkartei aus den Belegen übernehmen, wenn alle Stromrechnungen die kWh enthalten.

#### Beispiel

Die gemeinsamen Kosten betragen nach Abzug des CO₂-Anteils des Vermieters 1.500 €. Von 15.000 kWh entfallen 3.000 kWh auf Warmwasser. Das sind 20 %. Damit gehen 300 € in die Warmwasserabrechnung und 1.200 € in die Heizkostenabrechnung. Eine zusätzliche Rechnung über 80 € nur für die Heizung erhöht allein den Heizkostenanteil auf 1.280 €. Erst jetzt kommen die beiden Umlageschlüssel zum Einsatz.

Bei unzumutbar hohem Messaufwand erlaubt [§ 9 Abs. 2 HeizkostenV](https://www.gesetze-im-internet.de/heizkostenv/__9.html) die Ersatzberechnung aus gemessenem Warmwasservolumen und mittlerer Temperatur. Fehlen ausnahmsweise beide Messmöglichkeiten, kannst du die versorgte Wohn- oder Nutzfläche verwenden (32 kWh je m² und Jahr, bei kürzeren Abrechnungszeiträumen zeitanteilig). Gib jeweils den Grund an. Er erscheint im Mieter-PDF. Die Faktoren für brennwertbezogenes Erdgas (× 1,11), gewerbliche Wärmelieferung (÷ 1,15) und monovalente Wärmepumpen (× 0,30 auf den Stromverbrauch) gelten nur für diese Ersatzberechnungen. Für die Verteilung in den Wohnungen brauchst du weiterhin Verbrauchswerte.

#### Heizöl und Pellets

Erfasse jede Lieferung mit ihrem Rechnungsbetrag als Beleg. Trage unter **Zeitraum von** und **Zeitraum bis** jeweils den Liefertag ein. So bleibt die Lieferung in einer einzigen Abrechnung, auch wenn dein Abrechnungsjahr vom Kalenderjahr abweicht.

Ergänze bei der Anlage Lieferdatum und Menge, den Anfangsbestand mit seinem Wert und den gemessenen Endbestand. Nutze den Heizwert des Lieferanten. Fehlt er, sind für Heizöl EL 10 kWh/l und für Holzpellets 5 kWh/kg vorbelegt. mietkartei verbraucht die ältesten Vorräte zuerst (FIFO). Hast du beispielsweise 100 l zu 0,90 € und kaufst 1.000 l zu 1,20 € hinzu, kosten die verbrauchten 800 l bei 300 l Restbestand genau 930 €. Die restlichen 360 € bleiben im Tank.

Schließt der neue Zeitraum direkt an die letzte freigegebene Abrechnung an, sind die Restposten bei gleichem Brennstoff und Abrechnungskreis als Anfangsbestand vorbelegt. Prüfe Mengen, Werte und CO₂-Angaben und klicke **In den Entwurf übernehmen**. Fehlt bei vorhandenem Restbestand der Anfangsbestand, weist dich der Entwurf darauf hin. Bei einer zeitlichen Lücke trägst du den tatsächlichen Anfangsbestand selbst ein. Bereits gespeicherte Angaben bleiben beim erneuten Öffnen erhalten.

#### Betriebsstrom

Eine eigene Rechnung für den Betriebsstrom ordnest du als Heizkostenbeleg mit der Verwendung **Betriebsstrom** zu. Steht der Strom für die Heizung auf der Rechnung für die Beleuchtung, wähle diesen Beleg. Gib die gesamten kWh an und wähle den Stromzähler der Heizung oder trage dessen Verbrauch ein. Bei 200 von 1.000 kWh und 300 € Gesamtkosten gehen 60 € an die Anlage. Die übrigen 240 € werden nach dem bisherigen Schlüssel für Beleuchtung verteilt. Erstelle dafür keinen zweiten Beleg.

#### Mehrere Anlagen

Für gleichzeitig betriebene Anlagen brauchst du getrennte Abrechnungskreise mit den jeweils versorgten Wohnungen. Wähle den betreffenden Kreis schon am Beleg. Ein Kesseltausch im laufenden Jahr sowie parallele Wärmeerzeuger (etwa Hybridanlagen) folgen in einer separaten Erweiterung.

## 4. Freigeben und zustellen

Unter **Empfänger im PDF** siehst du für jeden Mietvertrag, wen das Schreiben nennt und welche Anschrift es trägt. Hat der Vertrag schon geendet, prüfe die Anschrift besonders sorgfältig. Fehlt die Postanschrift, steht im PDF die Objektadresse. Ein Brief dorthin könnte beim Nachmieter ankommen.

Die PDF-Schrift kann manche Zeichen nur näherungsweise darstellen. Aus „Yılmaz“ wird zum Beispiel „Yilmaz“. Für Zeichen ohne passenden Ersatz steht im PDF ein Fragezeichen. Die Vorschau zeigt dir in beiden Fällen auch die ursprüngliche Schreibweise. Die Mieterdaten bleiben unverändert.

Über **Postanschrift … bearbeiten** trägst du die neue Adresse beim Mieter ein. Nach dem Speichern öffnet sich der Entwurf wieder. Fehlt die Anschrift, ist sie unvollständig oder entspricht sie der Objektadresse, musst du sie bei der Freigabe einzeln bestätigen. Das kann etwa sinnvoll sein, wenn der Mieter im selben Haus umgezogen ist oder du ihm die Abrechnung persönlich übergibst. Spätere Änderungen beim Mieter ändern das freigegebene PDF nicht.

Stimmt alles, klickst du **Freigeben**. Ab dann ändert sich die Abrechnung nicht mehr, und Nachzahlungen und Guthaben werden auf den Mietkonten gebucht. Für jeden Mietvertrag steht dann ein PDF mit Kostenaufstellung, Umlageschlüsseln, CO₂-Angaben und Vorauszahlungen bereit. Als Anlage hat es ein Prüfprotokoll: eine Seite, die zeigt, worauf die Abrechnung geprüft wurde, etwa Abrechnungszeitraum und Frist, Umlagefähigkeit, Heizkostenverordnung, CO₂-Aufteilung und Nutzungszeitraum.

Bei [Cloudflare D1](https://developers.cloudflare.com/d1/platform/limits/) gilt die Speichergrenze von 2 MB für das Objekt und für jeden Mietvertrag getrennt. Überschreitet ein Ergebnis diese Grenze, nennt die Meldung das betroffene Objekt oder den Mietvertrag. Der Entwurf bleibt erhalten. Nachzahlungen und Guthaben werden noch nicht gebucht. Prüfe, ob du lange Belegbeschreibungen kürzen kannst. Die Dateien im Belegpaket zählen dabei nicht mit.

Unter **Aufgaben** führt beispielsweise **Gartenstraße 12 · 4 offene Zustellungen** direkt zu den vier Mietverträgen ohne erfasstes Zugangsdatum. Achte auf Zeitraum und Version. Solange eine Korrektur noch ein Entwurf ist, erfasst du den Zugang der bisherigen Fassung. Nach Freigabe der Korrektur zählt die Liste die Zustellungen der neuen Fassung. Das Datum allein ist kein Nachweis für den Zugang.

Nach der Freigabe öffnest du das **PDF** direkt beim jeweiligen Mietvertrag. **Nur offene Zustellungen** zeigt die Verträge dieser Version, für die noch kein Zugang erfasst ist. Über **Filter zurücksetzen** siehst du wieder alle. Ein gespeichertes Datum kannst du unter **Zugangsdatum berichtigen** ändern.

Die Freigabe verschickt nichts. Lade die PDFs herunter und stell sie deinen Mietern selbst zu, per Post, per E-Mail oder persönlich. Trag danach ein, wann die Abrechnung beim Mieter angekommen ist. Davon hängen zwei Fristen ab:

- **Abrechnungsfrist:** Die Abrechnung muss dem Mieter spätestens zwölf Monate nach Ende des Abrechnungszeitraums zugehen (§ 556 Abs. 3 BGB). Kommt sie später an, kannst du eine Nachzahlung in der Regel nicht mehr verlangen. mietkartei bucht sie dann wieder aus.
- **Einwendungsfrist:** Der Mieter kann bis zum Ende des zwölften Monats nach Zugang Einwände erheben.

Sobald du den Zugang eingetragen hast, führt **Belege und Anliegen im Mieterportal** beim jeweiligen Mietvertrag zur zugestellten Fassung. Dort kannst du [einzelne Dateien freigeben und Rückfragen beantworten](mieterportal.md). **Abrechnung öffnen** bringt dich zum selben Mietvertrag in dieser Fassung zurück. Der Aufruf erstellt keinen Portallink und verschickt nichts.

Erfasst du den Zugang erst nach der Abrechnungsfrist, trägst du das tatsächliche Datum selbst ein. Bei einer verspäteten Zustellung prüfst und bestätigst du die Auswirkung auf das Mietkonto. Geht eine Korrektur erst nach Fristablauf zu, bleibt in der Regel die letzte rechtzeitig zugestellte Fassung die Obergrenze für die Nachzahlung. Ein dort ausgewiesenes Guthaben bleibt mindestens in dieser Höhe erhalten. War das Datum falsch, kannst du es an der aktuellen Fassung berichtigen. Das Änderungsprotokoll hält die Berichtigung fest. Die ursprüngliche Buchung und ihr Storno bleiben im Mietkonto nachvollziehbar.

Ein neu abgerufenes PDF und ein etwaiger GiroCode berücksichtigen den verbleibenden Anspruch. Bereits heruntergeladene Dokumente ändern sich dadurch nicht. Prüfe vor dem erneuten Versand die aktuelle Fassung.

Am Dateinamen erkennst du Objekt, Einheit und Abrechnungszeitraum. Bei einem Mieterwechsel zeigt dir der Nutzungszeitraum, welches PDF zu welchem Mietvertrag gehört. Die Kennung hinter der Versionsnummer bleibt gleich, auch wenn sich die Nachzahlung durch eine verspätete Zustellung ändert. Die erste Korrektur der Abrechnung trägt `V2` und erhält eine neue Kennung.

Ein Guthaben steht nach der Freigabe als Gutschrift auf dem Mietkonto. Verrechnet der Mieter es mit der nächsten Miete, ist nichts weiter zu tun. Überweist du es ihm, ordnest du die Überweisung unter **Bank** als Miete seinem Mietvertrag zu; mietkartei schlägt den Vertrag vor, wenn der Betrag genau dem Guthaben entspricht. Ohne Kontoauszüge buchst du sie im Mietkonto unter **Zahlung buchen** als Rückzahlung.

Eine Nachzahlung wird 30 Tage nach Zugang fällig. Unter **Zahlungswege im PDF** siehst du vor der Freigabe den Betrag, den Kontoinhaber und die IBAN für jede Überweisung. Bei einem Mieterwechsel erkennst du die Abrechnung an der Einheit, dem Namen und dem Nutzungszeitraum. Nach Ablauf der Abrechnungsfrist kann der verlangte Betrag kleiner sein als das rechnerische Ergebnis. Prüfe auch die Auswirkung von **Verspätung nicht zu vertreten**, falls das auf dich zutrifft.

Der GiroCode füllt in der Banking-App des Mieters Empfänger, IBAN, Betrag und Verwendungszweck aus. Ist etwa der Name des Kontoinhabers zu lang für einen GiroCode, enthält das PDF die vollständigen Überweisungsdaten ohne Code. Der Verwendungszweck mit Einheit und Mietername hilft beim Bankabgleich.

### Mietkonto für Überweisungen

Unter **Bank → Konten** legst du als Kontoinhaber die Bankverbindungen an. Wähle beim Objekt unter **Einheiten → Mietkonto für Überweisungen** das passende Konto aus. Soll ein Mieter auf ein anderes Konto zahlen, wähle es in der **Übersicht** seines Mietvertrags. Diese Auswahl hat Vorrang. Bei nur einem Konto verwendet mietkartei es automatisch.

Fehlt ein eindeutiges Mietkonto oder der Kontoinhaber, siehst du alle betroffenen Mietverträge zusammen. Als Kontoinhaber kannst du direkt ein Mietkonto anlegen, es zuordnen oder den Empfängernamen prüfen. Auch eine ungültige IBAN oder ein Name, den das PDF nur mit anderen Zeichen drucken könnte, führt zu einem Hinweis.

Du kannst die Abrechnung trotzdem freigeben. Im PDF stehen dann der Betrag und die Frist mit der Bitte, den Zahlungsweg mit dir abzustimmen. Es enthält keine Überweisungsaufforderung, IBAN oder GiroCode. Die Buchungen auf den Mietkonten bleiben gleich.

Ändern sich die Zahlungsangaben vor der Freigabe, lade den Entwurf neu und prüfe sie erneut. Eine spätere Änderung des Mietkontos ändert den Zahlungsweg in einer bereits freigegebenen Fassung nicht. Eine Korrektur nutzt die aktuelle Zuordnung. Sie gilt auch für Mahnungen und Restforderungen nach einer Kautionsabrechnung. Als Absender nutzt die Abrechnung den Absender des Objekts oder den Standard-Absender aus dem Profil.

Beim Update und beim Einlesen einer älteren Sicherung übernimmt mietkartei eine bisher im Profil gespeicherte IBAN unter **Bank → Konten**. Ist die IBAN dort schon vorhanden, bleiben die Kontodaten erhalten. Fehlte im Profil der Name, klicke auf die Bankverbindung und ergänze den Kontoinhaber. Bis dahin bleiben IBAN und GiroCode im Schreiben leer. Prüfe bei mehreren Konten die Zuordnung vor dem ersten Schreiben.

Wenn du Mieten von Hand buchst, kannst du am Objekt oder Mietvertrag **Mietkonto für Briefe anlegen** wählen. Dann erhältst du weiterhin Hinweise auf ausbleibende Mieten. Erst nach dem ersten importierten Umsatz oder Bankabruf berücksichtigt mietkartei den Stand der Bankdaten.

Will ein Mieter die Belege sehen (§ 259 BGB), lädst du über **Belegpaket (ZIP)** neben der Überschrift „Kosten und Belege“ alles in einer Datei herunter. Die Belegübersicht im Paket zeigt für das ganze Objekt die umgelegten Kosten mit Belegzeitraum, Rechnungsbetrag, Tagen und Kosten im Abrechnungszeitraum. Die eingescannten Belege sind wie in der Übersicht nummeriert. Belege nicht umlagefähiger Kosten bleiben draußen. Die Schaltfläche erscheint, sobald mindestens ein Beleg eine Datei hat.

## 5. Vorauszahlungen anpassen

Nach der Freigabe kannst du für einen laufenden Mietvertrag die monatliche Vorauszahlung prüfen (§ 560 Abs. 4 BGB). Für zwölf Monate entspricht der Vorschlag einem Zwölftel der Kosten. Bei einem kürzeren Zeitraum, etwa nach einem Einzug, kommt es darauf an, welche Monate der Mieter in der Wohnung gewohnt hat.

Öffne die **Heizkostenprognose** beim Mietvertrag. Für die verbrauchsabhängigen Kosten der Raumwärme verwendet mietkartei Gradtagszahlen. Sie geben an, welcher Anteil des jährlichen Heizbedarfs auf die einzelnen Monate entfällt. Grundkosten, Warmwasser und die übrigen Betriebskosten rechnet mietkartei nach Tagen hoch.

**Beispiel mit fiktiven Beträgen.** Auf Januar bis April entfallen 53 % des Heizbedarfs eines Jahres. Hat der Mieter in dieser Zeit 636 € an Verbrauchskosten für Raumwärme, ergibt das geschätzt 1.200 € im Jahr und 100 € im Monat. Steigen seine Kosten laut neuem Tarif um 120 € im Jahr, trägst du unter **Bekannte Preisänderung** den Betrag 120,00 ein. Der monatliche Vorschlag steigt auf 110 €. Bei einer Preissenkung gibst du den Betrag mit Minuszeichen ein.

Bei einem Teiljahr braucht mietkartei den Verbrauchsanteil für Raumwärme. Er lässt sich weder aus dem Gesamtbetrag des Messdienstes noch aus der Wohnfläche ablesen. Prüfe den Beleg und trage den Teilbetrag unter **Davon Raumwärme nach Verbrauch** ein. Gib **0,00** nur ein, wenn der offene Betrag vollständig auf Grundkosten und Warmwasser entfällt. Bei einem vollen Jahr siehst du auch die Heizkosten ohne Aufteilung. Sie gehen mit ihrem gesamten Betrag in die Rechnung ein.

Fehlt die Aufteilung für ein Teiljahr oder umfasst die Mietzeit weniger als 28 Tage, bleibt der Heizkostenvorschlag offen. Das gilt auch, wenn du Verbrauchskosten für Raumwärme aus einem Zeitraum mit höchstens 4 % des jährlichen Heizbedarfs hochrechnen würdest, etwa Juni bis August. Diese Grenzen gelten nur für die Schätzung. Die Betriebskostenvorauszahlung kannst du trotzdem anpassen. Enthält die Abrechnung nur Betriebskosten und ist laut aktuell gültigem Mietvertrag keine Heizkostenvorauszahlung fällig, siehst du nur den Betriebskostenvorschlag.

**Vorauszahlung anpassen** öffnet die Miethöhe mit den vorgeschlagenen Beträgen. Prüfe Betrag und Beginn, bevor du die Änderung speicherst. Die Vorschau verändert weder die freigegebene Abrechnung noch den Mietvertrag. Möchte der Mieter unabhängig davon mehr oder weniger vorauszahlen, trägst du den neuen Betrag im Mietvertrag unter **Miethöhe → Änderung ab Datum** ein.

## Fehler entdeckt?

Eine freigegebene Abrechnung bleibt, wie sie ist. Mit **Korrektur erstellen** legst du einen neuen Entwurf mit den aktuellen Belegen an. Nach der Freigabe der Korrektur bucht mietkartei nur den Unterschied zur ersten Version.

## Ausprobieren

In der [Demo](https://demo.mietkartei.de/demo?ziel=abrechnung) liegt eine fertige Abrechnung für ein Beispielhaus; der Link öffnet sie direkt. Dort kannst du jeden Schritt ohne Anmeldung durchklicken. Wie das PDF für einen Mieter aussieht, zeigt die [Muster-Nebenkostenabrechnung](https://mietkartei.de/rechenbeispiele/mieterwechsel/muster-nebenkostenabrechnung.pdf) aus den [Rechenbeispielen](https://mietkartei.de/rechenbeispiele/).

## Abrechnungen mit einem KI-Assistenten prüfen

Ist der Hilfe-Assistent mit Datenzugriff aktiviert, findest du bei Abrechnungsentwürfen direkt in der App die Schaltfläche **Mit KI prüfen** für eine kompakte Vorprüfung (siehe [KI-Vorschläge](ki-assistenten.md#ki-vorschlage-in-der-app)).

Über MCP oder REST kannst du mit `list_association_keys` die WEG-Schlüssel für eine Eigentumswohnung lesen. `save_association_key` speichert eine Jahresfassung, `delete_association_key` löscht diese Fassung. Bereits erfasste Belege bleiben erhalten.

Bei einer WG liest du die Zimmer und Vereinbarungen mit `get_room_allocation`. Für `set_room_plan` und `set_room_agreement` gibst du feste Anteile in Hundertstel Prozent an. 5.000 entspricht 50 Prozent. Eine neue Fassung zum selben Stichtag ersetzt die bisherige. Einzelne Regeln entfernst du mit `delete_room_rule`, ungenutzte Zimmer mit `delete_room`.

1. Prüfe mit `get_statement_heating` die Anlagen und zugehörigen Belege. Mit `set_statement_heating` ersetzt du die vollständige Liste. Übernimm die Versionskennung aus `previous`. Ist sie leer, lässt du das Feld weg. Vergleiche sie vor der Freigabe mit `heatingVersion` aus `get_statement_allocation_review`. Bei einer Änderung prüfst du die Anlagen erneut.
2. Prüfe mit `get_statement_allocation_review` die Nachweise. Für `set_statement_room_evidence` übernimmst du `key`, `basis` und, soweit vorhanden, die kurze Versionskennung `previous`. Lies sie nach jedem Speichern erneut aus. Gib die Werte für alle unter `indices` aufgeführten Zeilen der gewählten Methode an. Geldbeträge stehen in Cent, bei Zählerständen verwendest du die gemessene Menge.
3. Lies die Abrechnung mit `get_statement` und die Nachweise erneut. Prüfe Adressen, Empfänger, Beträge und Berechnungsgrundlagen. Für die Freigabe mit eigenen Heizanlagen oder Zimmernachweisen benötigt `approve_statement` die aktuelle `recipientVersion`, die `allocationVersion` und deine ausdrückliche Bestätigung mit `allocationConfirmed`. Hat sich die Fassung geändert, prüfst du sie vor der Freigabe erneut.
