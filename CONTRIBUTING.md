# Zu mietkartei.de beitragen

Du kannst mit Code, Fehlerberichten, Vorschlägen, Dokumentation, Gestaltung und Verbesserungen der Barrierefreiheit mithelfen. Kleine, nachvollziehbare Beiträge erleichtern die gemeinsame Weiterentwicklung.

## Bevor du beginnst

- Lies den [Verhaltenskodex](CODE_OF_CONDUCT.md).
- Suche in den [vorhandenen Issues](https://github.com/OliverHennhoefer/mietkartei.de/issues), ob dein Anliegen bereits beschrieben wurde. Ergänze bestehende Meldungen mit neuen Informationen.
- Besprich größere Änderungen zunächst in einem Issue. Beschreibe das Problem, das gewünschte Ergebnis und den vorgesehenen Umfang.
- Melde Sicherheitslücken über den [vertraulichen Meldeweg](SECURITY.md).

Issues, Diskussionen und Dokumentation schreiben wir auf Deutsch. Alles rund um den Code ist englisch: Bezeichner, Kommentare, Commit-Nachrichten, Pull Requests und Reviews. Details stehen unter [Sprachen und Fachbegriffe](#sprachen-und-fachbegriffe).

## Das passende Issue erstellen

Nutze die [Issue-Auswahl](https://github.com/OliverHennhoefer/mietkartei.de/issues/new/choose):

- **Fehler melden:** Beschreibe das beobachtete Verhalten, das erwartete Ergebnis und die Schritte zum Nachstellen.
- **Funktion vorschlagen:** Erkläre das zugrunde liegende Problem und wer von der Änderung profitieren würde.
- **Dokumentation verbessern:** Verlinke die betroffene Stelle und beschreibe, was fehlt oder unklar ist.
- **Frage stellen:** Gib den nötigen Kontext und deine bisherigen Versuche an.

Verwende für Beispiele fiktive Daten. Entferne personenbezogene Angaben und Zugangsdaten aus Bildschirmfotos, Protokollen und Anhängen.

## Einen Pull Request vorbereiten

1. Erstelle einen Fork und lade ihn lokal herunter.
2. Lege einen eigenen Zweig für deine Änderung an.
3. Beschränke den Beitrag auf ein zusammenhängendes Anliegen.
4. Prüfe deine Änderung und dokumentiere das Ergebnis.
5. Erstelle einen Pull Request gegen `main` und fülle die Vorlage aus. Für laufende Arbeit kannst du einen Entwurf öffnen.

Verweise auf das zugehörige Issue, falls eines vorhanden ist. Erläutere das Problem und das Verhalten nach der Änderung, damit andere den Beitrag ohne zusätzliche Vorgeschichte beurteilen können.

## Änderungen prüfen

Für Änderungen an der Anwendung in `app/` führe dort die folgenden Befehle aus. Einrichtung, lokale Entwicklung und die End-to-End-Tests für beide Laufzeiten beschreibt [app/README.md](app/README.md). Einen Überblick über Aufbau und Entscheidungen gibt die [Architekturübersicht](.github/ARCHITECTURE.md) (englisch).

```sh
npm run lint
npm run check
npm run test:unit -- --run
npm run test:e2e
```

Der GitHub-Actions-Ablauf **App** führt diese Prüfungen für jeden Pull Request aus, der die Anwendung betrifft, testet sie auf Node.js und in der Cloudflare-Laufzeit und baut das Docker-Image. Codecov meldet dabei, wie viel der neuen und geänderten Zeilen die Unit-Tests abdecken; unter 90 % schlägt diese Prüfung fehl. Änderst du das Datenbankschema, erzeuge mit `npm run db:generate` eine Migration und committe sie mit. Migrationen müssen vorhandene Daten erhalten; wie das geht, steht in der [Migrationsanleitung](.github/MIGRATIONS.md).

Für Änderungen an der öffentlichen Startseite führe `python3 scripts/build_homepage.py` aus und prüfe die Vorschau gemäß der [Startseitenanleitung](.github/HOMEPAGE.md).

Für Änderungen an der Dokumentationsseite richte die Umgebung gemäß der [Dokumentationsanleitung](.github/DOCUMENTATION.md) ein und führe im Stammverzeichnis die folgenden Befehle aus:

```sh
python scripts/prepare_docs_assets.py
zensical build --clean --strict
```

Ob die Adressen der App und der Dokumentation in den Texten noch auf eine Seite führen, jede Seite der Dokumentation in beiden `llms.txt` steht und kein Hinweiskasten leer bleibt, prüft `python3 scripts/check_references.py`. Das Skript braucht nur Python 3.11 und git.

Der GitHub-Actions-Ablauf **Websites** meldet für jeden Pull Request die Pflichtprüfung **Check websites**, führt dabei `scripts/check_references.py` aus und baut bei relevanten Änderungen die Dokumentation beziehungsweise die Startseite. Änderungen an den gemeinsamen Markenressourcen betreffen beide Seiten.

Für **App checks** müssen bei jedem Pull Request der Modellbeweis und der Abgleich der [Finanzregeln](verification/README.md) mit der App bestehen. Die Anleitung beschreibt, wie du beide Prüfungen getrennt ausführst. Die üblichen App-Tests brauchen kein Z3. Lint, Typprüfung, Unit-Tests, die End-to-End-Läufe und das Docker-Image dürfen entfallen, wenn der Pull Request nichts an der App ändert. Pull Requests veröffentlichen keine Dateien. Die Demo folgt nach erfolgreichen Prüfungen jedem Push auf `main`. Die gehostete App erhält das neueste stabile GitHub-Release. Details stehen in der [Deployment-Anleitung](.github/DEPLOYMENT.md).

Prüfe außerdem passend zu deinem Beitrag:

- Bei Dokumentation: Verständlichkeit, Schreibweise, Verweise und Darstellung.
- Bei GitHub-Formularen: gültige YAML-Syntax, eindeutige Feldkennungen, Pflichtfelder und Verweise auf vorhandene Bezeichnungen.
- Bei Grafiken: Darstellung, Lesbarkeit, Skalierung und Transparenz.
- Bei Automatisierungen: Auslöser, Berechtigungen und das Verhalten bei wiederholter Ausführung.

Erkläre im Pull Request, welche Prüfung du durchgeführt hast und welche Einschränkungen bestehen.

## Begutachtung

Die Projektverantwortlichen prüfen Beiträge auf Nutzen, Verständlichkeit und Auswirkungen. Rückfragen und Änderungswünsche helfen dabei, den Beitrag gemeinsam fertigzustellen. Wenn du eine größere Überarbeitung vornimmst, aktualisiere auch die Beschreibung des Pull Requests.

## Sprachen und Fachbegriffe

Die Anwendung richtet sich an Vermieter in Deutschland, deshalb sind Oberfläche, Webseiten und Dokumentation deutsch. Code und alles, was zur Entwicklung gehört, ist englisch.

Viele Begriffe des Mietrechts haben keine genaue englische Entsprechung. Verwende im Code deshalb die Bezeichnungen aus dieser Tabelle und ergänze sie, wenn ein neuer Fachbegriff hinzukommt:

| Deutscher Begriff                    | Im Code                   | Bedeutung                                                                                                                                                                                                                     |
| ------------------------------------ | ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Vermieter                            | `landlord`                | Person, die vermietet und die Anwendung nutzt                                                                                                                                                                                 |
| Mieter                               | `tenant`                  | Vertragspartei eines Mietvertrags                                                                                                                                                                                             |
| Objekt                               | `property`                | Gebäude oder Grundstück mit einer oder mehreren Einheiten                                                                                                                                                                     |
| Bundesland                           | `state`                   | Land des Objekts; seine Feiertage zählen bei Fälligkeiten und Fristen nicht als Werktage                                                                                                                                      |
| Einheit                              | `unit`                    | Wohnung, Gewerbeeinheit oder Stellplatz innerhalb eines Objekts                                                                                                                                                               |
| WG-Zimmer                            | `unitRoom`                | Einzeln vermietbares Zimmer einer Wohnung mit eigener Privatfläche und Vermietbarkeitszeitraum                                                                                                                                |
| WG-Verteilung                        | `roomPlan`                | Stichtagsbezogene Regel einer Wohnung zur Verteilung von Gemeinschaftsfläche und Wohnungskosten auf ihre Zimmer                                                                                                               |
| WG-Vereinbarung                      | `roomAgreement`           | Abweichende Abrechnungs- oder Anteilsvereinbarung für einen einzelnen Zimmervertrag und eine Kostenart                                                                                                                        |
| WG-Nachweis                          | `roomEvidence`            | Vermieterseitige Dokumentation und Aufteilung von Heiz-, Warmwasser- oder Verbrauchskosten auf WG-Zimmer und Leerstand im Abrechnungsentwurf                                                                                  |
| Mietvertrag                          | `lease`                   | Vertrag über eine Einheit oder ein einzelnes WG-Zimmer                                                                                                                                                                        |
| Neuvermietung                        | `letting`                 | Suche nach einem neuen Mieter für eine Einheit, mit Konditionen; endet mit Zusage oder ohne                                                                                                                                   |
| Mietinteressent                      | `applicant`               | Bewerber in einer Neuvermietung; wird bei der Zusage zum Mieter, sonst drei Monate nach der Absage gelöscht                                                                                                                   |
| Mieterselbstauskunft                 | `selfDisclosure`          | Angaben eines Mietinteressenten zu Haushalt, Einkommen und Insolvenz; per geheimem Link (`disclosureToken`) oder PDF                                                                                                          |
| Mieterportal                         | `tenantPortal`            | Seite für die Mieter eines Mietvertrags hinter einem geheimen Link: zugestellte Abrechnungen, freigegebene Dokumente (`sharedWithTenant`), Meldungen von Zählerständen (`tenantMeterReport`) und Schäden (`reportedByTenant`) |
| Anliegen zur Abrechnung              | `statementInquiry`        | Rückfrage (`question`), Belegeinsicht (`inspection`) oder Einwendung (`objection`) zu einer zugestellten Abrechnung oder einer ihrer Positionen, einschließlich der Antwort im Mieterportal                                      |
| Belegfreigabe                        | `statementReceiptShare`   | Berechtigung, eine bestimmte Belegdatei in einer Fassung der Abrechnung eines Mietvertrags einzusehen                                                                                                                         |
| Nachweis                             | `proof`                   | Vorgelegter Beleg eines Mietinteressenten (Ausweis, Bonität, Einkommen, WBS); gespeichert wird nur das Datum                                                                                                                  |
| Mietbelastung                        | `rentBurden`              | Warmmiete im Verhältnis zum Nettoeinkommen des Haushalts                                                                                                                                                                      |
| Kaltmiete                            | `baseRent`                | Miete ohne Betriebskosten                                                                                                                                                                                                     |
| Stellplatzanteil                     | `parkingRent`             | Teil der Kaltmiete, der auf eine mitvermietete Garage oder einen Stellplatz entfällt; zählt nicht für den Mietspiegelvergleich                                                                                                |
| Ortsübliche Vergleichsmiete          | `comparativeRent`         | Miete je m² für vergleichbare Wohnungen nach § 558 BGB, begründet etwa mit dem Mietspiegel (`comparisonSource`); eine Mieterhöhung darauf ist eine Mietänderung mit `reason` `comparative`                                    |
| Kappungsgrenze                       | `cappingPercent`          | Höchstens 20 % oder, wo das Land es bestimmt, 15 % mehr Kaltmiete in drei Jahren (§ 558 Abs. 3 BGB)                                                                                                                           |
| Betriebskosten                       | `operatingCosts`          | Umlagefähige laufende Kosten nach § 556 BGB und Betriebskostenverordnung                                                                                                                                                      |
| Betriebskostenvorauszahlung          | `operatingCostPrepayment` | Monatliche Vorauszahlung auf die Betriebskosten                                                                                                                                                                               |
| Betriebskostenabrechnung             | `operatingCostStatement`  | Jährliche Abrechnung der Betriebskosten gegenüber den Vorauszahlungen, oft Nebenkostenabrechnung genannt                                                                                                                      |
| Eigener Heizvertrag                  | `tenant_contract`         | Heizkostenmodell eines Mietvertrags, dessen Mieter Gas oder Wärme direkt beim Versorger kauft (Etagenheizung); ohne Heizkostenvorauszahlung                                                                                   |
| Umlageschlüssel                      | `allocationKey`           | Verteilung von Kosten, etwa nach Fläche, Personen oder Verbrauch                                                                                                                                                              |
| Haushaltsnahe Dienstleistung         | `household_service`       | Art einer Steuerermäßigung (`taxRelief`) nach § 35a Abs. 2 EStG, etwa Reinigung, Gartenpflege, Hauswart                                                                                                                       |
| Handwerkerleistung                   | `craftsman`               | Art einer Steuerermäßigung (`taxRelief`) nach § 35a Abs. 3 EStG, etwa Wartung oder Schornsteinfeger                                                                                                                           |
| Arbeitskosten                        | `laborCost`               | Arbeits-, Fahrt- und Maschinenkosten einer Rechnung mit Umsatzsteuer, ohne Material; Grundlage der Bescheinigung nach § 35a EStG                                                                                              |
| Eigentumswohnung (in einer WEG)      | `condominium`             | Art eines Objekts (`kind`) neben `building`; die Kosten kommen aus der Hausgeldabrechnung des Verwalters                                                                                                                      |
| Wohnungseigentümergemeinschaft (WEG) | `association`             | Gemeinschaft der Eigentümer einer Anlage; Vorsilbe der Felder, die aus ihrer Abrechnung stammen, etwa `associationTotal`                                                                                                      |
| WEG-Verwalter                        | `associationManager`      | Verwalter der WEG, der die Hausgeldabrechnung schickt; nicht zu verwechseln mit `manager`, dem Mitverwalter                                                                                                                   |
| Miteigentumsanteil (MEA)             | `ownershipShare`          | Anteil der Wohnung am gemeinschaftlichen Eigentum laut Teilungserklärung, mit `ownershipShareTotal` für die ganze WEG                                                                                                         |
| Miteigentümer eines Objekts          | `coOwner`                 | Profil einer Person, der das Objekt ganz oder anteilig gehört. Die Rolle `owner` für den Kontozugang bleibt davon unabhängig.                                                                                                 |
| Vermieter (Absender)                 | `senderProfile`           | Wiederverwendbare Absenderadresse (Name und Anschrift) für Briefe, Abrechnungen, Bescheinigungen und Berichte; ein Profil ist Standard, einzelne Objekte können ein anderes wählen.                                            |
| Eigentumsanteil am Objekt            | `propertyShare`           | Anteil eines Miteigentümers ab einem Kalenderjahr, in Hundertstel Prozent (`basisPoints`). Alle Anteile einer Verteilung ergeben 10.000.                                                                                      |
| Hausgeld                             | `association_fee`         | Monatliche Vorauszahlung des Eigentümers an die WEG; Kategorie einer Ausgabe (`expense`)                                                                                                                                      |
| Hausgeldabrechnung                   | `associationStatement`    | Jahresabrechnung des Verwalters mit dem Anteil der Wohnung: umlagefähige und nicht umlagefähige Kosten, Zuführung zur Erhaltungsrücklage (`reserveContribution`) und Hausgeld laut Wirtschaftsplan (`feesDue`)                |
| Erträge der WEG                      | `associationIncome`       | Anteil der Wohnung an den Erträgen, die den Abrechnungssaldo mindern und noch nicht in den Kosten verrechnet sind.                                                                                                            |
| Entnahme aus der Erhaltungsrücklage  | `reserveWithdrawal`       | Anteil der Wohnung an dem, was der Verwalter im Jahr aus der Rücklage für Erhaltung ausgibt; steuerlich in diesem Jahr abziehbar, anders als die Zuführung                                                                    |
| Sonderumlage                         | `special_levy`            | Einmalige Zahlung an die WEG; Kategorie einer Ausgabe, `special_levy_reserve`, wenn sie in die Rücklage geht                                                                                                                  |
| Steuerübersicht                      | `taxOverview`             | Einnahmen und Werbungskosten eines Objekts in einem Kalenderjahr nach den Zeilen der Anlage V; wird berechnet, nicht gespeichert                                                                                              |
| Eigennutzung                         | `taxSelfUse`              | Zeitraum, in dem der Vermieter selbst eine Einheit nutzt, mit erstem und letztem Tag                                                                                                                                            |
| Vermietungsanteil                    | `rentalShare`             | Prozentsatz der Kosten für die Vermietung, je Objekt und Jahr oder abweichend je Ausgabe (`taxRentalShare`)                                                                                                                    |
| Verteilter Erhaltungsaufwand         | `maintenancePlan`         | Jahresbeträge nach § 82b EStDV aus der Zahlung, dem Vermietungsanteil, der Dauer (`maintenanceYears`) und einem möglichen vorzeitigen Ende (`maintenanceEndYear`)                                                               |
| Absetzung für Abnutzung (AfA)        | `depreciation`            | Abschreibung des Gebäudes aus Anschaffungskosten (`acquisitionCost`), Gebäudeanteil (`buildingShare`) und AfA-Satz (`depreciationRate`)                                                                                       |
| Darlehensrate                        | `loan_payment`            | Kategorie einer Ausgabe mit Zins und Tilgung in einem; die Zinsen des Jahres (`loanInterest`) kommen aus der Zinsbescheinigung                                                                                                |
| Ratenvereinbarung                    | `instalmentAgreement`     | Vereinbarte Fälligkeiten (`terms`) für den offenen Teil einer Monatsmiete. Sie verändern keine Buchung.                                                                                                                       |
| Zahlungserinnerung, Mahnung          | `paymentReminder`         | Schreiben an den Mieter über fällige, nicht bezahlte Beträge, mit einer Stufe (`level`): 1 Zahlungserinnerung, 2 Mahnung, 3 letzte Mahnung                                                                                    |
| GiroCode, Verwendungszweck           | `giroCode`, `purpose`     | QR-Code einer SEPA-Überweisung nach EPC069-12 auf Zahlungsschreiben; der Verwendungszweck nennt, was gezahlt wird, die Einheit und die Mieter                                                                                 |
| Basiszinssatz                        | `baseRate`                | Zinssatz nach § 247 BGB, den die Bundesbank jedes Halbjahr bekanntgibt; gespeichert in Basispunkten                                                                                                                           |
| Verzugszinsen                        | `defaultInterest`         | Zinsen auf überfällige Beträge, fünf Prozentpunkte über dem Basiszinssatz (§ 288 Abs. 1 BGB)                                                                                                                                  |
| Mietsicherheit (Kaution)             | `securityDeposit`         | Sicherheitsleistung des Mieters                                                                                                                                                                                               |
| Kautionsabrechnung                   | `depositSettlement`       | Abrechnung der Kaution nach dem Auszug: Zinsen, Einbehalte mit Grund, Verrechnung mit einem Mietrückstand und Auszahlung, als Schreiben                                                                                       |
| Übergabeprotokoll                    | `handoverProtocol`        | Zustand der Räume, übergebene Schlüssel und Zählerstände beim Einzug (`move_in`) oder Auszug (`move_out`)                                                                                                                     |
| Zählerstand                          | `meterReading`            | Ablesewert eines Zählers zu einem Stichtag                                                                                                                                                                                    |
| Eichfrist                            | `calibrationDeadline`     | Ende der Eichfrist eines Zählers laut Nachweis (`calibrationDueDate`) oder als Vorschlag aus dem bestätigten Beginn der Regelfrist (`calibrationYear`)                                                                        |
| CO₂-Kostenaufteilung                 | `co2CostSplit`            | Aufteilung der CO₂-Kosten des Heizens zwischen Vermieter und Mieter nach dem CO2KostAufG                                                                                                                                      |
| Frist                                | `deadline`                | Termin, der sich aus den Daten ergibt, etwa die Abrechnungsfrist oder das Vertragsende; wird berechnet, nicht gespeichert                                                                                                     |
| Rechtsgrundlage                      | `legalBasis`              | Paragraphen, aus denen eine berechnete Regel folgt, etwa eine Frist; ihr Wortlaut kommt von gesetze-im-internet.de                                                                                                            |
| Aufgabe                              | `task`                    | Was sich der Vermieter selbst vornimmt, optional mit Fälligkeit und Bezug zu Objekt oder Mietvertrag                                                                                                                          |
| Gerät oder Anlage                    | `equipment`               | Gerät eines Objekts oder einer Einheit mit Wartungsvertrag und Prüfaufgaben, je Aufgabe mit Auftrag und Prüfprotokoll                                                                                                          |
| Wiederkehrende Aufgabe               | `task` mit `repeatMonths` | Aufgabe, die alle so viele Monate wiederkommt, etwa Wartung (`maintenance`), Prüfung (`inspection`) oder Versicherung (`insurance`)                                                                                           |
| Versicherung                         | `insurancePolicy`         | Versicherung eines Objekts; verlängert sich jedes Jahr zur Hauptfälligkeit (`renewalDate`), wenn sie nicht mit der Kündigungsfrist (`noticeMonths`) gekündigt wird                                                            |
| Fristenkalender                      | `calendarFeed`            | Geheimer Link je Zugang, über den eine Kalender-App Fristen und fällige Aufgaben abonniert (iCalendar)                                                                                                                        |
| Fristenübersicht                     | `deadlineMail`            | Wöchentliche E-Mail je Zugang mit den überfälligen und bald fälligen Fristen und Aufgaben                                                                                                                                     |
| Hinweis                              | `notification`            | Nachricht, die die App von selbst schickt, wenn eine Frist oder Aufgabe ansteht (`lead`), kurz bevorsteht (`soon`) oder überfällig ist (`overdue`)                                                                            |
| Benachrichtigungskanal               | `notificationChannel`     | Wohin die Hinweise eines Zugangs gehen: E-Mail, Mitteilung (push) oder Webhook                                                                                                                                                |
| Reparatur                            | `repair`                  | Aufgabe der Art Reparatur; nennt die Ausgaben, mit denen sie bezahlt wurde (`expense.taskId`)                                                                                                                                 |
| Dienstleister                        | `serviceProvider`         | Betrieb oder Person, die der Vermieter beauftragt, mit Leistung (`service`); Aufgaben und Ausgaben nennen ihn optional, ohne Angabe „unbekannt“                                                                               |
| Ausgabe                              | `expense`                 | Geld, das der Vermieter für ein Objekt, eine Einheit oder den ganzen Bestand ausgibt, von Hand erfasst oder aus einem Bankumsatz zugeordnet                                                                                   |
| Beleg                                | `costItem`                | Rechnung oder Bescheid über Kosten eines Objekts für einen Zeitraum, die die Betriebskostenabrechnung verteilt                                                                                                                |
| Zahlung eines Belegs                 | `costItemPayment`         | Ausgabe, die einen Beleg ganz oder als Abschlag bezahlt (`expense.costItemId`); zählt in der Anlage V im Jahr der Zahlung, der Beleg in der Abrechnung seines Zeitraums                                                       |
| Gegenkonto                           | `contraAccount`           | Konto aus dem Kontenplan des Vermieters (etwa 4401 Grundsteuer), auf das ein Bankumsatz gebucht wird; die Art (`kind`) sagt, ob Zahlung, Kaution, Ausgabe oder sonstige Buchung                                               |
| Sonstige Buchung                     | `otherBooking`            | Bankumsatz, der weder Miete noch Ausgabe ist: Kapitalertrag (`capital_income`), Privatentnahme oder -einlage (`private`), sonstige Einnahme (`other_income`)                                                                  |
| Kontonummer in der Buchhaltung       | `ledgerNumber`            | Nummer einer Bankverbindung im Kontenplan des Vermieters, etwa 1200; Konto der Buchungen im DATEV-Export                                                                                                                      |
| DATEV-Buchungsstapel                 | `datevExport`             | Datei im Format EXTF, mit der der Steuerberater die zugeordneten Umsätze in DATEV einliest; braucht Beraternummer (`datevAdvisorNumber`) und Mandantennummer (`datevClientNumber`)                                            |
| Gemeinde                             | `municipality`            | Politische Gemeinde eines Objekts mit Amtlichem Gemeindeschlüssel (`key`); wird aus Postleitzahl und Ort ermittelt, nicht gespeichert                                                                                         |
| Hebesatz der Grundsteuer B           | `propertyTaxRate`         | Satz in Prozent, den die Gemeinde auf den Messbetrag der Grundsteuer für bebaute Grundstücke anwendet                                                                                                                         |
| Mietniveau                           | `rentLevel`               | Durchschnittliche Kaltmiete je m² der vermieteten Wohnungen eines Objekts, neben dem Durchschnitt der Gemeinde aus dem Zensus 2022                                                                                            |
| Auswertung                           | `analysis`                | Kennzahlen zu Einnahmen, Ausgaben und Leerstand über einen Zeitraum; wird berechnet, nicht gespeichert                                                                                                                        |
| Mitverwalter                         | `manager`                 | Person, die der Vermieter in sein Konto einlädt. Sie bearbeitet alles außer Zugängen, Bankverbindungen, Eigentumsanteilen und -profilen, Abo und Export.                                                                      |
| Lesezugriff                          | `viewer`                  | Person mit Leserechten im Konto. Eigentumsanteile und Eigentümerprofile bleiben dem Kontoinhaber vorbehalten.                                                                                                                 |

### Pfade

Die Pfade der Seiten sieht man in der Adresszeile, deshalb sind sie deutsch: klein geschrieben, Wörter mit Bindestrich getrennt und ohne Umlaute oder ß (`ae`, `oe`, `ue`, `ss`), etwa `/objekte/neu`, `/passwort-vergessen` oder `/dokumente/[id]/herunterladen`. Endpunkte, die keine Seite sind, liegen unter `/api/` und sind englisch, etwa `/api/webhooks/stripe` oder `/api/e2e/seed`. Bezeichner im Code bleiben englisch, auch wenn sie zu einem deutschen Pfad gehören.

Ausnahme ist `/health`: Docker, die CI und Überwachungsdienste fragen diesen Pfad ab, und er heißt in fast allen Anwendungen so.

## Rechte und Quellen

Die Projektlizenz steht in [LICENSE](LICENSE). Stelle sicher, dass du die eingebrachten Inhalte beitragen darfst. Kennzeichne übernommene Inhalte und ergänze gegebenenfalls die zugehörigen Quellen und Lizenzhinweise.

Beiträge stehen unter derselben Lizenz wie das Projekt, der GNU Affero General Public License, Version 3. Eine Übertragung von Rechten oder eine Contributor License Agreement verlangen wir nicht. Eine gehostete Variante von mietkartei.de verwendet den Code aus diesem Repository; für sie gelten dieselben Lizenzpflichten wie für alle anderen Betreiber.
