# Änderungen

Hier steht, was sich von Version zu Version an mietkartei ändert. Das Format folgt [Keep a Changelog](https://keepachangelog.com/de/1.1.0/), die Versionsnummern folgen der [semantischen Versionierung](https://semver.org/lang/de/):

- **Major** (2.0.0): Inkompatible Änderungen, etwa an der REST-API, am Export-Format oder an Schritten beim Selbsthosten.
- **Minor** (1.1.0): Neue Funktionen, bestehende bleiben unverändert nutzbar.
- **Patch** (1.0.1): Fehlerbehebungen und Sicherheitskorrekturen.

Die Abschnitte je Version heißen Neu, Geändert, Behoben, Sicherheit, Entfernt und Inkompatibel. Was noch in keiner Version steckt, sammelt sich unter „Unveröffentlicht“.

## [Unveröffentlicht]

### Neu

- Unter **Einstellungen → Profil → Vermieter (Absender)** kannst du neben deinem Standard-Absender weitere Absender anlegen (z. B. für eine Erbengemeinschaft oder GbR) und beim jeweiligen Objekt unter **Vermieter (Absender)** auswählen. Briefe, Betriebskostenabrechnungen, Mahnungen, Bescheinigungen, Mieterportal, Terminvergabe, Vermietung und Auswertungen verwenden dann automatisch den Absender des Objekts. Bestehende Absenderangaben werden beim Update als Standard-Absender übernommen.
- Unter **Mietkonto → Offene Mietzahlungen** kannst du mehrere eingegangene Mieten auswählen und mit demselben Zahlungsdatum buchen. Unter **Bank → Umsätze → Mit Zuordnungsvorschlag** bestätigst du mehrere vorgeschlagene Mietzahlungen zusammen. Dort behält jeder Umsatz seinen Buchungstag. In beiden Listen siehst du vor dem Buchen die Anzahl und die Summe der Auswahl.

### Geändert

- Im Reiter **Einheiten** öffnet der Stift neben jeder Einheit direkt das Formular, etwa um die Wohnfläche zu korrigieren. Oben steht jetzt **Objekt bearbeiten**.
- Bei einer Abrechnung über weniger als zwölf Monate berücksichtigt mietkartei für die **Heizkostenvorauszahlung**, wie viel Heizbedarf auf die abgerechneten Monate entfällt. In der Abrechnung und unter **Auswertung → Prognose** kannst du den Rechenweg prüfen und bekannte Preisänderungen durchspielen. Reichen die Angaben für einen Vorschlag nicht aus, siehst du den Grund.

### Behoben

- Bei der **Terminvergabe** ist der Hinweis auf ein inzwischen belegtes Zeitfenster auch auf dem Handy direkt sichtbar. Die freien Zeiten werden aktualisiert, bereits eingegebene Angaben bleiben erhalten. Wer mit derselben E-Mail-Adresse oder Telefonnummer gleichzeitig zwei verschiedene Termine einer Terminvergabe bucht, erhält nur einen Platz.
- Übersteigen die Gutschriften die Kosten, schlägt **Auswertung → Prognose** eine monatliche Vorauszahlung von 0,00 € vor. Das Guthaben bleibt vollständig im Saldo enthalten.

### Inkompatibel

- Bei `get_forecast` und `GET /api/v1/analysis/forecast` können `yearlyCosts`, `balance` und `suggestedPrepayment` je Mietvertrag jetzt `null` sein. Prüfe vor dem Rechnen, ob eine Schätzung vorliegt. Der Hinweis unter `warning` erklärt, welche Angaben fehlen.

## [0.26.3] - 2027-01-01

### Geändert

- Wartungs-Release für die Veröffentlichungspipeline: Nach dem Merge einer geprüften Release-Änderung und erfolgreichen Prüfungen auf `main` startet der Release-Ablauf jetzt automatisch; Pull Requests prüfen zudem bereits vorab, ob `app/package-lock.json` und `CHANGELOG.md` zur App-Version passen ([#696](https://github.com/OliverHennhoefer/mietkartei.de/pull/696), [#697](https://github.com/OliverHennhoefer/mietkartei.de/pull/697)). An der Anwendung selbst ändert sich nichts.

## [0.26.2] - 2027-01-01

### Geändert

- Wenn du selbst hostest, lädt mietkartei die Versionsliste für die **Update-Prüfung** jetzt direkt vom neuesten GitHub-Release. So kann der Bot-Schutz der Website die Abfrage nicht unterbrechen. Falls du ausgehende Verbindungen einschränkst, erlaube dafür `github.com` und `release-assets.githubusercontent.com`. Eine eigene Adresse und `UPDATE_CHECK_URL=off` gelten weiter.

## [0.26.1] - 2027-01-01

### Geändert

- Unter **Fristen** und **Aufgaben** hebt mietkartei gelb hervor, was überfällig ist oder in den nächsten 14 Tagen fällig wird. Bei verpassten Fristen siehst du weiterhin, seit wann sie überfällig sind.
- Bei den Filtern für Zeitraum und Jahr ist die Schaltfläche **Anzeigen** jetzt so hoch wie das Auswahlfeld.

### Behoben

- In der **Auswertung** bleiben die Beträge unter **Größte Ausgaben** auch bei langen Buchungstexten sichtbar. Das Ringdiagramm passt sich dem verfügbaren Platz an.
- Wenn du mietkartei bei Cloudflare selbst hostest, kann die **Update-Prüfung** die Versionsliste wieder abrufen. Die bisherige Einstellung für Weiterleitungen war mit der verwendeten Worker-Version nicht kompatibel.
- Unter **Einstellungen → Updates** wurden beim Selbsthosten auch Versionen angekündigt, für die das Docker-Image fehlte. Der Hinweis erscheint jetzt erst, wenn die neue Version auf app.mietkartei.de läuft, das passende Image unter `stable` bereitsteht und das Release auf GitHub veröffentlicht ist.

## [0.26.0] - 2027-01-01

### Neu

- Bei der **Hausgeldabrechnung** kannst du deinen Anteil an den Erträgen der WEG aus der PDF übernehmen oder von Hand erfassen. Einnahmen etwa aus dem Verkauf von Waschmarken verringern deine Nachzahlung oder erhöhen dein Guthaben. Die Steuerübersicht weist den Betrag zur Prüfung aus. Danke an [@mbalzert85](https://github.com/mbalzert85) für den Vorschlag und die Beispiele ([#684](https://github.com/OliverHennhoefer/mietkartei.de/issues/684), [#685](https://github.com/OliverHennhoefer/mietkartei.de/pull/685)).

### Geändert

- Du kannst **direkt von 0.23.0 auf 0.26.0** wechseln. Nach fehlgeschlagenen Browsertests blieben `app.mietkartei.de` und das Docker-Image `stable` auf 0.23.0. Das Update enthält auch die Änderungen aus 0.24.0 und 0.25.0. Wenn du selbst hostest, sichere vor dem Update Datenbank und Dokumente. Verwende bei Docker und auf dem NAS dasselbe Volume für `/data`. Prüfe bestehende API-Schlüssel mit Schreibzugriff (`write`), da sie jetzt auch Dokumente samt Freigaben löschen können.

## [0.25.0] - 2027-01-01

### Neu

- Unter **Einstellungen → KI-Assistenten** kannst du den Schreibzugriff auf **Lesen und erfassen** oder **Lesen und buchen** begrenzen. So kann ein Assistent etwa Rechnungen ablegen, ohne Zahlungen zu buchen. Für die Kontoverwaltung und den vollständigen Datenexport gibt es eigene Rechte, die nur Kontoinhaber vergeben können.
- Über **REST-API und MCP** kannst du Kontoauszüge im CSV- oder camt.053-Format vor dem Import prüfen. Die Vorschau zeigt dir doppelte Umsätze und die Buchungen, die deine Bankregeln auslösen würden. Erst nach deiner Bestätigung übernimmt mietkartei die neuen Umsätze.
- Dein Assistent kann eine **Terminvergabe** für die Heizungswartung einrichten und den Wartungsnachweis beim Gerät ablegen. Bei der Wohnungsübergabe kann er Zählerstände und Fotos ins **Übergabeprotokoll** aufnehmen.
- Über REST-API und MCP kannst du Ratenzahlungen erfassen, Rückfragen im **Mieterportal** beantworten und Briefe für einzelne Mietverträge oder ein ganzes Objekt vorbereiten.
- Bei der **Betriebskostenabrechnung** kannst du über REST-API und MCP Heizkosten, Verteilerschlüssel der WEG und die Aufteilung in einer WG prüfen und bearbeiten. Ändert sich nach der Prüfung die Verteilung der Kosten, musst du sie vor der Freigabe erneut bestätigen.
- Über die Schnittstellen kannst du auch Darlehenspläne, Eigentumsanteile und Angaben zur Steuer bearbeiten. Für den **DATEV-Export** siehst du vorab, welche Umsätze fehlen und warum. Die fertigen Dateien lädst du über die REST-API herunter.

### Geändert

- Bei Mietverträgen über **REST-API und MCP** enthält `baseRent` beim Lesen weiterhin die gesamte Kaltmiete einschließlich Stellplatz. `baseRentIncludingParking` und `baseRentExcludingParking` weisen die Beträge mit und ohne Stellplatz aus. Beim Schreiben gibst du die Wohnungsmiete ohne Stellplatz und die Stellplatzmiete getrennt an.
- Der **Hilfe-Assistent** in der App kann lange Listen und Abrechnungen abschnittsweise nachladen. Wenn du einen neuen Link zum Mieterportal erstellst, kopiere ihn vor dem Verlassen der Seite direkt aus der Ergebniskarte. Der Link bleibt im Browser und wird bei der nächsten Frage nicht an das Sprachmodell übermittelt.
- Auf der **Startseite** siehst du unter den Schaltflächen für Demo und Preise die Auswertung anstelle des Einführungsvideos.

### Behoben

- Beim Einspielen eines Exports schützt mietkartei auch Konten, die bisher nur einzelne Daten wie Aufgaben, Termine oder Bankumsätze enthalten. Kommen nach der ersten Prüfung eigene Daten hinzu, bricht das Einspielen ab. Vorhandene Protokolleinträge bleiben erhalten.
- Unter **Betriebskosten** siehst du für jede offene Abrechnung den Zeitraum, die Frist und den nächsten Schritt. Du kannst direkt zu den passenden Belegen wechseln.
- Das gewählte Jahr für den **DATEV-Export** bleibt beim Bearbeiten eines Gegenkontos und nach dem Neuladen erhalten. Für ältere Mahnungen nutzt mietkartei die bereits vorhandenen Basiszinssätze, wenn sie den Zeitraum bis zum Briefdatum abdecken.
- Änderst du über REST-API oder MCP die Miete, bleiben die Stellplatzmiete und die Vorauszahlungen für Betriebs- und Heizkosten erhalten, wenn du diese Beträge weglässt. Beim Umbenennen einer Bankregel bleiben die Buchungsrichtung und die Zuordnung bestehen.
- Beim Löschen eines Belegs bleiben Dokumente erhalten, die noch an anderer Stelle gebraucht werden, etwa bei einer Ausgabe oder einem Wartungsvertrag.

## [0.24.0] - 2026-12-31

### Neu

- Unter **Dokumente** kannst du eine Rechnung mehreren Betriebskostenbelegen desselben Objekts zuordnen, auch über REST-API und MCP. So reicht ein PDF etwa für Heizung und Warmwasser. Im Belegpaket steht die Datei einmal. Danke an [@nschemel](https://github.com/nschemel) für den Vorschlag und die Beispiele ([#656](https://github.com/OliverHennhoefer/mietkartei.de/issues/656)).
- Unter **Objekte → Hausgeld → Schlüssel der WEG** kannst du mehrere Verteilerschlüssel mit Anteil, Summe und Gültigkeitsjahr hinterlegen. Am Beleg und beim PDF-Import kannst du sie auch für den im Mietvertrag vereinbarten Schlüssel verwenden. **Vom Vorjahr übernehmen** bietet alle passenden Belege samt WEG-Angaben an. Der Abrechnungsentwurf meldet geänderte Anteile oder Summen auch bei weniger als einem Euro Unterschied. Er weist dich auch darauf hin, wenn sich der Anteil durch einen Wechsel zwischen Mietvertrags- und WEG-Schlüssel ändert. Danke an [@chris299](https://github.com/chris299) für den Vorschlag und das Beispiel mit den Rauchmeldern ([#648](https://github.com/OliverHennhoefer/mietkartei.de/issues/648)).
- Bei einer **Indexmiete für Wohnraum** kannst du eine **Mindeststeigerung in %** für die Erinnerung eintragen. **Termine & Fristen** zeigt dann die Steigerung und die mögliche neue Kaltmiete, auch wenn der Index die Schwelle erst nach der Wartefrist erreicht. Den Hinweis zur erreichten Mindeststeigerung bekommst du einmal pro Anpassung, auch nach einem allgemeinen Hinweis zum Jahrestermin. Ohne Mindeststeigerung bleibt der bisherige Termin bei gestiegenem Index sichtbar. Danke an [@chris299](https://github.com/chris299) für den Vorschlag und das Rechenbeispiel ([#642](https://github.com/OliverHennhoefer/mietkartei.de/issues/642)).
- Unter **Dokumente** siehst du auch bei einem Scan mit automatisch vergebenem Dateinamen, ob es sich etwa um eine Rechnung oder einen Mietvertrag handelt. Die **Dokumentart** kannst du beim Hochladen, beim Import aus Paperless-ngx oder später für eine einzelne Datei eintragen. Danke an [@JutPie](https://github.com/JutPie) für den Vorschlag ([#646](https://github.com/OliverHennhoefer/mietkartei.de/issues/646)).
- Unter **Objekte → Eigentümerprofile** kannst du als Kontoinhaber Profile schon vor dem ersten Objekt anlegen und zentral bearbeiten. Für jedes Jahr siehst du die Objekte und Anteile je Person. Löschen kannst du ein Profil nur, wenn es in keinem Jahr einem Objekt zugeordnet ist. Danke an [@timokas](https://github.com/timokas) für den Vorschlag und die Beispiele zur Verwaltung mehrerer Objekte ([#638](https://github.com/OliverHennhoefer/mietkartei.de/issues/638)).
- Über **REST-API und MCP** kannst du beim Anlegen und Ändern eines Belegs mit dem Umlageschlüssel **Beträge je Einheit** die Beträge mitgeben und wieder auslesen. Bei einem Mieterwechsel kannst du die Beträge des Messdienstes je Mietvertrag angeben. Danke an [@chris299](https://github.com/chris299) für den Vorschlag und das Beispiel zum Mieterwechsel ([#630](https://github.com/OliverHennhoefer/mietkartei.de/issues/630)).

### Geändert

- Eine unter **Objekte → Steuer** eingetragene **Eigennutzung** zählt in der **Auswertung** weder als Leerstand noch als entgangene Kaltmiete. Objektliste, Karte, Einheiten, REST-API und MCP weisen die Eigennutzung gesondert aus. **Neuvermietung** und **Aufgaben** schlagen die Einheit erst wieder ab dem Tag nach Ende der Eigennutzung vor, sofern sie dann frei ist. Steuerberechnung, Mietkonto und Betriebskostenabrechnung bleiben unverändert. Danke an [@chris299](https://github.com/chris299) für den Vorschlag und die Rechenbeispiele ([#637](https://github.com/OliverHennhoefer/mietkartei.de/issues/637), [#644](https://github.com/OliverHennhoefer/mietkartei.de/pull/644)).
- In neuen **Betriebskostenabrechnungen** fasst das PDF Belege je Kostenart und Umlageschlüssel zusammen und sortiert sie nach § 2 BetrKV. Bei zusammengefassten oder zeitanteiligen Belegen zeigt eine Anlage die Rechnungsbeträge, Zeiträume und Einzelanteile. Die Berechnung und der Ausdruck früherer Freigaben bleiben unverändert. Danke an [@chris299](https://github.com/chris299) für den Vorschlag und das Rechenbeispiel ([#651](https://github.com/OliverHennhoefer/mietkartei.de/issues/651)).

## [0.23.0] - 2026-12-30

### Neu

- **Ratenvereinbarungen für eine rückständige Monatsmiete:** Unter **Mietvertrag → Mietkonto** kannst du für eine überfällige Monatsmiete eine ausdrücklich vereinbarte Ratenvereinbarung mit zwei bis sechs datierten Raten erfassen (eine laufende Vereinbarung je Vertrag, jede Monatsmiete einmalig). Noch nicht fällige Raten zählen nicht als aktueller Rückstand; fällige Raten werden einzeln gegen Zahlungen verrechnet, ohne Verzugszinsen zu schätzen. Die Vereinbarung endet erst durch ausdrückliches Abschließen. Ändern sich Ausgangsmiete oder zugeordnete Zahlungen oder entsteht eine unklare Rückbuchung, markiert mietkartei die Vereinbarung als prüfbedürftig und sperrt neue Mahnungen sowie Kautionsabrechnungen bis zur Klärung ([#614](https://github.com/OliverHennhoefer/mietkartei.de/pull/614)).
- **Vorläufige Rückstände in allen Übersichten:** Muss eine Ratenvereinbarung geprüft werden, kennzeichnet mietkartei betroffene Salden und Summen auch bei `0,00 €` als vorläufig – in **Mieter**, im **Mieterdossier**, auf der **Objektkarte**, unter **Aufgaben**, in der **Vertragsübersicht**, bei **Mieterwechsel**, im **Mietkonto**, bei der **Kaution**, in der **Auswertung** (inkl. **Mieteinnahmen**) sowie über REST-API und MCP (`instalmentReview`) – und verlinkt direkt zur Prüfung der Vereinbarung ([#617](https://github.com/OliverHennhoefer/mietkartei.de/pull/617)).
- Unter **Objekte → Finanzierung** kannst du **Anschlussfinanzierungen** mit früheren Darlehen verknüpfen oder eine vorzeitige Ablösung ohne Folgedarlehen eintragen. Die Finanzierungshistorie bleibt erhalten. In der Renditeauswertung zählt die ursprüngliche Darlehenssumme einmal, für die Restschuld zählt die laufende Finanzierung. Danke an [@nschemel](https://github.com/nschemel) für den Vorschlag ([#623](https://github.com/OliverHennhoefer/mietkartei.de/issues/623), [#628](https://github.com/OliverHennhoefer/mietkartei.de/pull/628)).
- Über **MCP und REST-API** kannst du einen Bankumsatz auf zwei bis vier Gegenkonten oder Kategorien aufteilen, etwa eine Darlehensrate auf Zinsen und Tilgung. Alle Teilbuchungen bleiben mit dem Umsatz verknüpft. Danke an [@nschemel](https://github.com/nschemel) für den Vorschlag und das Beispiel ([#624](https://github.com/OliverHennhoefer/mietkartei.de/issues/624), [#627](https://github.com/OliverHennhoefer/mietkartei.de/pull/627)).
- Bei **Eigentumswohnungen** kannst du am Beleg zusätzlich zum WEG-Schlüssel den im Mietvertrag vereinbarten Umlageschlüssel hinterlegen. Die Betriebskostenabrechnung nutzt den vereinbarten Anteil, der Hausgeld-Abgleich weiterhin den Betrag des Verwalters. Danke an [@chris299](https://github.com/chris299) für den Vorschlag und das Rechenbeispiel ([#632](https://github.com/OliverHennhoefer/mietkartei.de/issues/632), [#634](https://github.com/OliverHennhoefer/mietkartei.de/pull/634)).
- Im **Mietvertrag** kannst du unter **Schreiben und Notizen** eine englische Übersetzung der Betriebskostenabrechnung auswählen. Die deutsche Fassung bleibt maßgeblich. Danke an [@chris299](https://github.com/chris299) für den Vorschlag ([#633](https://github.com/OliverHennhoefer/mietkartei.de/issues/633), [#635](https://github.com/OliverHennhoefer/mietkartei.de/pull/635)).
- Über die **REST-API** lässt sich das PDF einer freigegebenen Betriebskostenabrechnung je Mietvertrag mit `GET /api/v1/statements/{id}/leases/{leaseId}/pdf` abrufen, etwa für ein Dokumentenarchiv. Danke an [@chris299](https://github.com/chris299) für den Vorschlag ([#631](https://github.com/OliverHennhoefer/mietkartei.de/issues/631), [#640](https://github.com/OliverHennhoefer/mietkartei.de/pull/640)).
- Im **Entwurf einer Betriebskostenabrechnung** lässt sich je Mietvertrag eine **PDF-Vorschau** öffnen, die auf jeder Seite deutlich als `ENTWURF` gekennzeichnet ist. Die Vorschau bucht nichts und wird nicht gespeichert. Danke an [@chris299](https://github.com/chris299) für den Vorschlag ([#631](https://github.com/OliverHennhoefer/mietkartei.de/issues/631), [#641](https://github.com/OliverHennhoefer/mietkartei.de/pull/641)).

### Geändert

- Die Hinweise zur KI-Anbindung unter **Aufgaben**, im Hilfe-Assistenten, in der Dokumentation sowie auf der Start- und Preisseite nennen neben Claude und ChatGPT jetzt auch **Gemini**. Die Startseite zeigt wieder den kompakten Einstieg mit Demo- und Preis-Link, bereinigt die Link-Unterstreichung am Pfeil und trennt die kostenlose Docker-/NAS-Variante in der Preisübersicht klar vom eigenen Cloudflare-Konto ([#621](https://github.com/OliverHennhoefer/mietkartei.de/pull/621)).

### Behoben

- Wenn du eine Anschlussfinanzierung neu zuordnest und gleichzeitig das bisherige Vorgängerdarlehen gelöscht wird, bleibt die neue Zuordnung erhalten. Die Restschuld wird damit auch bei paralleler Bearbeitung korrekt berechnet.
- Unter **Objekte → Eigentumsanteile** bleiben die Eingabefelder für Eigentümer auch mit dem Adblocker-Filter „Fanboy’s Social“ sichtbar. Das gilt auch für die Beschriftung „größter Posten“ im Ausgabendiagramm. Danke an [@timokas](https://github.com/timokas) für die Meldung und Analyse ([#636](https://github.com/OliverHennhoefer/mietkartei.de/issues/636), [#639](https://github.com/OliverHennhoefer/mietkartei.de/pull/639)).
- Für **0.22.0** fehlte nach einem fehlgeschlagenen Browser-Test das versionierte Docker-Image. `app.mietkartei.de` blieb auf **0.21.0**. **0.23.0** enthält auch alle Änderungen aus **0.22.0**. Mit Docker oder auf dem NAS kannst du direkt von **0.21.0** auf **0.23.0** aktualisieren. Sichere vorher bei gestopptem Container den gesamten Ordner `/data` einschließlich der Dokumente und verwende beim Update dasselbe Volume. Für ein eigenes Cloudflare-Konto behältst du die bestehende D1-Datenbank und den R2-Dokumentenspeicher.

## [0.22.0] - 2026-12-29

### Neu

- **WG-Zimmer einzeln vermieten und abrechnen:** Unter **Objekte → Wohnung → WG-Zimmer** legst du einzelne Zimmer mit privater Wohnfläche und Vermietbarkeitszeitraum an; die übrige Fläche zählt als Gemeinschaftsfläche. Für jedes Zimmer erstellst du unter **Mietgegenstand** einen eigenen Mietvertrag mit eigenem Mietkonto und eigener Kaution (auch über CSV-Import, REST-API und MCP). Unter **Kosten auf Zimmer verteilen** legst du stichtagsbezogene Umlageschlüssel für Gemeinschaftsfläche und Wohnungskosten (Fläche, gleichmäßig, Personen inklusive Leerstandspersonen oder feste Prozentsätze) sowie abweichende Vereinbarungen je Zimmervertrag und Kostenart fest; Leerstände und Pauschalen bleiben getrennt sichtbar. Für Heizkosten, Warmwasser und verbrauchsabhängige Kosten auf Zimmerebene dokumentierst du im Entwurf unter **Nachweise für WG-Zimmer** die belegte Aufteilung (Messdienst, Verbrauch, Nutzerwechsel oder Ausnahme); bei Direktbelegen lässt sich markieren, wenn der Messdienst den CO₂-Vermieteranteil bereits abgezogen hat. Bestehende Wohnungsverträge und bereits freigegebene Abrechnungen bleiben unverändert ([#570](https://github.com/OliverHennhoefer/mietkartei.de/issues/570), [#591](https://github.com/OliverHennhoefer/mietkartei.de/pull/591), [#592](https://github.com/OliverHennhoefer/mietkartei.de/pull/592), [#593](https://github.com/OliverHennhoefer/mietkartei.de/pull/593)).
- **Eichfristen je Zähler:** Unter **Objekte → Zähler** kannst du für Gebäude- und Wohnungszähler eine dokumentierte Eichfrist oder das bestätigte Ausgangsjahr der regulären sechsjährigen Eichfrist (ab 2022 für Wasser- und Wärmezähler nach § 34 MessEV) erfassen. Aktive Zähler erscheinen automatisch in **Termine & Fristen**, unter **Aufgaben**, im Kalender, in den Benachrichtigungen sowie über REST-API und MCP ([#601](https://github.com/OliverHennhoefer/mietkartei.de/pull/601)).
- **Bestandssuche:** Über die Seitenleiste, die Kopfzeile auf Mobilgeräten, **Strg/Cmd+K** oder `/suche` (auch ohne JavaScript) durchsuchst du deinen gesamten Bestand nach Objekten, Einheiten, Mietern, Mietverträgen, Bankumsätzen, Mietkonto-Zahlungen, Belegen und Dokumenten und springst direkt zum passenden Eintrag ([#604](https://github.com/OliverHennhoefer/mietkartei.de/pull/604)).
- **Prüfung von Empfängern und Zahlungswegen vor Freigabe:** Vor der Freigabe einer **Betriebskostenabrechnung** prüfst du unter **Zahlungswege im PDF** gebündelt Kontoinhaber, IBAN und fehlende Zuordnungen sowie bei beendeten Mietverträgen die gedruckte Postanschrift; fehlende, unvollständige oder mit der Objektadresse identische Anschriften nach Vertragsende erfordern eine ausdrückliche Bestätigung ([#596](https://github.com/OliverHennhoefer/mietkartei.de/pull/596), [#599](https://github.com/OliverHennhoefer/mietkartei.de/pull/599)). Bereits unter **Mietvertrag → Mieterwechsel** zeigt eine Vorschau die voraussichtliche Anschrift für offene Schlussabrechnungen ([#615](https://github.com/OliverHennhoefer/mietkartei.de/pull/615)).
- **Checkliste und Portal-Übergang für Abrechnungen:** Eine gemeinsame Checkliste zeigt unter **Aufgaben** und im Abrechnungsentwurf dieselben offenen Schritte, Blocker und Prüfungen je Objekt, Zeitraum und Fassung ([#610](https://github.com/OliverHennhoefer/mietkartei.de/pull/610)). Nach erfasster Zustellung führt jede Abrechnung je Mietvertrag direkt zu **Belege und Anliegen im Mieterportal** samt Portalstatus und Zahl offener Anliegen ([#616](https://github.com/OliverHennhoefer/mietkartei.de/pull/616)).

### Geändert

- Auf der Seite einer **Betriebskostenabrechnung** stehen Ergebnisse, PDFs und Zustellung je Mietvertrag jetzt im Vordergrund. Du kannst Verträge nach Name oder Einheit filtern und gezielt offene Zustellungen einblenden; Detailrechnungen, Belege und Vorjahresvergleich bleiben aufklappbar (auch ohne JavaScript) ([#602](https://github.com/OliverHennhoefer/mietkartei.de/pull/602)).
- Heruntergeladene **Abrechnungs-PDFs** in der Vermieteransicht und im Mieterportal tragen jetzt eindeutige Dateinamen mit Zeitraum, Objekt, Einheit, Nutzungszeitraum (bei Teilzeiträumen), Fassung und kurzer Referenz, sodass bei Mieterwechseln oder Korrekturen keine Dateien mehr überschrieben werden ([#595](https://github.com/OliverHennhoefer/mietkartei.de/pull/595)).
- Ausgeblendete **Hinweise** in Betriebskostenabrechnungen orientieren sich jetzt an den zugrunde liegenden Fakten statt am bloßen Hinweistext und bleiben damit über Korrekturen hinweg stabil ausgeblendet, solange sich die Werte nicht ändern. Bereits freigegebene ältere Abrechnungen behalten ihre bisherigen Ausblendungen ([#608](https://github.com/OliverHennhoefer/mietkartei.de/pull/608)).
- Unter **Bank** nutzt die Kontoauswahl auf schmalen Bildschirmen die volle Breite und offene Umsätze öffnen ihr Buchungsformular einzeln über **Zuordnung prüfen** ([#600](https://github.com/OliverHennhoefer/mietkartei.de/pull/600)).

### Behoben

- Unter **Aufgaben** erscheinen fällige Fristen, eingereichte Zählerstände und weitere Erinnerungen jetzt auch dann, wenn noch kein Bankkonto eingerichtet ist und Mieten von Hand gebucht werden. Zeitraum, verschobene und ausgeblendete Erinnerungen aus **Termine & Fristen** werden übernommen, und offene Zustellungen führen direkt zum jeweiligen Mietvertrag ([#594](https://github.com/OliverHennhoefer/mietkartei.de/pull/594)).
- Nach Ablauf der Zugangsfrist eines beendeten Mietvertrags (zwölf Monate nach Vertragsende) lässt sich kein neuer **Mieterportal-Link** mehr erstellen; bestehende Links können weiterhin gesperrt werden ([#611](https://github.com/OliverHennhoefer/mietkartei.de/pull/611)).
- Im **Belegeingang** überschreibt eine verzögerte Aktualisierung nach dem Übernehmen oder Ablegen keinen frisch hochgeladenen Beleg mehr; begonnene Entwürfe bleiben bei weiteren Uploads erhalten ([#612](https://github.com/OliverHennhoefer/mietkartei.de/pull/612)).
- Das Absenden der Dialoge am **Mietvertrag** (Mietereintritt, Personenzahl, Kündigung) leitet nach Erfolg wieder auf die Vertragsübersicht zurück, sodass der Zurück-Button den Dialog nicht erneut öffnet ([#613](https://github.com/OliverHennhoefer/mietkartei.de/pull/613)).
- Die Aufgabenvorlage **Eichfrist für Wasser- und Wärmezähler prüfen** schlägt jetzt sechs Jahre (72 Monate) statt fünf Jahre vor und verweist auf § 34 MessEV; bestehende Aufgaben bleiben unverändert ([#598](https://github.com/OliverHennhoefer/mietkartei.de/pull/598)).
- Die Aufgaben-Navigation auf der Startseite ist vollständig per Tastatur und Screenreader bedienbar und skaliert sauber bis 320 px Breite; die Demo-Beschreibungen nennen einheitlich alle zwölf Beispielverträge, und Startseite sowie Fristen-Ratgeber verlinken direkt in die Mieterwechsel-Demo ([#597](https://github.com/OliverHennhoefer/mietkartei.de/pull/597), [#603](https://github.com/OliverHennhoefer/mietkartei.de/pull/603), [#605](https://github.com/OliverHennhoefer/mietkartei.de/pull/605)).

## [0.21.0] - 2026-12-28

### Neu

- Beim Anlegen und Bearbeiten eines **Mietvertrags** kannst du mehrere gleichberechtigte **Hauptmieter** ausdrücklich auswählen und optional einen **Ansprechpartner** unabhängig von den Hauptmietern festlegen. Briefe und Betriebskostenabrechnungen nennen alle aktuellen Hauptmieter einzeln beim Namen, auch bei gleichem Nachnamen; Postanschrift und E-Mail-Adresse für die Einladung ins Mieterportal nehmen vorrangig die Angaben des Ansprechpartners. Bestehende Verträge behalten ihre bisherige Adressierung bis zu einer Änderung, bereits freigegebene Abrechnungen bleiben unverändert. Beim Anlegen schlägt **Personen bei Einzug** die Zahl der gewählten Mieter vor und übernimmt eigene Anpassungen ([#569](https://github.com/OliverHennhoefer/mietkartei.de/issues/569), [#586](https://github.com/OliverHennhoefer/mietkartei.de/pull/586)).

### Geändert

- Bei der **Terminvergabe** reichen für eine Buchung jetzt Vor- und Nachname; E-Mail-Adresse, Telefonnummer und Hinweis zur Wohnung sind freiwillig (Besichtigungstermine behalten ihre bisherige Kontaktpflicht). Unter **Zeitfenster** fasst die Übersicht Tage kompakt zusammen (bei bis zu fünf Terminen automatisch aufgeklappt), markiert Hinweise mit einer Sprechblase und öffnet Details sowie Aktionen pro Uhrzeit. Unter **Aufgaben** erscheint für heute und morgen je ein gebündelter Hinweis pro Terminvergabe und Tag mit direktem Sprung zum passenden Tag, ohne Gästedaten anzuzeigen ([#589](https://github.com/OliverHennhoefer/mietkartei.de/pull/589)).

### Behoben

- Selbst gehostete Installationen (Node/Docker) warten beim Abruf des Verbraucherpreisindex (VPI) von Destatis bis zu 120 Sekunden statt 25 Sekunden. Bei einer Zeitüberschreitung erscheint eine eigene Meldung, bereits gespeicherte Werte bleiben erhalten, und **Einstellungen → VPI** aktualisiert sich während eines laufenden Abrufs automatisch. Danke an [@NutzerXY](https://github.com/NutzerXY) für die Fehlerbeschreibung und die Messungen ([#580](https://github.com/OliverHennhoefer/mietkartei.de/issues/580), [#585](https://github.com/OliverHennhoefer/mietkartei.de/pull/585)).
- Unter **Bank** behalten Aktionen wie **Ignorieren** und **Rückgängig** auch ohne JavaScript die gesetzten Filter bei, ohne beim nächsten Klick die vorherige Aktion erneut auszulösen ([#588](https://github.com/OliverHennhoefer/mietkartei.de/pull/588)).
- Der Hilfe-Assistent durchsucht jetzt auch das Ende langer Anleitungen. Bisher fehlten ihm dadurch zum Beispiel die Hinweise zur Restschuld am Ende der Zinsbindung und zur Prüfung von Zahlungseingängen vor einer Mahnung ([#575](https://github.com/OliverHennhoefer/mietkartei.de/pull/575)).

## [0.20.0] - 2026-12-27

### Neu

- Unter **Termine & Fristen** wählst du den Zeitraum für die Vorschau. Du kannst einzelne Erinnerungen verschieben, mit einer Notiz versehen oder ausblenden. Die Frist selbst bleibt unverändert. Danke an [@NutzerXY](https://github.com/NutzerXY) für den Vorschlag und die Beispiele ([#550](https://github.com/OliverHennhoefer/mietkartei.de/issues/550), [#561](https://github.com/OliverHennhoefer/mietkartei.de/pull/561)).
- Unter **Objekte → Finanzierung** kannst du Darlehen erfassen, die Restschuld zum Ende der Zinsbindung schätzen und dich an die Anschlussfinanzierung erinnern lassen. Die Rendite zeigt zusätzlich den Cashflow im Zeitraum, den Kaufpreisfaktor mit Nebenkosten und die geplante Tilgung. Danke an [@NutzerXY](https://github.com/NutzerXY) für den Vorschlag zur Finanzierung ([#549](https://github.com/OliverHennhoefer/mietkartei.de/issues/549), [#562](https://github.com/OliverHennhoefer/mietkartei.de/pull/562)).
- Unter **Mietkonto für Überweisungen** wählst du beim Objekt oder Mietvertrag, auf welches Konto der Mieter zahlen soll. Die bisherige IBAN aus dem Vermieterprofil wird beim Update unter **Bank → Konten** übernommen; bei mehreren Konten wähle das Mietkonto vor neuen Abrechnungen oder Mahnungen einmalig aus. Danke an [@NutzerXY](https://github.com/NutzerXY) für den Vorschlag zur Zuordnung der Mietkonten ([#553](https://github.com/OliverHennhoefer/mietkartei.de/issues/553), [#563](https://github.com/OliverHennhoefer/mietkartei.de/pull/563)).
- Unter **Einstellungen → Sicherheit** kannst du deine Anmeldung mit einer Authenticator-App und einmal verwendbaren Wiederherstellungscodes absichern. Das gilt auch für eingeladene Personen. Selbsthoster richten dafür einmalig `TOTP_KEY_SECRET` ein. Danke an [@NutzerXY](https://github.com/NutzerXY) für den Vorschlag zur Absicherung der Anmeldung ([#552](https://github.com/OliverHennhoefer/mietkartei.de/issues/552), [#564](https://github.com/OliverHennhoefer/mietkartei.de/pull/564)).
- Auf deiner eigenen Instanz kannst du unter **Einstellungen → Paperless-ngx** PDFs nach Tag abholen und direkt einem Objekt, Mietvertrag oder Mieter zuordnen. Danke an [@NutzerXY](https://github.com/NutzerXY) für die Idee und das Beispiel aus der Praxis ([#548](https://github.com/OliverHennhoefer/mietkartei.de/issues/548), [#565](https://github.com/OliverHennhoefer/mietkartei.de/pull/565)).

### Behoben

- Die App zeigt wieder die zum Release passende Versionsnummer. Für **0.19.0** wurde kein versioniertes Docker-Image veröffentlicht. Wenn du mietkartei mit Docker betreibst, kannst du direkt von **0.18.0** auf **0.20.0** aktualisieren. Sichere vorher deine Datenbank und dein Dokumentenverzeichnis.

## [0.19.0] - 2026-12-27

### Neu

- Unter **Bank → DATEV** und in der **Steuerübersicht** können Kontoinhaber ein **Steuerberaterpaket** für alle Objekte prüfen und als ZIP herunterladen. Es bündelt die Anlagen V, das Belegjournal, Originaldateien und den DATEV-Buchungsstapel mit Beleglinks. Offene Punkte führen zur jeweiligen Buchung oder zum Beleg. Bei Korrekturen enthält das Paket ein Stornoprotokoll ([#533](https://github.com/OliverHennhoefer/mietkartei.de/pull/533)).
- Unter **Objekte → Steuer** kannst du Eigennutzung je Einheit eintragen. mietkartei berechnet den Vermietungsanteil gemeinsamer Kosten nach Fläche und Tagen. Für einzelne Ausgaben kannst du einen eigenen Anteil angeben. Größere Erhaltungsaufwendungen lassen sich nach § 82b EStDV über zwei bis fünf Jahre verteilen. Steuerübersicht, PDF, CSV und `get_tax_overview` zeigen Jahresbeträge und Restbeträge ([#534](https://github.com/OliverHennhoefer/mietkartei.de/pull/534)).
- Unter **Objekte → Eigentum** kann der Kontoinhaber ein Objekt prozentual auf mehrere Eigentümer aufteilen. Die Anteile gelten ab einem Kalenderjahr bis zur nächsten Änderung. Die Auswertung zeigt die Zahlungen je Person, die Steuerübersicht verteilt jede Zeile der Anlage V und bietet ein eigenes PDF für jeden Miteigentümer. Die Profile lassen sich für weitere Objekte wiederverwenden ([#530](https://github.com/OliverHennhoefer/mietkartei.de/pull/530)).
- Unter **Einstellungen → Datenübernahme** kannst du eine Wohnung und ihren Mietvertrag aus einem Mietvertrag oder einer Vorjahresabrechnung vorbereiten. mietkartei liest PDFs und Bilder im Browser, zeigt dir die Fundstellen und übernimmt die geprüften Angaben nach deiner Bestätigung. Vorjahresbeträge bleiben als Notiz getrennt vom Mietkonto ([#537](https://github.com/OliverHennhoefer/mietkartei.de/pull/537)).
- Unter **Objekte → Hausgeld → WEG-Abrechnung importieren** kannst du eine Hausgeldabrechnung als PDF mit auswählbarem Text einlesen. Prüfe die vorgeschlagenen Wohnungsanteile direkt im Original und übernimm ausgewählte Positionen als Belege für die Nebenkostenabrechnung. Vermieterkosten, Zuführungen zur Rücklage und Entnahmen bleiben getrennt ([#521](https://github.com/OliverHennhoefer/mietkartei.de/pull/521)).
- Unter **Betriebskosten → Abrechnungen → Heizkosten aufteilen** trennst du bei einer eigenen Anlage die Kosten für Heizung und Warmwasser nach § 9 HeizkostenV. Der Entwurf berücksichtigt Betriebsstrom, Heizöl- und Pelletvorräte (FIFO) sowie getrennte Abrechnungskreise. Der Rechenweg steht auch im Mieter-PDF. Bei Ausnahmen (§ 2 / § 11 HeizkostenV, etwa im Zweifamilienhaus) bleibt die Abrechnung mit nicht blockierendem Hinweis möglich. Für fertige Messdienstabrechnungen bleibt **Beträge je Einheit** verfügbar. Kesseltausch im laufenden Jahr und Hybridanlagen folgen separat ([#536](https://github.com/OliverHennhoefer/mietkartei.de/pull/536)).
- Im neuen **Belegeingang** unter **Betriebskosten → Belege** lädst du Rechnungen als PDF, Foto oder E-Rechnung (UBL/CII/ZUGFeRD) hoch oder übernimmst sie aus **Dokumente**. Dein Browser liest Text und Scans lokal aus, prüft auf Dubletten und schlägt Objekt, Kostenart sowie passende Ausgaben vor. Erst nach deiner Bestätigung entsteht der Beleg ([#556](https://github.com/OliverHennhoefer/mietkartei.de/pull/556)).
- Bei **Mieteingängen** schlägt mietkartei den Monat aus dem Verwendungszweck vor, wenn er eindeutig ist. Du kannst ihn vor dem Buchen ändern. Auch Bankregeln berücksichtigen die für diesen Monat vereinbarte Miete und die Vorauszahlungen ([#568](https://github.com/OliverHennhoefer/mietkartei.de/pull/568)).
- Unter **Steuerübersicht → Januarmiete und Zehntagesregel** kannst du eine im Dezember eingegangene Januarmiete nach Prüfung dem Folgejahr zuordnen und die Entscheidung wieder zurücknehmen. Das Buchungsdatum im Kontoauszug und in DATEV bleibt erhalten ([#568](https://github.com/OliverHennhoefer/mietkartei.de/pull/568)).

### Geändert

- **Bank → Konten** erklärt den automatischen Bankabruf vor dem ersten Konto und verlinkt nach dem Anlegen direkt zur Einrichtung, wenn der Abruf verfügbar ist. Danke an [@NutzerXY](https://github.com/NutzerXY) für den Hinweis zum Einstieg ([#547](https://github.com/OliverHennhoefer/mietkartei.de/issues/547), [#559](https://github.com/OliverHennhoefer/mietkartei.de/pull/559)).
- Beim **Anlegen einer Aufgabe** findest du die Vorlagen für wiederkehrende Pflichten in einer aufklappbaren Liste unter **Vorlage verwenden**. Danke an [@NutzerXY](https://github.com/NutzerXY) für den Gestaltungsvorschlag ([#551](https://github.com/OliverHennhoefer/mietkartei.de/issues/551), [#560](https://github.com/OliverHennhoefer/mietkartei.de/pull/560)).
- Unter **Fällige Abrechnungen** führt dich die Frist direkt zum passenden Abrechnungszeitraum oder zum vorhandenen Entwurf. Auch im Januar kannst du Belege für das Vorjahr erfassen ([#568](https://github.com/OliverHennhoefer/mietkartei.de/pull/568)).
- Wenn du bei einer **Nebenkostenabrechnung ohne Belege** alle Vorauszahlungen gutschreibst oder verrechnest, musst du das bestätigen und begründen ([#568](https://github.com/OliverHennhoefer/mietkartei.de/pull/568)).

### Behoben

- Unter **Bank → Konten** bleibt die Zeile bei aktivem Bankabruf kompakt. Ein Klick auf den Status zeigt Details und Aktionen. Fehler sind auch eingeklappt sichtbar. Danke an [@NutzerXY](https://github.com/NutzerXY) für die genaue Fehlerbeschreibung und den Lösungsvorschlag ([#546](https://github.com/OliverHennhoefer/mietkartei.de/issues/546), [#558](https://github.com/OliverHennhoefer/mietkartei.de/pull/558)).
- Erfasst du die **Zustellung einer Nebenkostenabrechnung** nach Ablauf der Frist, zählt das tatsächliche Zugangsdatum. Du kannst es nachträglich berichtigen. Bei verspäteten Korrekturen berücksichtigen Mietkonto, Mieterportal, PDF und GiroCode die letzte rechtzeitig zugestellte Fassung ([#568](https://github.com/OliverHennhoefer/mietkartei.de/pull/568)).
- Eine vorab gezahlte **Januarmiete** gleicht keine offene Dezembermiete mehr aus. Bei Überzahlungen bleibt höchstens die vereinbarte Januarmiete für Januar reserviert ([#568](https://github.com/OliverHennhoefer/mietkartei.de/pull/568)).
- Bei einem durchgehend eingebauten **Zähler** stimmen der Endstand am 31. Dezember und der Anfangsstand am 1. Januar überein ([#568](https://github.com/OliverHennhoefer/mietkartei.de/pull/568)).
- Der **DATEV-Export** prüft, ob die Teilbeträge einer Buchung zusammen dem Bankumsatz entsprechen. Abweichungen findest du unter **Nicht im Stapel** ([#533](https://github.com/OliverHennhoefer/mietkartei.de/pull/533)).
- Auf Cloudflare lädt die Texterkennung im **Belegeingang** ihre Dateien aus den statischen Ressourcen. So bleibt der Worker innerhalb der Größenbegrenzung ([#567](https://github.com/OliverHennhoefer/mietkartei.de/pull/567)).

## [0.18.0] - 2026-12-26

### Neu

- Im **Mieterportal** können Mieter zugestellte Betriebskostenabrechnungen samt Einzelpositionen und Umlageschlüssel einsehen, Belege anfragen sowie Rückfragen oder Einwendungen absenden. Die Vermieterseite zeigt offene Anliegen unter **Aufgaben**, erlaubt explizite Belegfreigaben je Datei und Abrechnungsfassung sowie je Anliegen eine Antwort direkt am Mietvertrag ([#538](https://github.com/OliverHennhoefer/mietkartei.de/pull/538)).
- Das **Mieterportal** zeigt den Verbrauch zwischen übernommenen Zählerablesungen der eigenen Wohnungszähler mit bis zu zwölf aufklappbaren Zeiträumen ([#525](https://github.com/OliverHennhoefer/mietkartei.de/pull/525)).
- Vor einer **Zahlungserinnerung oder Mahnung** zeigt dir das Mietkonto mögliche Zahlungseingänge und weist auf fehlende oder veraltete genutzte Bankdaten hin. Auch in der **Mietkonto**-Übersicht (inkl. **Miete ist da**) und in den Hinweisen weist **Zahlung prüfen** auf passende offene Eingänge hin. Du kannst einen Umsatz öffnen und zuordnen; erstellst du ein Schreiben trotz offener Treffer, bleibt deine Begründung im internen Protokoll. Rückdatierte Schreiben lehnt mietkartei ab, wenn sich der damalige Rückstand inzwischen verringert hat. Vor dem Speichern prüft mietkartei die Eingänge erneut ([#524](https://github.com/OliverHennhoefer/mietkartei.de/pull/524)).
- Sobald das Vertragsende feststeht, zeigt **Mietvertrag → Mieterwechsel** die Neuvermietung oder den Folgevertrag, einen möglichen Leerstand, die Übergaben und die Zwischenablesung. Für die Schlussabrechnung siehst du Mietkonto, Kaution und die letzte Betriebskostenabrechnung mit der Zustellung für diesen Vertrag ([#529](https://github.com/OliverHennhoefer/mietkartei.de/pull/529)).
- Zu jedem Einzugs- und Auszugsprotokoll kannst du Fotos ablegen. Sie bleiben beim Mietvertrag unter **Dokumente**, auch wenn du das Protokoll löschst ([#529](https://github.com/OliverHennhoefer/mietkartei.de/pull/529)).
- Unter **Objekte → Briefe** (anfangs unter **Mehr**) erstellst du einzelne Briefe und Serienbriefe für laufende Mietverträge (bis zu 35 Briefe pro Durchgang). Du kannst Vorlagen mit Platzhaltern speichern und jedes Schreiben in der Vorschau prüfen. Die PDFs liegen beim Objekt und am jeweiligen Mietvertrag. Eine Serie lässt sich als ZIP herunterladen. Die Ablage versendet nichts und gibt keine Dokumente im Mieterportal frei ([#531](https://github.com/OliverHennhoefer/mietkartei.de/pull/531), [#545](https://github.com/OliverHennhoefer/mietkartei.de/pull/545)).
- Unter **Objekte → Wartung** (anfangs unter **Mehr**) erfasst du Geräte und Anlagen mit Wartungsvertrag, planst wiederkehrende Prüfungen und ordnest bestehende Aufgaben zu. Du kannst einen Handwerkerauftrag vorbereiten, eine Terminvergabe starten und je Termin das Ergebnis, Nachweise und Kosten festhalten. Bei Rauchwarnmeldern siehst du Hinweise zum Bundesland des Objekts. Der Prüftermin für den Vertrag erscheint unter **Termine & Fristen** ([#535](https://github.com/OliverHennhoefer/mietkartei.de/pull/535), [#545](https://github.com/OliverHennhoefer/mietkartei.de/pull/545)).
- Bei der **Terminvergabe** planst du Zeitfenster jetzt über mehrere Tage hinweg mit Kalender-Auswahl, bearbeitbarer 24-Stunden-Zeitleiste und Live-Vorschau (bis zu 1.000 Termine pro Durchgang); bereits vorhandene Zeitfenster werden übersprungen ([#554](https://github.com/OliverHennhoefer/mietkartei.de/pull/554)).

### Geändert

- Auf Objekt-, Mietvertrags- und Bankseiten erscheinen die jeweils relevanten Bereiche direkt; optionale oder noch ungenutzte Werkzeuge stehen mit kurzer Erläuterung unter **Mehr** und rücken automatisch nach vorn, sobald passende Einträge vorhanden sind ([#528](https://github.com/OliverHennhoefer/mietkartei.de/pull/528)).

### Behoben

- Wenn du einem Mieter sein Guthaben aus der Nebenkostenabrechnung vor Fälligkeit vollständig auszahlst, entsteht daraus kein vorübergehender Rückstand mehr. Die Erstattung löst keine Zahlungserinnerung aus und mindert keine geleisteten Vorauszahlungen. Offene Mieten behalten ihren ursprünglichen Fälligkeitstag ([#524](https://github.com/OliverHennhoefer/mietkartei.de/pull/524)).
- Das Übergabeprotokoll prüft Zählerstände gegen vorhandene Ablesungen desselben Tages. Bisher konnte bei einem Widerspruch im Protokoll ein anderer Wert stehen als in der Abrechnung ([#529](https://github.com/OliverHennhoefer/mietkartei.de/pull/529)).
- Das Vertragsende zeigt die Zustellfrist der Betriebskostenabrechnung auch bei einem vom Kalenderjahr abweichenden Abrechnungszeitraum ([#529](https://github.com/OliverHennhoefer/mietkartei.de/pull/529)).
- Bei selbst gehosteten Installationen zeigt **Link & Aushang** in der Terminvergabe einen Hinweis über dem QR-Code, wenn der aktive Buchungslink auf eine lokale Netzwerkadresse verweist ([#543](https://github.com/OliverHennhoefer/mietkartei.de/pull/543)).
- Aufklappbare Bereiche (etwa bei Bank-Aufteilungen, Belegen, Benachrichtigungen, Wartung und im Mieterportal) sowie gewählte Buchungsmodi klappen nicht mehr zurück oder springen um, wenn sie bereits vor Abschluss des JavaScript-Ladens angeklickt wurden ([#544](https://github.com/OliverHennhoefer/mietkartei.de/pull/544), [#545](https://github.com/OliverHennhoefer/mietkartei.de/pull/545)).

## [0.17.0] - 2026-12-26

### Neu

- Unter **Objekte → Bearbeiten** kannst du für Mieterhöhungen nach § 558 BGB die Kappungsgrenze auf 15 % oder 20 % einstellen; die gewählte Grenze steht auch im Objekt-Tab **Lage** und ist über die REST-API sowie den MCP-Server verfügbar. Prognose und Fristen berücksichtigen die Grenze und frühere Erhöhungen – die Erinnerung erscheint erst, wenn wieder Spielraum besteht. Auf der **Miethöhe**-Seite ist der Objektwert vorausgewählt, zeigt Höchstmiete und Spielraum live zum gewählten Zugangsdatum an und verlinkt direkt zur Objekteinstellung; im Einzelfall kannst du für ein Schreiben weiterhin abweichen. Bestehende Objekte starten mit 20 % ([#541](https://github.com/OliverHennhoefer/mietkartei.de/pull/541)).

### Behoben

- Auf schmalen Bildschirmen und bei großer Schrift bleiben Dialoge wie „Zeitfenster anlegen“ innerhalb des sichtbaren Bereichs und auch bei geöffneter Bildschirmtastatur bedienbar. Tabellen stapeln ihre Bezeichnungen bei wenig Platz über den Werten, und auf den öffentlichen Buchungsseiten passen sich die Spalten der Zeitfenster automatisch an, sodass Uhrzeiten nicht mehr umgebrochen werden ([#519](https://github.com/OliverHennhoefer/mietkartei.de/pull/519)).

## [0.16.0] - 2026-12-24

### Neu

- Der **Hilfe-Assistent**, angebundene KI-Assistenten über **MCP** und eigene Programme über die **REST-API** können Terminvergaben samt Zeitfenstern anlegen und die Belegung abrufen. Den öffentlichen Buchungslink und die Angaben der Gäste können sie getrennt anfordern ([#517](https://github.com/OliverHennhoefer/mietkartei.de/pull/517)).

### Geändert

- Bei der **Terminvergabe** stehen QR-Code, kurzer Buchungslink und Kontakt im Aushang zusammen in einem dezenten Rahmen unter „Termin vereinbaren“. Den zwölfstelligen Code kannst du auch ohne Bindestriche und mit Großbuchstaben eingeben. Der öffentliche Zugang endet automatisch mit dem letzten Zeitfenster; legt man danach neue Zeitfenster an, wird ein neuer Buchungslink erzeugt und im Protokoll vermerkt. Bis zum Ablauf funktionieren auch bereits verteilte Links und QR-Codes; Buchungen und persönliche Links bleiben erhalten ([#517](https://github.com/OliverHennhoefer/mietkartei.de/pull/517)).
- Beim Anlegen von Zeitfenstern zeigt der Dialog eine Live-Vorschau der entstehenden Termine. Auf der öffentlichen Buchungsseite zeigen die Kacheln und der Buchungsbutton das vollständige Zeitfenster samt Endzeit, und nach dem Verlegen bestätigt die Seite die Änderung ([#517](https://github.com/OliverHennhoefer/mietkartei.de/pull/517)).

## [0.15.0] - 2026-12-23

### Neu

- Unter **Betriebskosten → Umlageschlüssel** kannst du für Frisch- und Abwasser **Wasser gesamt (Kalt- und Warmwasser)** wählen. Die Abrechnung zählt den Verbrauch der Kalt- und Warmwasserzähler je Wohnung zusammen. Hat eine Wohnung nur einen gemeinsamen Wasserzähler, legst du ihn als **Kaltwasser** an ([#513](https://github.com/OliverHennhoefer/mietkartei.de/pull/513)).
- Im Objekt kannst du unter **Zähler → Bearbeiten** die Zählernummer, die Zählerart, die Maßeinheit, den Standort und das Einbaudatum korrigieren oder den Zähler einer anderen Einheit im selben Haus zuordnen. Die bisherigen Zählerstände bleiben erhalten ([#513](https://github.com/OliverHennhoefer/mietkartei.de/pull/513)).
- Über die REST-API und den MCP-Server kannst du Zähler mit `update_meter` bearbeiten und für Umlageschlüssel `water` als `meterKind` angeben. Exporte mit diesem Wert kannst du ab Version 0.15.0 einspielen ([#513](https://github.com/OliverHennhoefer/mietkartei.de/pull/513)).

### Behoben

- Sind mehr als 25 % der Fläche von Verbrauchsschätzungen betroffen, gilt die Verteilung nach Fläche gemäß § 9a Abs. 2 HeizKV nur für Heiz- und Warmwasserkosten. Frisch- und Abwasser werden weiterhin nach dem gewählten Umlageschlüssel abgerechnet ([#513](https://github.com/OliverHennhoefer/mietkartei.de/pull/513)).
- Die Abrechnung erkennt, wenn im Abrechnungszeitraum für eine Einheit kein passender Zähler in Betrieb war. Hinweise auf Schätzungen und fehlende Zwischenablesungen führen zum betroffenen Zähler ([#513](https://github.com/OliverHennhoefer/mietkartei.de/pull/513)).
- **Einstellungen → Datenübernahme** erklärt jetzt, wie du gespeicherte JSON-Dateien aus dem früheren Nebenkostenrechner als Entwurf übernimmst. Der veraltete Link zum Rechner entfällt. Die Linkvorschau der Website zeigt die Musterabrechnung ([#515](https://github.com/OliverHennhoefer/mietkartei.de/pull/515)).

## [0.14.0] - 2026-12-21

### Neu

- Allgemeine **Terminvergabe** unter **Termine & Fristen → Terminvergabe** (bisher **Fristen**): Für wiederkehrende oder einmalige Termine wie Rauchwarnmelderprüfungen, Wartungen oder Zählerablesungen legst du Zeitfenster an und erhältst einen öffentlichen Buchungslink sowie einen fertigen Aushang als PDF mit QR-Code, Link und Kontaktdaten, dessen Text sich direkt im Vorschau-Dialog anpassen lässt. Bewohner oder Gäste buchen ohne Konto mit Name, Kontakt und optionalem Hinweis zur Wohnung, erhalten eine `.ics`-Kalenderdatei und einen eigenen Link zum Verlegen oder Absagen. Bestehende Besichtigungstermine in der Neuvermietung bleiben unverändert ([#511](https://github.com/OliverHennhoefer/mietkartei.de/pull/511)).
- Hinweise auf neue Versionen für selbst gehostete Installationen (Docker/NAS und Cloudflare): Kontoinhaber sehen an der Versionsnummer unten in der Seitenleiste einen Zähler für verpasste Releases und unter **Einstellungen → Updates** die deutschen Versionshinweise samt passender Anleitung zum Aktualisieren. Die Prüfung läuft einmal am Tag sowie per Klick auf **Nach Updates suchen** gegen `https://mietkartei.de/releases.json`, ohne Kontodaten zu übertragen; mit `UPDATE_CHECK_URL=off` lässt sie sich abschalten ([#507](https://github.com/OliverHennhoefer/mietkartei.de/issues/507)).

## [0.13.1] - 2026-12-21

### Behoben

- Unter **Aufgaben** erscheint kein Hinweis „Mietvertrag anlegen“ mehr für eine leerstehende Einheit, wenn bereits ein künftiger Mietvertrag für sie angelegt ist ([#504](https://github.com/OliverHennhoefer/mietkartei.de/issues/504)).

## [0.13.0] - 2026-12-18

### Neu

- Zahlungen eines Belegs: Ausgaben lassen sich mit dem Beleg verbinden, den sie bezahlt haben, etwa die zwölf Gas-Abschläge und die Nachzahlung mit der Jahresrechnung oder die vier Raten der Grundsteuer mit dem Bescheid. Der Beleg zeigt, was bezahlt und was noch offen ist, und bietet passende Ausgaben desselben Objekts zum Zuordnen an. Mit „Bezahlt am“ beim Erfassen oder „Zahlung erfassen“ legt der Beleg die Ausgabe für die Anlage V gleich mit an. Unter Ausgaben steht bei jeder verbundenen Ausgabe der Beleg mit seiner Datei. Auch über die REST-API und den MCP-Server (`link_expenses_to_cost_item`).
- Bank: Beim Buchen einer Abbuchung als Ausgabe schlägt mietkartei offene Belege vor, deren offener Betrag genau passt oder deren Lieferant der Empfänger ist, und verbindet die Ausgabe mit dem gewählten Beleg. Auch über die REST-API (`costItemId` bei `assign_bank_transaction_as_expense`).
- Belege: Die Liste zeigt, was bezahlt und was offen ist, und weist für ein vergangenes Jahr auf wiederkehrende Betriebskosten ohne Beleg hin, etwa Gas-Abschläge ohne Jahresrechnung. Derselbe Hinweis steht im Entwurf der Nebenkostenabrechnung.
- Bank: Ein Umsatz, der zu einer schon von Hand erfassten Ausgabe passt (gleicher Betrag, höchstens 45 Tage auseinander), bietet „Verbinden“ an, statt das Geld ein zweites Mal als Ausgabe zu buchen. Eine bestätigte Regel bucht einen solchen Umsatz beim Import nicht selbst. Hebt man die Zuordnung auf, bleibt die von Hand erfasste Ausgabe erhalten.

### Geändert

- Überweist du einem Mieter das Guthaben aus seiner Nebenkostenabrechnung, schlägt die Zuordnung unter Bank jetzt seinen Mietvertrag vor, wenn der Betrag genau dem Guthaben entspricht. Bisher bot sie für ausgehendes Geld nur „Ausgabe“ an.

### Behoben

- Ausgaben für den gesamten Bestand fehlten ohne Hinweis in der Anlage V. Die Steuerübersicht nennt sie jetzt mit Anzahl und Summe des Jahres. Bei einer neuen Ausgabe und in der Bankzuordnung ist „Gesamter Bestand“ nicht mehr die Vorgabe: Wer nur ein Objekt hat, findet es vorausgewählt, bei mehreren wählst du unter **Betrifft** bewusst ein Objekt, eine Einheit oder „Gesamter Bestand“.

## [0.12.0] - 2026-12-16

### Neu

- Bescheinigung nach § 35a EStG in der Nebenkostenabrechnung: Im Beleg trägst du ein, ob es eine haushaltsnahe Dienstleistung (etwa Treppenhausreinigung, Gartenpflege, Hausmeister) oder eine Handwerkerleistung (etwa Wartung, Schornsteinfeger) ist und wie hoch die Arbeitskosten sind. Die Abrechnung bescheinigt jedem Wohnungsmieter seinen Anteil daran je Kostenart und die Summen für die Steuererklärung. Bei Reinigung, Gartenpflege, Hauswart, Aufzug und Schornsteinreinigung ist die Art vorausgewählt. Auch über die REST-API und den MCP-Server (#486).

### Behoben

- Ohne Zugriff auf die Kontodaten verwies der Assistent bei Fragen zum Konto auf andere KI-Assistenten und den MCP-Server und erklärte deren Einrichtung. Jetzt sagt er, dass der Kontoinhaber ihm unter Einstellungen → Zugänge das Lesen der Daten erlauben kann, und beantwortet die Frage danach direkt im Chat.

## [0.11.0] - 2026-12-15

### Neu

- Der Assistent beantwortet Auswertungsfragen zu deinem Konto, etwa „Welcher Mieter ist am wenigsten profitabel?“: Er vergleicht die Mietverträge nach dem, was die Mieter gezahlt und an Kosten verursacht haben (Reparaturen ihrer Wohnung, Anteil an den Kosten des Hauses nach Fläche, Rückstand und Mahnungen). Außerdem liest er Rendite und Cashflow, die Prognose, den Nebenkosten-Vergleich mit dem Betriebskostenspiegel, was die Miete eines Vertrags als Nächstes darf, Übergabeprotokolle, Kautionsabrechnungen, Bankkonten, Zählerstand-Verläufe und das Protokoll. Dieselben Werkzeuge hat der MCP-Server.

### Geändert

- Umlageschlüssel und Abrechnungskreis im Beleg verständlicher: Die Auswahl „Standard der Kostenart“ entfällt. Stattdessen sind die Einstellungen der Kostenart vorausgewählt und mit „Vorgabe“ markiert, ein Hinweis erklärt den Abrechnungskreis. Hat die Kostenart keinen Umlageschlüssel, fragt der Beleg nach einem. Bei einem Objekt ohne Abrechnungskreise erscheint das Feld nicht mehr. In den Kostenarten heißen die Spalten entsprechend „Umlageschlüssel“ und „Abrechnungskreis“ und die Felder „Umlageschlüssel (Vorgabe)“ und „Abrechnungskreis (Vorgabe)“.

### Behoben

- Der Assistent schnitt die Auswertung bei größeren Konten ab, fand Werkzeuge bei zusammengesetzten Wörtern wie „unprofitabelste“ oder Umlauten nicht und prüfte Eingaben für vorgeschlagene Änderungen erst beim Bestätigen statt direkt vor dem Vorschlag.
- Gibt eine Kostenart einen Abrechnungskreis oder einen eigenen Umlageschlüssel eines Objekts vor, lassen sich ihre Belege für andere Objekte wieder speichern, auch über die REST-API. Bisher kam die Meldung, Kreis oder Schlüssel gehörten nicht zum Objekt; jetzt gilt die Vorgabe nur für ihr eigenes Objekt.

## [0.10.0] - 2026-12-15

### Neu

- Hilfe-Assistent unten rechts in der App: Er beantwortet Fragen zur Bedienung und zur Vermietung aus der Dokumentation, verlinkt die passende Seite der App und hebt sie beim Öffnen in Neon hervor. Daten aus dem Konto sieht er nicht. Vor der ersten Frage zeigt der Chat, an welchen Anbieter die Fragen gehen, und fragt nach der Zustimmung. Jedes Konto hat ein monatliches Kontingent mit sichtbarem Zähler, die Demo beantwortet zwei Fragen. Unter Einstellungen → Darstellung blendest du ihn für dich aus. Selbst gehostete Installationen schalten ihn mit `ASSISTANT_PROVIDER` und `ASSISTANT_API_KEY` ein (Anthropic, OpenAI oder Google); ohne gibt es keinen Assistenten.
- Der Hilfe-Assistent kann mit deinen Daten arbeiten: Unter Einstellungen → Zugänge gibst du ihm wie einem Mitverwalter eine Rolle. Als Leser beantwortet er Fragen zu deinem Konto, etwa wer im Rückstand ist. Als Verwalter schlägt er Änderungen vor, die erst nach deiner Bestätigung im Chat ausgeführt werden und im Protokoll stehen. Er nutzt dieselben Werkzeuge wie der MCP-Server. Dafür bestätigst du einmal, dass die nötigen Daten an den Anbieter gehen. Außerdem kannst du dort einen eigenen API-Schlüssel hinterlegen; dann entfällt das Monatslimit.

## [0.9.0] - 2026-12-14

### Neu

- Zuordnungsregeln auf ein Gegenkonto haben eine Richtung: Eingänge und Ausgänge, nur Eingänge oder nur Ausgänge. Bezahlst du einen Mieter etwa für die Hausordnung, bucht eine Regel für seine Ausgänge diese Zahlungen, ohne seine Miete zu berühren.
- Gegenkonten und Dienstleister legst du direkt am offenen Umsatz an; danach geht es zurück zum Umsatz, und der neue Eintrag ist schon gewählt.

### Geändert

- Unter jedem offenen Umsatz wählst du bei „Buchen als“ sichtbar zwischen Miete oder Kaution, Ausgabe (oder Erstattung) und Privat oder Sonstiges, statt die anderen Wege aufzuklappen.
- Für Geld, das du überweist, schlägt mietkartei keinen Mietvertrag mehr vor, auch wenn es an einen Mieter geht.
- Eine Ausgabe an einen Mieter macht seine Mietregel nicht mehr zum bloßen Vorschlag.

## [0.8.1] - 2026-12-11

### Behoben

- Dialoge mit mehreren Abschnitten, etwa „Einheit anlegen“, „Versicherung anlegen“, „Hausgeldabrechnung erfassen“ und „Neuvermietung bearbeiten“, zeigen ihre Abschnitte wieder untereinander statt verschoben nebeneinander ([#463](https://github.com/OliverHennhoefer/mietkartei.de/issues/463)).
- Lange Titel und Feldnamen wie „Wohnungseigentümergemeinschaft“ werden umbrochen, statt in die Felder daneben zu laufen.
- Hinweise, Warnungen und die Kostenliste in Dialogen nutzen wieder die ganze Breite.

## [0.8.0] - 2026-12-11

### Neu

- Ein KI-Assistent steuert über den MCP-Server und die REST-API jetzt fast die ganze App: Objekte, Einheiten, Mieter und Mietverträge anlegen, ändern, archivieren und löschen, Kündigungen, Kaution und Kautionsabrechnung, Mietänderungen und Mieterhöhungen, Mietkonto und Mahnungen, Betriebskosten mit Abrechnung, Zähler, Versicherungen, Steuerangaben, Ausgaben, Aufgaben, Dienstleister, Bank, Mieterportal und Neuvermietung mit Besichtigungen und Interessenten. Jede Änderung läuft durch dieselben Prüfungen wie das Formular in der App. Dokumente lädt der Assistent jetzt auch über MCP hoch und liest sie. Konto, Einstellungen, Zugänge, Abo und Kontoabruf bleiben der App vorbehalten.

### Geändert

- Mietvertrag: Unter „Vertragsende“ steht jetzt, dass ein Vertrag nicht archiviert, sondern beendet wird und nach dem Vertragsende unter „Beendet“ in der Liste steht (#457).

### Behoben

- Die Auswertung zählt den Leerstand jetzt ab dem Kaufdatum des Objekts, nicht erst ab dem Anlegen der Einheit oder dem ersten Mietvertrag (#458). Das Kaufdatum lässt sich dafür beim Objekt unter „Bearbeiten“ eintragen, auf der Steuer-Seite auch ohne die übrigen AfA-Angaben. Fehlt es, nennt die Auswertung, ab wann sie den Leerstand zählt, und der Vergleich zeigt das für jede Einheit.
- Ein Objekt mit Kaufpreis aus der Rendite, aber ohne Kaufdatum, ließ sich nicht mehr bearbeiten, weil die App fälschlich eine AfA annahm. Auf der Steuer-Seite lässt sich das Kaufdatum jetzt auch dann allein speichern, wenn der Kaufpreis aus der Rendite schon eingetragen ist.
- MCP und REST-API: Finanzierung und AfA behalten Angaben, die ein Aufruf weglässt, statt sie zu leeren. Umlageanteile mit Dezimalkomma („85,5“) kommen vollständig an, und eine unlesbare Liste wird abgelehnt, statt alle Anteile zu löschen. Ein Nachweis eines Interessenten wird nur noch zurückgenommen, wenn der Aufruf das ausdrücklich sagt. Zähler werden beim Ändern und Löschen über ihre eigene ID angesprochen, Änderungen geben nicht mehr die ID des Objekts als ihre aus, und die Liste der Neuvermietungen enthält keine Token-Hashes mehr.

## [0.7.0] - 2026-12-09

### Neu

- Feedback direkt aus der App: „Feedback“ unten in der Seitenleiste öffnet ein kleines Formular mit Titel und Beschreibung, das mit technischen Angaben (Version, Seite, Browser) an die Entwickler geht. Selbst gehostete Installationen schicken es ohne E-Mail-Adresse an mietkartei.de; `FEEDBACK_URL=off` blendet es aus. Es geht nur etwas raus, wenn jemand das Formular abschickt (#455).

## [0.6.5] - 2026-12-08

### Geändert

- Mietverträge zeigt beendete Verträge nicht mehr zwischen den laufenden, sondern zugeklappt darunter unter „Beendet“, die zuletzt beendeten zuerst (#453). Die Anleitung zur Neuvermietung erklärt jetzt auch, wie du ausgezogene Mieter archivierst.

## [0.6.4] - 2026-12-07

### Neu

- Bank → Konten zeigt je Bankverbindung den letzten Umsatz und den letzten Import, der Import zeigt beides unter der gewählten Bankverbindung. Die Erinnerung „Kontoauszug importieren“ in den Aufgaben öffnet den Import gleich mit dem richtigen Konto.
- Sicherheitskontakt nach RFC 9116: Die App, die Demo und die Dokumentation nennen unter `/.well-known/security.txt` die Adresse für Sicherheitsmeldungen, wie es die Website schon tut. Selbst gehostete Instanzen liefern die Datei ebenfalls aus, ohne Angabe einer kanonischen Adresse.

### Geändert

- Mietkonto: Die Übersicht zeigt zunächst nur aktive Mietverträge, über „Alle“ und „nur Rückstände“ lässt sich umschalten. Stehen beendete oder künftige Verträge im Rückstand, weist ein Hinweis darauf hin. Verträge im Rückstand stehen weiter oben, danach aktive, künftige und beendete.

## [0.6.3] - 2026-12-07

### Geändert

- Schnellere Seiten und Hinweise: Die Liste der Mietverträge lädt nur noch die Einheiten und Objekte, die sie braucht. Die täglichen Hinweise und Fristen-Mails werden je Konto nur einmal zusammengestellt, auch wenn mehrere Personen sie bekommen. Die REST-API rechnet bei bereits zugeordneten Bankumsätzen keine Vorschläge mehr aus.
- Auswertung „Ausgaben“: Beträge stehen in Ziffern gleicher Breite, wie auf den anderen Seiten der Auswertung.
- Selbst hosten mit Docker: Das Image baut auf dem aktuellen Node-26-Image auf. Die übrigen Abhängigkeiten sind auf den neuesten Stand gebracht.

### Behoben

- Beim Löschen eines Belegs der Betriebskosten werden dessen Dokumente jetzt im selben Schritt gelöscht. Bricht das Löschen ab, bleiben Beleg und Dokumente vollständig erhalten. Die Dateien liegen wie bisher noch eine Zeit lang im Papierkorb.
- Bricht der Export „Alle Daten herunterladen“ oder ein Belegpaket mittendrin ab, werden die offenen Dateien sauber geschlossen.

## [0.6.2] - 2026-12-06

### Behoben

- Mietvertrag und Mietänderung: Bei der Betriebskostenart „In der Miete enthalten“ bleibt das Betragsfeld für Betriebskosten jetzt ausgeblendet und es wird kein zusätzlicher Betrag gespeichert (analog zu Heizkosten bei eigenem Versorgungsvertrag des Mieters). Bestehende Inklusiv-Verträge mit einem früher gespeicherten Betrag behalten diesen beim Bearbeiten weiterhin ([#433](https://github.com/OliverHennhoefer/mietkartei.de/issues/433), [#434](https://github.com/OliverHennhoefer/mietkartei.de/pull/434)).
- Selbst betreiben auf Cloudflare: Das Update-Skript (`scripts/selfhost-update.mjs`) liest benutzerdefinierte `wrangler.jsonc`-Dateien robuster, auch wenn Zeichenketten Kommas vor Klammern enthalten.

## [0.6.1] - 2026-12-06

### Geändert

- Im Mietvertrag heißen die Kostenbeträge jetzt nach dem gewählten Kostenmodell, etwa „Betriebskostenpauschale“, „Heizkostenpauschale“ oder „Betriebskosten zusätzlich zur Kaltmiete“. Das gilt im Vertragsformular, auf der Vertragsseite und bei einer Mietänderung. Bei Inklusivmiete steht dabei, dass der Betrag zur Kaltmiete addiert wird.
- Selbst hosten mit Docker: Die mitgelieferte `compose.yml` nimmt ohne `MIETKARTEI_TAG` jetzt das Image `stable`, also das neueste Release, statt des Entwicklungsstands `latest`.
- Schnellere Abfragen durch zusätzliche Indizes in der Datenbank, etwa für das Löschen alter Mietinteressenten, den Abgleich von Bankumsätzen und das Änderungsprotokoll.

### Behoben

- Fotos einer Aufgabe, etwa zu einem Schaden, bleiben erhalten, wenn der zugehörige Mietvertrag, die Einheit oder das Objekt gelöscht wird.
- Anlage V: Ein Guthaben, das mit Mietforderungen verrechnet wird, verteilt sich jetzt richtig auf Miete und Umlagen.
- Die Nebenkostenabrechnung zum Herunterladen stürzt bei zwei gleichen Hinweisen nicht mehr ab und verliert nach dem Öffnen einer gespeicherten Datei aus dem Beispiel keine Änderungen mehr.
- **Darstellung** öffnet sich im Einstellungsdialog wieder im Dialog. Die Karte für Push-Benachrichtigungen bleibt in Browsern ohne Service Worker nicht mehr beim Prüfen hängen.
- Das Belegpaket einer Abrechnung entsteht jetzt Stück für Stück und bricht bei vielen Belegen nicht mehr ab. Auf Cloudflare führen gleichzeitige Kartenanfragen und große Bankzuordnungen nicht mehr zu Fehlern.
- Selbst hosten mit Docker: Beim Stoppen schließt mietkartei die Datenbank sauber. Die Sicherung vor einem Update und die nächtliche Sicherung schreiben ihre Kopien erst unter einem vorläufigen Namen. Die nächtliche Sicherung meldet keinen Fehler mehr, wenn während des Laufs ein Dokument hochgeladen oder gelöscht wird.

### Sicherheit

- Webhooks für Benachrichtigungen erreichen keine Link-Local- und Cloud-Metadaten-Adressen mehr, auf app.mietkartei.de auch keine internen Adressen.
- Beim Einspielen eines Exports prüft mietkartei die Dateitypen der Dokumente und die Kontoangaben.
- Weiterleitungen nach der Anmeldung nehmen nur noch Pfade innerhalb von mietkartei an. Seiten mit Einladungs- und Passwort-Links werden nicht mehr zwischengespeichert. Für E-Mail-Bestätigungen und Push-Tests gilt eine Begrenzung der Anfragen.
- Die Programmteile, die Kontoauszüge (CAMT) und Excel-Dateien lesen, sind gegen manipulierte Dateien gehärtet.

## [0.6.0] - 2026-12-05

### Neu

- Besichtigungstermine zum Selbstbuchen: In einer Neuvermietung legst du unter **Besichtigungstermine** Zeitfenster an, etwa einen Abend in 20-Minuten-Terminen oder eine Sammelbesichtigung für mehrere Personen. Den Link zur Terminbuchung schickst du Interessenten, zum Beispiel in deiner Antwort auf dem Immobilienportal. Sie wählen einen freien Termin und geben nur Name und E-Mail oder Telefon an, ohne Konto. Danach stehen sie mit dem Termin in der Liste der Interessenten, wo du sie wie gewohnt bewertest und vergleichst. Über einen eigenen Link verlegen oder sagen sie den Termin ab und tragen ihn in ihren Kalender ein. Siehe [Neuvermietung und Mietinteressenten](https://docs.mietkartei.de/anleitungen/neuvermietung/).
- Heizkosten nach beheizter Fläche: Jede Einheit hat ein optionales Feld **Beheizte Fläche**. Setzt du im Umlageschlüssel der Heizung das Häkchen **nach beheizter Fläche verteilen**, verteilt die Abrechnung den Flächenanteil der Heizkosten nach dieser Fläche (§ 7 Abs. 1 HeizKV); Einheiten ohne beheizte Fläche zählen mit ihrer Wohnfläche. Warmwasser bleibt bei der Wohnfläche. Der Import und Export von Objekten und Einheiten hat dafür die Spalte **Beheizte Fläche**. Danke an [@ms1600](https://github.com/ms1600) für den Vorschlag ([#414](https://github.com/OliverHennhoefer/mietkartei.de/issues/414)).
- Selbst hosten mit Docker: mietkartei sichert sich jede Nacht selbst. Es legt eine Kopie der Datenbank je Tag an, behält die letzten sieben und spiegelt die Dokumente daneben. Mit `BACKUP_DIR` legst du die Sicherung auf eine zweite Platte oder Freigabe, siehe [Selbst hosten](https://docs.mietkartei.de/selbst-hosten/).
- Bereiche der Seitenleiste ausblenden: Unter **Einstellungen → Darstellung** wählst du ab, welche Bereiche du nicht brauchst, etwa Fristen, Bank oder Dienstleister. Sie verschwinden aus der Seitenleiste und dem Handymenü, bleiben über ihre Links aber erreichbar. Aufgaben, Objekte, Mieter, Mietverträge und Mietkonto bleiben immer sichtbar. Die Einstellung gilt pro Person.

### Geändert

- **Neuvermietung** steht wieder als eigener Bereich im Menü unter Bestand.
- Selbst hosten: Das Docker-Image `stable` zeigt immer auf das neueste Release und ist jetzt die Empfehlung in der [Anleitung](https://docs.mietkartei.de/selbst-hosten/). `latest` bleibt der laufende Entwicklungsstand. Das **Update** einer Kopie im eigenen Cloudflare-Konto holt jetzt das neueste Release statt des Entwicklungsstands; ist die Kopie schon weiter, bleibt sie bis zum nächsten Release, wie sie ist. Startet die Docker-Version mit einer Datenbank, die eine neuere Version schon aktualisiert hat, meldet sie das im Protokoll.
- Selbst hosten: Die Obergrenzen je Konto von app.mietkartei.de, etwa 2.000 Dokumente mit zusammen 1 GB, gelten auf einer eigenen Installation nicht mehr, auch nicht beim Einspielen eines Exports. So lässt sich auch ein großer Bestand jederzeit sichern und zurückholen. Mit `ACCOUNT_LIMITS=on` gelten sie wieder.

### Behoben

- Gehostete Version: Die wöchentlichen Sicherungen der Datenbank schreiben jetzt erst alle Tabellen und dann die Daten. Bisher lehnte Cloudflare das Einspielen dieser Sicherungen ab, weil Daten vor ihrer Tabelle kamen; das betraf alle Sicherungen seit Anfang November. Jede neue Sicherung wird gleich nach dem Schreiben probeweise eingespielt und geprüft. Für dich ändert sich nichts.

## [0.5.0] - 2026-12-04

### Neu

- Dokumente über die REST-API hochladen: `POST /api/v1/documents` nimmt eine Datei als `multipart/form-data` an, wahlweise gleich zugeordnet und mit `requestId` gegen doppelte Uploads. So übernimmt ein Skript etwa Belege aus Paperless-ngx; die Anleitung unter [KI-Assistenten](https://docs.mietkartei.de/anleitungen/ki-assistenten/#dokumente-hochladen) enthält ein Beispiel. Dazu kommen `GET /api/v1/documents`, `GET /api/v1/documents/{id}/file` und `POST /api/v1/documents/{id}/links`. Danke an [@ms1600](https://github.com/ms1600) für den Vorschlag ([#409](https://github.com/OliverHennhoefer/mietkartei.de/issues/409)).
- Posteingang unter **Dokumente**: Dokumente ohne Zuordnung zeigt mietkartei mit einem Hinweis an und filtert auf Wunsch nach ihnen. Ein Klick auf den Namen öffnet das Dokument, dort ordnest du es einem Objekt, einer Einheit, einem Mietvertrag, einem Mieter, einem Beleg oder einer Ausgabe zu, auch nachträglich.
- Belege für Ausgaben: Beim Erfassen oder Bearbeiten einer Ausgabe hängst du die Rechnung als PDF oder Foto an. Die Liste der Ausgaben zeigt sie in der Spalte **Beleg**, unter **Dokumente** steht sie bei der Ausgabe. Wird die Ausgabe gelöscht, bleibt das Dokument erhalten.

## [0.4.1] - 2026-12-02

### Behoben

- Konto zurücksetzen: Das Zurücksetzen löscht die Dokumente jetzt in einem Schritt und kann nicht mehr auf halbem Weg abbrechen, auch bei sehr vielen Dokumenten. Die Dateien bleiben wie bei jedem gelöschten Dokument 30 Tage aufbewahrt.
- Gehostete Version: Holt der Support den Stand eines Kontos aus einer Sicherung zurück, werden Dateien von Dokumenten, die erst danach hochgeladen wurden, nach 30 Tagen gelöscht, statt im Speicher liegen zu bleiben.

### Geändert

- Gehostete Version: Die stündliche Sicherung kopiert nur noch Dokumente ohne aktuelle Kopie, statt jedes Mal alle Dateien durchzugehen. Für dich ändert sich nichts.

## [0.4.0] - 2026-12-02

### Neu

- Firmen als Mieter: Ein Mieter kann eine Firma sein, etwa für einen Stellplatz oder einen Laden. Im Mieterformular trägst du unter **Firma (optional)** den Namen ein, Vor- und Nachname bleiben als Ansprechperson. Listen, Mieterseite und Steuerübersicht zeigen die Firma, Briefe gehen an die Firma „z. Hd.“ der Ansprechperson und begrüßen sie mit Namen. Die Datenübernahme liest eine Spalte „Firma“, der Export als Tabelle enthält sie.
- Papierkorb für Dokumente: Ein gelöschtes Dokument ist nicht sofort weg, sondern bleibt 30 Tage im Papierkorb, bevor mietkartei es endgültig löscht. In der gehosteten Version liegt außerdem von jedem Dokument eine Kopie in einem zweiten Speicher in der EU, die nach zwölf Wochen gelöscht wird. Wer selbst mit Docker hostet, findet den Papierkorb im Ordner `trash/` des Dokumentenordners. Wird ein Konto gelöscht, verschwinden seine Dokumente, ihr Papierkorb und ihre Kopien sofort.
- Gehostete Version: Wer versehentlich etwas gelöscht hat, etwa ein Objekt, dem kann der Support den Stand seines Kontos aus einer Sicherung zurückholen, ohne andere Konten zurückzusetzen.

### Geändert

- Protokoll: Entfernst du einen Mitverwalter, steht sein Name weiter bei den Änderungen, die er gemacht hat. Bisher stand dort danach niemand. Änderungen von Mitverwaltern, die vor diesem Update entfernt wurden, bleiben ohne Namen.
- Export einspielen: Das Einspielen prüft jeden Wert, bevor es etwas ändert, und lehnt eine von Hand oder mit einem anderen Programm bearbeitete Datei mit unmöglichen Werten ab, etwa einem Text in einem Betrag, ebenso einen Export mit mehr Einträgen, als ein Konto haben darf. Siehe [Umziehen und Daten mitnehmen](https://docs.mietkartei.de/anleitungen/umziehen/).
- Datenbank: Die Verknüpfungen zwischen den Einträgen sind strenger abgesichert, damit spätere Updates keine Daten verlieren können. Die gehostete Version prüft ihre Daten jede Nacht auf Widersprüche und probiert jedes Update vorher an einer Kopie aus. Für dich ändert sich nichts.

### Inkompatibel

- Exportformat: In `export.json` stehen Konto und Rolle eines Benutzers nicht mehr bei `users`, sondern in der neuen Liste `memberships`. Das betrifft nur eigene Skripte, die `export.json` lesen. Ältere Exporte lassen sich weiter einspielen. Siehe die [technische Beschreibung des Exportformats](https://github.com/OliverHennhoefer/mietkartei.de/blob/main/.github/EXPORT_FORMAT.md).

## [0.3.0] - 2026-11-30

### Neu

- Mieterportal: Im Reiter **Mieterportal** eines Mietvertrags erstellst du einen geheimen Link für die Mieter und gibst ihn selbst weiter, als QR-Code auf einem Brief, per E-Mail oder Messenger. Darüber sehen die Mieter ohne Konto ihre zugestellten Betriebskostenabrechnungen und die Dokumente, die du freigibst. Sie melden Zählerstände mit Foto, die du nach Prüfung übernimmst, und Schäden mit bis zu drei Fotos, die als Reparatur unter **Aufgaben** ankommen, fällig am Tag der Meldung, sodass deine Benachrichtigungen davon erzählen. Der Link gilt bis zwölf Monate nach Vertragsende. Siehe [Mieterportal](https://docs.mietkartei.de/anleitungen/mieterportal/).
- Ausgaben übernehmen: Die Datenübernahme kennt die neue Art **Ausgaben**, etwa aus dem Finanzexport einer anderen Software oder einer Excel-Liste: Datum, Betrag, Kategorie und Beschreibung, dazu Objekt und Einheit. Die Kategorie erkennt sie am Namen, und eine Datei mit nur negativen Beträgen wie im Kontoauszug liest sie als Ausgaben. Doppelte Ausgaben legt sie nicht an.
- Datenübernahme aus Win-CASA: Die Spaltenkürzel der Win-CASA-Vorlage, etwa ONR, EBEZ, WHFL, BVNAME, BNAME, EINZUG, MIETE, BK und HK, ordnet die Datenübernahme selbst zu.
- Excel-Dateien übernehmen: **Einstellungen → Datenübernahme** liest jetzt auch Excel-Dateien (.xlsx) direkt, das erste Tabellenblatt mit Datumsangaben und Beträgen so, wie Excel sie anzeigt. Das Speichern als CSV entfällt. Siehe [Von Excel umsteigen](https://docs.mietkartei.de/anleitungen/von-excel-umsteigen/).
- Export als Tabellen: Der Export unter **Einstellungen → Export** enthält jetzt auch Objekte und Einheiten, Mieter, Mietverträge, Zahlungen und Ausgaben als CSV-Dateien im Ordner `tabellen/`. Sie öffnen sich in Excel und haben die Spalten der Datenübernahme, lassen sich also unverändert wieder in mietkartei oder in eine andere Software übernehmen. Welche Felder `export.json` enthält, beschreibt die neue [technische Beschreibung des Exportformats](https://github.com/OliverHennhoefer/mietkartei.de/blob/main/.github/EXPORT_FORMAT.md).

### Behoben

- Mietverträge und Betriebskostenabrechnungen: Wer zwei Mietverträge für dieselbe Einheit im selben Zeitraum oder zwei sich überschneidende Abrechnungszeiträume für ein Objekt gleichzeitig speichert, etwa in zwei Tabs oder zusammen mit einem Mitverwalter, bekommt für den zweiten jetzt dieselbe Ablehnung wie sonst auch. Bisher konnten in diesem Fall beide gespeichert werden.
- KI-Assistenten und REST-API: Ging die Antwort auf eine Buchung verloren, etwa nach einer Zeitüberschreitung, legte ein neuer Versuch die Zahlung, die Aufgabe, den Beleg oder die Ausgabe ein zweites Mal an. Diese Aufrufe nehmen jetzt eine selbst gewählte `requestId` an; derselbe Aufruf mit derselben `requestId` antwortet mit dem schon angelegten Datensatz, statt ihn doppelt anzulegen. Siehe [KI-Assistenten](https://docs.mietkartei.de/anleitungen/ki-assistenten/).
- Straßenkarten: Konnte ein Teil der Straßenkarte nicht geladen werden, zeigte die Objektliste die kleine Karte eines Objekts oder eine Kachel der Karte bis zu einer Woche lang leer oder lückenhaft an. Jetzt lädt der Browser sie beim nächsten Aufruf neu, und eine Karte, die sich kurz nicht öffnen ließ, fehlt nicht mehr zehn Minuten lang.
- Neuvermietung: Wer bei einem abgelehnten Bewerber den Status erneut speichert oder von Absage auf zurückgezogen wechselt, startet die Löschfrist von drei Monaten nicht mehr neu. Sie zählt weiter ab der ersten Absage.
- Wiederkehrende Aufgaben: Wer eine erledigte Aufgabe wieder öffnet und erneut erledigt, bekommt keine zweite Folgeaufgabe mehr, solange die erste noch besteht.
- Selbsthosten: Lässt sich eine Datei im Dokumentenordner nicht lesen, etwa wegen fehlender Rechte, meldet mietkartei einen Fehler, statt das Dokument als fehlend zu behandeln.
- Export einspielen: Ein Export einer älteren Version von mietkartei verliert beim Einspielen in eine neuere nichts mehr. Der Export vermerkt jetzt, mit welchem Stand der Datenbank er geschrieben wurde, und das Einspielen holt nach, was sich seitdem geändert hat; Zuordnungsregeln aus einem Export von vor dem 23. November bekommen etwa ihren Namen. Ein Export einer neueren Version wird abgelehnt, statt Angaben wegzulassen, die die Instanz nicht kennt. Siehe [Umziehen und Daten mitnehmen](https://docs.mietkartei.de/anleitungen/umziehen/).

### Geändert

- Das Jahresabo der gehosteten Version kostet 45 € statt 50 € im Jahr, also drei Monate gratis gegenüber dem Monatsabo zu 5 €. Laufende Jahresabos behalten ihren bisherigen Preis.

## [0.2.0] - 2026-11-26

### Neu

- Kostenloser Rechner für die Nebenkostenabrechnung: Unter [mietkartei.de/nebenkostenabrechnung/erstellen](https://mietkartei.de/nebenkostenabrechnung/erstellen/) erstellt jeder ohne Konto eine Abrechnung für ein Haus: Wohnungen und Mieter mit Ein- und Auszug, die Kosten je Kostenart mit Umlageschlüssel, Verbrauch und CO₂-Aufteilung, dann ein PDF je Mieter. Der Rechner rechnet mit demselben Programmcode wie die App und druckt denselben Brief. Er läuft nur im Browser, die Eingaben werden nicht übertragen und lassen sich als Datei speichern und im nächsten Jahr übernehmen. Mit **Mit Beispiel ausprobieren** füllt ein Beispielhaus alle Felder, und unter **Brief ansehen** änderst du den Text jedes Briefs direkt auf dem Blatt; Beträge und Tabellen rechnet der Rechner. Bevor eine Datei Eingaben ersetzt oder ein neuer Zeitraum beginnt, fragt er nach. Die gespeicherte Datei übernimmst du unter **Einstellungen → Datenübernahme** in dein Konto: Haus, Wohnungen, Mieter, Belege und Verbräuche, mit der Abrechnung als Entwurf. Siehe [Nebenkostenabrechnung erstellen](https://docs.mietkartei.de/anleitungen/nebenkostenabrechnung/).
- DATEV-Buchungsstapel: Unter **Bank → DATEV** gibst du die zugeordneten Umsätze eines Zeitraums als Buchungsstapel für deinen Steuerberater aus, von der Kontonummer der Bankverbindung auf das Gegenkonto. Beraternummer und Mandantennummer trägst du einmal ein. Umsätze ohne Kontonummer zeigt die Seite mit dem Grund an. Siehe [Kontoauszüge importieren](https://docs.mietkartei.de/anleitungen/kontoauszuege-importieren/).
- Ausgaben aufteilen: Eine Überweisung, die mehrere Konten abdeckt, etwa das Hausgeld oder eine Darlehensrate mit Zins und Tilgung, buchst du mit **Auf mehrere Konten aufteilen?** auf bis zu vier Gegenkonten oder Kategorien. Beim nächsten Umsatz desselben Empfängers ist die Aufteilung vorbelegt.
- Summen je Gegenkonto: **Bank → Gegenkonten** zeigt je Konto, was im gewählten Jahr gebucht wurde, und was ohne Gegenkonto gebucht ist.
- Gegenkonten: Unter **Bank → Gegenkonten** legst du die Konten deiner Buchhaltung an, mit eigener Nummer, Art und Objekt, etwa 4401 Grundsteuer, 8005 Mieten oder 1890 Kapitalerträge. Mieten bucht mietkartei getrennt nach Kaltmiete und Nebenkosten-Vorauszahlungen auf die Konten des Objekts, Nachzahlungen aus einer Abrechnung auf Nebenkosten Vorjahr. Zinsen, Privatentnahmen und sonstige Einnahmen buchst du mit **Kapitalertrag, Privat oder sonstige Einnahme buchen**. Regeln können auf ein Gegenkonto zeigen, merken sich den Absender und buchen beim Import selbst. Jede Regel hat jetzt einen Namen. Siehe [Kontoauszüge importieren](https://docs.mietkartei.de/anleitungen/kontoauszuege-importieren/).
- Neuvermietung mit Mietinteressenten: Endet ein Vertrag, erinnert **Aufgaben** daran, und mit den Konditionen des letzten Vertrags legst du eine Neuvermietung an. Laufende Neuvermietungen stehen ebenfalls unter **Aufgaben**, alle unter **Neuvermietung**. Interessenten trägst du mit Kontakt und Besichtigung ein. Die Mieterselbstauskunft füllen sie über einen geheimen Link ohne Konto aus, oder du druckst sie als PDF. Sie fragt nur, was die Datenschutzaufsicht erlaubt, und zeigt die Datenschutzhinweise. Nachweise wie Ausweis, Bonität und Einkommen hakst du ab, ohne Kopien abzulegen. Der Vergleich zeigt Einkommen und Mietbelastung nebeneinander, und **Zusage geben und Mietvertrag anlegen** macht aus dem Bewerber Mieter und Vertrag. Abgelehnte Bewerber löscht mietkartei drei Monate nach der Absage von selbst. Siehe [Neuvermietung und Mietinteressenten](https://docs.mietkartei.de/anleitungen/neuvermietung/).
- Beträge wie DATEV eingeben: Unter Einstellungen › Darstellung stellst du **Beträge eingeben** auf „Wie DATEV“. Dann sind die letzten zwei Ziffern die Cent, „600“ heißt 6,00 € und „60000“ 600,00 €. Mit Komma oder Punkt getippte Beträge liest mietkartei weiter wie gewohnt. Die Einstellung gilt nur für dich.
- Mieter je Objekt: Die Mieterliste hat eine Auswahl **Objekt** und zeigt dann nur die Mieter, die dort mieten oder bald einziehen. Ohne Auswahl stehen die Mieter unter der Überschrift ihres Objekts, die mit Rückstand oder Umzug vorneweg. Auf der Seite eines Objekts führt „Mieter dieses Objekts“ zur gefilterten Liste.
- Mehrere Mieter und Mietverträge hintereinander anlegen: **Speichern und nächsten Mieter** und **Speichern und nächsten Mietvertrag** speichern und öffnen gleich ein leeres Formular, darüber steht, was gerade angelegt wurde. Nach **Mieter anlegen** führt der Hinweis über dem Mietvertrag auch zu „Nächsten Mieter anlegen“.
- Geburtsdatum beim Mieter: Das Mieterformular hat ein optionales Feld **Geburtsdatum**, die Mieterseite zeigt es an. Die Datenübernahme liest es aus einer Spalte „Geburtsdatum“, etwa im Format 14.03.1980. Bestehende Mieter bleiben unverändert, bis du es einträgst.
- Benachrichtigungen: mietkartei erinnert dich von selbst an Fristen und Aufgaben, höchstens dreimal je Frist und gesammelt einmal am Tag zu deiner Uhrzeit. Unter Einstellungen → Benachrichtigungen schaltest du Hinweise per E-Mail ein oder mit einem Tipp als Mitteilung auf dem Handy oder Computer, auf dem du gerade bist, ohne weitere App und ohne Konto. Auf dem iPhone und iPad legst du mietkartei dafür erst auf den Home-Bildschirm; die Seite erklärt die drei Schritte. Jede Mitteilung ist für dein Gerät verschlüsselt, und ohne „Mit Namen der Mieter“ gehen keine Namen mit. Für n8n, Home Assistant und Co. gibt es zusätzlich einen Webhook.
- Heizkosten im eigenen Vertrag des Mieters: Hat ein Mieter einen eigenen Gas- oder Wärmevertrag, etwa für eine Etagenheizung, wählst du im Mietvertrag bei **Heizkosten** „Mieter zahlt direkt an den Versorger“. Das Feld für die Heizkostenvorauszahlung entfällt, die Abrechnung sagt dem Mieter, dass Gas und Wärme nicht enthalten sind, und die Wartung der Heizung wird mit den Betriebskosten abgerechnet statt als Heizkostenpauschale beim Vermieter zu bleiben. Bekommt die Wohnung trotzdem einen Anteil an den Brennstoffkosten einer Zentralheizung, weist der Entwurf darauf hin.
- Garage oder Stellplatz im Mietvertrag: Wird eine Garage mit der Wohnung vermietet, trägst du ihre Miete getrennt von der Kaltmiete der Wohnung unter „Miete Garage/Stellplatz“ ein, beim Anlegen des Vertrags und bei einer Mietänderung unter „Änderung ab Datum“. Vertrag und Miethöhe zeigen die Kaltmiete ohne Garage und deren Miete daneben; bei einer Staffel, einem Erhöhungsverlangen und der Zustimmung gibst du nur die Kaltmiete der Wohnung ein, die Garagenmiete bleibt. Die Mieterhöhung nach § 558 BGB rechnet Kappungsgrenze und Vergleichsmiete je m² dann nur mit der Miete der Wohnung, und das Schreiben nennt den unveränderten Garagenanteil. Die Steuerübersicht führt den Anteil in Zeile 26, das Mietniveau, die Auswertung je m² und die Prognose lassen ihn bei der Wohnung weg. Bestehende Verträge haben keinen Anteil, bis du ihn einträgst.
- Mieter direkt im Mietvertrag anlegen: Tippst du bei **Mieter** einen Namen ein, den es noch nicht gibt, bietet die Liste „… als neuen Mieter anlegen“ an. Der Mieter entsteht zusammen mit dem Vertrag; wird der Vertrag abgelehnt, bleibt auch kein Mieter zurück. Umgekehrt geht es nach **Mieter anlegen** gleich weiter zum Mietvertrag, und Mieter ohne Vertrag haben in der Liste und auf ihrer Seite einen Link dorthin.
- KI-Assistenten tragen mehr ein: Ausgaben wie eine Handwerkerrechnung, Zählerstände und die Zuordnung offener Bankumsätze als Miete, Kaution oder Ausgabe. Dazu lesen sie die Bankumsätze mit dem Vorschlag von mietkartei, die Zähler eines Objekts und die Dienstleister. So reicht es, dem Assistenten eine Rechnung oder das Foto eines Zählers zu zeigen.
- GiroCode auf Zahlungsschreiben: Nachzahlungen aus der Betriebskostenabrechnung, Zahlungserinnerungen und Mahnungen sowie ein Rest nach der Kautionsabrechnung tragen einen QR-Code für die Überweisung, wenn unter Einstellungen → Profil eine IBAN steht. Die Banking-App des Mieters übernimmt Empfänger, Betrag und Verwendungszweck; der Verwendungszweck nennt Einheit und Mieter, damit der Bankabgleich die Zahlung zuordnet.
- Mieterwechsel im laufenden Vertrag: Tritt ein Mitmieter aus (etwa per Nachtrag) oder ein neuer ein, trägst du in der Übersicht des Mietvertrags unter „Vertragsparteien“ das Datum ein. Der Mieter bleibt mit seinem Austrittsdatum im Vertrag, so bleibt erkennbar, wer an einem früheren Tag Vertragspartei war; Briefe und Abrechnungen gehen an die heutigen Vertragsparteien.
- Den Zugang einer freigegebenen Indexanpassung kannst du nachträglich korrigieren, wenn das Schreiben an einem anderen Tag ankommt als bei der Freigabe angenommen. Bei Wohnraum verschiebt sich die neue Miete dann auf den richtigen Monat (§ 557b Abs. 3 BGB), der Brief und die Sollstellungen werden neu berechnet.
- Hinweis bei ausbleibender Miete: Ist eine Miete zwei Werktage nach ihrer Fälligkeit nicht eingegangen, meldet mietkartei das per E-Mail, Mitteilung oder Webhook als dringenden Hinweis „Miete ausgeblieben“, mit Mieter, Betrag und dem ganzen Rückstand. Ein offener Teil kommt als „Rückstand“ einmal im Monat. Führst du Bankkonten, wartet der Hinweis, bis die Umsätze bis zu diesem Tag importiert sind. Mit Bankabruf holt mietkartei sie vorher selbst. Siehe [Benachrichtigungen einrichten](https://docs.mietkartei.de/anleitungen/benachrichtigungen/#wenn-eine-miete-ausbleibt).
- Bankabruf nur für einzelne Konten: Wer selbst hostet, beschränkt den Bankabruf über Enable Banking mit `BANK_SYNC_EMAILS` auf die Konten, deren Vermieter sich mit einer der genannten E-Mail-Adressen anmeldet. Ohne Angabe bekommen ihn wie bisher alle Konten der Installation. Siehe [Bankabruf](https://docs.mietkartei.de/selbst-hosten/#bankabruf).
- Passwortfelder haben ein Auge: Ein Klick darauf zeigt das Eingegebene im Klartext, ein zweiter verbirgt es wieder. So prüfst du ein langes Passwort vor dem Absenden auf Tippfehler. Beim Absenden ist es wieder verborgen.

### Geändert

- Selbst hosten mit Docker: Die Anleitung erklärt, wie du mietkartei auf einem NAS wie Unraid, Synology oder QNAP einrichtest, ohne dass Daten verloren gehen. Ohne eingebundenen Ordner `/data` beginnt ein neu angelegter Container mit einer leeren Datenbank; das Protokoll des Containers meldet das jetzt beim Start, und die Registrierung einer Docker-Instanz ohne Konten weist darauf hin. Ist der Ordner für mietkartei nicht beschreibbar, nennt die Fehlermeldung jetzt den nötigen `chown`-Befehl statt eines SQLite-Fehlers. Siehe [Selbst hosten](https://docs.mietkartei.de/selbst-hosten/).
- Anlegen öffnet überall einen Dialog über der Liste, wie das Bearbeiten: Der Knopf „+ … anlegen“ oben auf der Seite öffnet ihn, etwa für Dienstleister, Bankverbindungen, Gegenkonten, Regeln, Kostenarten, Umlageschlüssel, Einheiten, Zähler, Abrechnungskreise, Versicherungen, Hausgeldabrechnungen, Ausgaben, Interessenten, API-Schlüssel und Abrechnungsentwürfe. Zahlungen und Korrekturen im Mietkonto, Kautionsbewegungen sowie Eintritt, Personenstand und Kündigung im Mietvertrag buchst du ebenso im Dialog. Die Formulare unter den Tabellen entfallen.
- Versehentlich ignorierte Bankumsätze holst du gleich danach mit **Rückgängig** zurück. Beim erneuten Import zeigt die Vorschau ignorierte Zeilen als ignoriert an und sagt, wo du sie wieder öffnest.
- Klarere Seiten nach einem Durchgang zu Bedienung und Gestaltung:
  - **Bank:** Bei einer Abbuchung steht das Formular **Als Ausgabe buchen** oben, mit **Ignorieren** daneben; die Zuordnung zu einem Mietvertrag liegt eingeklappt darunter. Bei einer Gutschrift bleibt es umgekehrt. Je Umsatz gibt es nur noch einen hervorgehobenen Knopf.
  - **Mietvertrag:** In der Übersicht sind die Formulare für den Eintritt eines Mieters, den Personenstand und die Kündigung eingeklappt und öffnen sich mit **Eintritt eines Mieters eintragen**, **Personenstand ändern** und **Kündigung eintragen**. Im Mietkonto sind **Schreiben erstellen** und **Korrektur buchen** nicht mehr hervorgehoben, nur **Zahlung buchen**.
  - **Betriebskosten:** Über den Abrechnungen stehen die fälligen Abrechnungen mit ihrer Frist und einem Link, der das Formular auf dem Objekt öffnet. Je Objekt bleiben die letzten drei Jahre sichtbar, ältere stehen unter „Ältere Abrechnungen“. Der Zeitraum führt zur Abrechnung, die Spalte „Version“ erscheint erst nach einer Korrektur.
  - **Gelb** markiert eine Frist nur noch innerhalb von zwei Wochen, auch bei der nächsten Frist über den Aufgaben, und bei den ersten Schritten nur den nächsten offenen Schritt.
  - **Auf dem Handy** nennt die Kopfleiste den Bereich, Reiter, die nicht mehr in die Breite passen, laufen am Rand aus, eine Buchung im Mietkonto braucht zwei Zeilen statt fünf, und ein langer Saldo bricht um, statt die Seite zu verbreitern.
  - Beispielwerte in Pflichtfeldern lauten „z. B. 650“, damit sie nicht wie eingetragene Werte wirken. Die Mieterliste wiederholt den Namen der Einheit nicht mehr beim Objekt, und **Mietvertrag anlegen** ist dort ein Knopf.
  - Für Screenreader: Tabellenköpfe der Aktionsspalten und gestapelter Tabellen haben Text, Formulare eine lückenlose Überschriftenfolge, die Diagramme zum Zeigen auf einen Monat sind als Gruppe ausgezeichnet, und das seitlich scrollende Cashflow-Diagramm erreicht man per Tastatur.
- Ein Mieter je Mietvertrag: Hat ein Vertrag mehrere Mieter, nennen Briefe, Abrechnungen und Listen nur noch einen, „Familie Muster“, wenn alle denselben Nachnamen haben, sonst den Hauptmieter. Hauptmieter ist der erste Mieter im Vertragsformular; die Vertragsseite zeigt ihn unter „Vertragsparteien“, die weiteren Mieter bleiben im Vertrag hinterlegt. In bestehenden Verträgen ist es der erste nach dem Nachnamen, bis du die Reihenfolge im Vertrag änderst. Bei der Datenübernahme ist es der erste in der Spalte „Mieter“. Bereits freigegebene Abrechnungen bleiben unverändert.
- Beträge ohne Cent: In Betragsfeldern reicht „600“, auch „600,-“, „600 €“ und „1.200“ werden verstanden. Die Beispielwerte in den Feldern zeigen keine Cent mehr.
- Hinweise lassen sich wegklicken: In der Nebenkostenabrechnung, in der Hausgeldabrechnung und in der Steuerübersicht hat jeder Hinweis ein x. Ein Klick blendet ihn sofort aus, auch nach dem Neuladen und nur für dich. Ändert sich der Hinweis, etwa mit einem anderen Betrag, erscheint er wieder; „wieder anzeigen“ holt ausgeblendete Hinweise zurück. Hinweise, die eine Freigabe blockieren, bleiben stehen. PDF und CSV enthalten weiter alle Hinweise. Die Hinweiskästen haben keinen farbigen Streifen am linken Rand mehr.
- Längere Formulare sind in Abschnitte gegliedert: links steht, worum es geht, rechts stehen die Felder in zwei Spalten, auf dem Handy untereinander. So bei Mietvertrag, Objekt, Einheit, Mieter, Beleg, Versicherung und Hausgeldabrechnung. Indexmiete-Felder erscheinen im Mietvertrag nur noch beim Mietmodell Indexmiete, und „optional“ steht als kleine Marke neben dem Feldnamen.
- Die Felder einer Zeile stehen auf einer Linie, auch wenn ein Feldname zweizeilig ist. Der Miteigentumsanteil heißt jetzt „MEA dieser Wohnung“ und „MEA der ganzen WEG“, wird im Formular erklärt und überall als Bruch mit Prozent angezeigt, etwa „85/1.000 (8,5 %)“. „Personen bei Leerstand“ hat eine neue Erklärung und fehlt bei Eigentumswohnungen, wo es nichts bewirkt.
- Die Adresse eines Mieters kommt aus dem Mietvertrag: Im Mieterformular trägst du keine Straße, Postleitzahl und Ort mehr ein, solange der Mieter in der gemieteten Einheit wohnt. Nur für eine andere Postanschrift setzt du den Haken und gibst sie vollständig an. Die Mieterseite zeigt die Adresse, an die Schreiben gehen.
- Adressen und Etagen werden beim Speichern aufgeräumt: doppelte Leerzeichen, Tabs und Leerzeichen vor Kommas verschwinden, Hausnummern mit Zusatz wie „1e“ bleiben, wie sie sind. Etagen wie „4 og“, „4.OG“, „4. Stock“ oder „viertes OG“ heißen einheitlich „4. OG“, „eg“ und „Erdgeschoss“ heißen „EG“. Der Import erkennt eine Straße auch bei anderer Schreibweise („Karl-Liebknecht-Str.“ und „Karl Liebknecht Straße“).
- Beim Ausfüllen mit der Tab-Taste springt der Fokus von Feld zu Feld und überspringt die Fragezeichen mit den Hinweisen. Die Hinweise erscheinen beim Darüberfahren, beim Antippen und sobald du das Feld mit der Tab-Taste erreichst, und Screenreader lesen sie mit dem Feld vor.
- Die E-Mails zur Registrierung, zu Einladungen, zum Zurücksetzen des Passworts, zur neuen E-Mail-Adresse und zur Übergabe oder zum Ende eines Zugangs kommen im Aussehen von mietkartei: mit Wortmarke, einem Knopf für den Link, im hellen und dunklen Modus und auf dem Handy gut lesbar. Sie laden keine Bilder nach. Mail-Programme, die nur Text anzeigen, bekommen denselben Inhalt als Text.
- Die wöchentliche Fristenübersicht per E-Mail stellst du jetzt unter Einstellungen → Benachrichtigungen ein statt unter Kalender.
- Das Protokoll nennt beim Bearbeiten eines Mietvertrags die Mieter, die hinzugekommen oder ausgeschieden sind.
- Fehlt zu einem Dokument die Datei im Speicher, nennt der Export es in `FEHLENDE-DOKUMENTE.txt` und das Protokoll zählt es, statt es stillschweigend auszulassen.
- Besser auf dem Handy, am Computer bleibt alles wie bisher:
  - Keine Seite lässt sich mehr seitlich verschieben. Das betraf die Seite eines Interessenten mit Selbstauskunft und die Steuerübersicht.
  - Listen zeigen lange Spaltennamen und Werte vollständig: „Eigenkapitalrendite“ und ihr Wert stoßen nicht mehr aneinander, eine IBAN oder eine Nachzahlung mit Datum bricht um, statt abgeschnitten zu werden. Zeilen, in denen nur ein Strich stünde, entfallen.
  - Links in Listen, kleine Knöpfe, das Fragezeichen hinter einem Feld und aufklappbare Zeilen sind mit dem Daumen leichter zu treffen.
  - Ein Diagramm, das nach rechts weitergeht, läuft am Rand aus, so wie die Reiter.
  - **Mietkonto:** Der Pfeil zum Mietkonto steht oben rechts in der Karte statt in einer eigenen Zeile. **Dokumente:** Die Filter stehen zu zweit nebeneinander. **Übergabeprotokoll:** Zwischen zwei Räumen und zwei Schlüsseln steht eine Linie. Im Mietkonto eines Vertrags beginnt der Betrag unter dem Datum, sodass auch ein langer Saldo daneben passt.
  - Seitentitel sind eine Stufe kleiner, lange Begriffe in Übersichten werden getrennt, statt den Wert daneben zusammenzudrücken.

### Behoben

- Selbst gehostet, Konto gelöscht und neu angelegt: Wer sein Konto löscht und sich danach auf derselben Installation neu registriert, behält das neue Konto. Bisher hielt die stündliche Aufräumarbeit es für ein aus einem Backup zurückgekehrtes Konto und löschte es mit allen Daten wieder.
- Beträge wie DATEV ohne JavaScript: Die Einstellung „Wie DATEV“ gilt jetzt auch, wenn der Browser kein JavaScript ausführt. Bisher las mietkartei „60000“ dann als 60.000,00 € statt 600,00 €.
- Fällt eine der stündlichen Aufgaben aus, etwa der Bankabruf, laufen die übrigen trotzdem, zum Beispiel Benachrichtigungen und das Löschen abgelaufener Daten. Der Fehler steht im Protokoll des Servers. Antwortet die Bank, Stripe oder der Mailversand nicht, wartet mietkartei nur noch eine begrenzte Zeit.
- Bedienung mit Tastatur und Screenreader: Die Reiter eines Bereichs stehen im Titel der Seite, etwa „Mietkonto – Wohnung 1. OG“. Einstellungen, Abmelden und die Navigation auf dem Handy sind auch ohne JavaScript erreichbar.
- Neuvermietung: Zwei gleichzeitige Klicks legen für eine Einheit keine zweite laufende Neuvermietung mehr an, und eine Selbstauskunft lässt sich über ihren Link nur einmal absenden. Das Datum der Selbstauskunft folgt dem deutschen Kalendertag, auch kurz nach Mitternacht.
- Einheit und Mieter: In der Laufzeit eines beendeten Mietvertrags fehlte das Leerzeichen vor „bis“.
- **Benachrichtigung testen** lässt sich höchstens zehnmal je Minute auslösen.
- REST-API: Eine Kennung mit einem Prozentzeichen wird mit „nicht gefunden“ beantwortet statt mit einem Serverfehler.
- Formulare unter einer Liste leeren sich nach dem Speichern: Wer eine Versicherung, eine Kostenart, einen Abrechnungskreis, eine Hausgeldabrechnung, einen Zähler oder einen Zählerstand anlegt, sieht danach ein leeres Formular für den nächsten Eintrag. Bisher blieben die Angaben des gerade gespeicherten Eintrags stehen.
- Passwort-Manager speichern beim Anlegen eines Kontos das richtige Passwort zur richtigen Adresse. Die Seiten zum Anlegen über den Link aus der E-Mail und zum Zurücksetzen nennen jetzt die E-Mail-Adresse des Kontos, und der Einrichtungscode ist kein zweites Passwortfeld mehr. Bisher konnte ein Passwort-Manager das Passwort ohne Adresse oder den Einrichtungscode als Passwort ablegen und beim Anmelden das falsche einsetzen.
- Ein Mietvertrag, der schon vor mietkartei lief, zeigt keine jahrealten Fristen mehr als überfällig, etwa „Kaution: 1. Rate fällig, überfällig seit 3.900 Tagen“. Fristen zählen wie das Mietkonto erst ab „Mietkonto führen ab“; was davor fällig war, gilt als erledigt. Das gilt auch für Aufgaben, Benachrichtigungen, den Kalender und die Fristen-E-Mail.
- Umlageschlüssel nach Personen: Ein Mietvertrag, der einen Stellplatz mit der Wohnung vermietet, zählt seine Personentage nur noch einmal. Bisher zählten sie für jede Einheit des Vertrags, sodass dieser Mieter zu viel und die anderen zu wenig trugen und der Rechenweg doppelt stand. Ein leerer Stellplatz zählt keine Personen mehr bei Leerstand. Bereits freigegebene Abrechnungen bleiben unverändert; eine Korrektur rechnet sie neu.
- Umlageschlüssel nach Einheiten und nach Wohnfläche: Stellplätze zählen nur noch in einem Abrechnungskreis, in dem nur Stellplätze liegen. Bisher zählte jeder Stellplatz als volle Einheit, ein Mietvertrag über Wohnung und Stellplatz bekam zwei Anteile, und die Kosten eines leeren Stellplatzes blieben beim Vermieter. Eine eingetragene Garagenfläche zählt auch bei der CO₂-Kostenaufteilung nicht mehr zur Wohnfläche. Bereits freigegebene Abrechnungen bleiben unverändert; eine Korrektur rechnet sie neu.
- Auswertung → Prognose: Solange es keine freigegebene Nebenkostenabrechnung gibt, führt der Link „Betriebskosten“ unter der Nachzahlungs-Schätzung zur Liste der Abrechnungen. Bisher landete er auf einer Seite, die es nicht gibt.

## [0.1.0] - 2026-10-29

Erste öffentliche Version. Sie enthält:

### Neu

- Betriebskostenabrechnung nach Betriebskostenverordnung mit tagesgenauer Umlage, Umlageschlüssel je Kostenart, CO₂-Kostenaufteilung und Abrechnung je Mieter als PDF mit Rechenweg.
- Mietkonto mit Soll und Haben je Mietvertrag, Rückständen und Kaution mit laufendem Bestand.
- Kautionsabrechnung nach dem Auszug: Zinsen, Einbehalte mit Grund und die Verrechnung mit einem Mietrückstand werden gebucht, die Auszahlung errechnet und das Schreiben an den Mieter erstellt.
- Übergabeprotokoll für Einzug und Auszug mit Räumen und ihrem Zustand, Schlüsseln und Zählerständen als PDF zum Unterschreiben; beim Auszug steht der Zustand vom Einzug daneben, die Zählerstände kommen auch zu den Zählern.
- Bankimport per camt.053 oder CSV mit Zuordnungsvorschlägen und -regeln.
- Objekte, Einheiten, Mieter und Mietverträge mit Index- und Staffelmiete.
- Mieterhöhung auf die ortsübliche Vergleichsmiete nach § 558 BGB: Sperrfrist und Kappungsgrenze werden geprüft, das Erhöhungsverlangen mit Begründung aus Mietspiegel, Mietdatenbank, Gutachten oder Vergleichswohnungen entsteht als Schreiben, die Fristen für Zustimmung und Klage stehen bei den Fristen; die Zustimmung, auch eine teilweise, wird mit dem Datum eingetragen.
- Mieterübersicht mit „Steht an“: Rückstände samt letzter Mahnung, Kündigungen und anstehende Einzüge oben; die Liste zeigt je Mieter Warmmiete, Mietkonto, Mietbeginn und Hinweise.
- Kleine Straßenkarte bei jedem Objekt aus Daten von OpenStreetMap, verortet über die Adresse, und eine interaktive Karte mit allen Objekten zum Verschieben und Zoomen: Objekte mit Leerstand oder Rückstand sind farbig hervorgehoben, ein Klick zeigt Einheiten, Rückstand und die Kaltmiete neben dem Zensus-Durchschnitt der Gemeinde; unter Einstellungen → Darstellung abschaltbar.
- Helle oder dunkle Farben zur Wahl unter Einstellungen → Darstellung; ohne Wahl folgt mietkartei der Einstellung des Geräts.
- Zähler und Abrechnungskreise, Dokumente, Aufgaben und Fristen.
- Startseite Aufgaben mit allem, was zu tun ist: eigene Aufgaben und Erinnerungen an Rückstände, nicht zugeordnete Bankumsätze, länger nicht geladene Kontoauszüge und Leerstand; darüber die nächsten Fristen, alle Fristen auf einer eigenen Seite.
- Reparaturen: Aufgaben der Art „Reparatur“ nennen die Ausgaben, mit denen sie bezahlt wurden, ob von Hand erfasst oder aus der Bank zugeordnet; die Liste zeigt die Kosten je Reparatur.
- Dienstleister unter Bestand: Handwerker, Hausmeisterdienst, Schornsteinfeger und andere Betriebe mit Leistung und Kontakt. Aufgaben, Ausgaben und Bankzuordnungen können den Dienstleister nennen, ohne Angabe gilt er als unbekannt; eine Ausgabe, die zu einer Aufgabe gehört, übernimmt deren Dienstleister. Die Auswertung der Ausgaben zeigt die Summe je Dienstleister, die Liste der Dienstleister ihre Aufgaben und Ausgaben.
- Fristen per E-Mail: Jeden Montag eine Übersicht der überfälligen und in den nächsten zwei Wochen fälligen Fristen und Aufgaben mit Links, einzuschalten je Zugang unter Einstellungen → Kalender; ohne Anstehendes kommt keine E-Mail.
- Alle Tabellen lassen sich mit einem Klick auf die Spaltenüberschrift sortieren: Text von A bis Z, Beträge und Daten vom größten und neuesten an, Hinweise und Status vom dringendsten an; ein zweiter Klick dreht die Reihenfolge um, ein dritter stellt die gewohnte wieder her.
- Auswertung mit Überblick, Mieteinnahmen, Ausgaben, Objektvergleich, Rendite und Cashflow nach Zins und Tilgung, Nebenkosten-Vergleich mit dem Betriebskostenspiegel des Mieterbunds sowie Prognose der nächsten zwölf Monate mit möglichen Mieterhöhungen und erwarteten Nachzahlungen.
- Zugänge für Mitverwalter und mit Lesezugriff.
- Datenübernahme per CSV, vollständiger Export und Änderungsprotokoll.
- Umzug zwischen Instanzen: Einen Export samt Dokumenten in ein leeres Konto einspielen, etwa von app.mietkartei.de auf den eigenen Server.
- MCP-Server und REST-API für KI-Assistenten wie Claude und ChatGPT. Assistenten lesen dort auch den aktuellen Wortlaut der Paragraphen, die mietkartei anwendet, und zu jeder Frist ihre Rechtsgrundlage.
- Betrieb gehostet unter app.mietkartei.de oder selbst als Docker-Container.
- Selbst betreiben im eigenen Cloudflare-Konto ohne eigene Domain: eingerichtet über „Deploy to Cloudflare“, die erste Registrierung mit einem selbst gewählten Einrichtungscode, Updates per Klick in GitHub.

[Unveröffentlicht]: https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.26.3...HEAD
[0.26.3]: https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.26.2...v0.26.3
[0.26.2]: https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.26.1...v0.26.2
[0.26.1]: https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.26.0...v0.26.1
[0.26.0]: https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.25.0...v0.26.0
[0.25.0]: https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.24.0...v0.25.0
[0.24.0]: https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.23.0...v0.24.0
[0.23.0]: https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.22.0...v0.23.0
[0.22.0]: https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.21.0...v0.22.0
[0.21.0]: https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.20.0...v0.21.0
[0.20.0]: https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.19.0...v0.20.0
[0.19.0]: https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.18.0...v0.19.0
[0.18.0]: https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.17.0...v0.18.0
[0.17.0]: https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.16.0...v0.17.0
[0.16.0]: https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.15.0...v0.16.0
[0.15.0]: https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.14.0...v0.15.0
[0.14.0]: https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.13.1...v0.14.0
[0.13.1]: https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.13.0...v0.13.1
[0.13.0]: https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.12.0...v0.13.0
[0.12.0]: https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.11.0...v0.12.0
[0.11.0]: https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.10.0...v0.11.0
[0.10.0]: https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.9.0...v0.10.0
[0.9.0]: https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.8.1...v0.9.0
[0.8.1]: https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.8.0...v0.8.1
[0.8.0]: https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.6.5...v0.7.0
[0.6.5]: https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.6.4...v0.6.5
[0.6.4]: https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.6.3...v0.6.4
[0.6.3]: https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.6.2...v0.6.3
[0.6.2]: https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.6.1...v0.6.2
[0.6.1]: https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.4.1...v0.5.0
[0.4.1]: https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/OliverHennhoefer/mietkartei.de/releases/tag/v0.1.0
