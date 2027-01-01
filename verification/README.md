# Finanzregeln prüfen

Für jede Rechenregel beschreibt ein Vertrag in [SMT-LIB](https://smt-lib.org/) die zulässigen Ergebnisse. Zwei getrennte Prüfungen verwenden dieselbe Datei.

| Prüfung | Welche Frage beantwortet sie? | Benötigt |
| --- | --- | --- |
| [Modellbeweis](prove.mjs) | Gibt es für jede zugelassene Eingabe genau ein zulässiges Ergebnis? | Node.js und [Z3](https://github.com/Z3Prover/z3) |
| [Abgleich mit der App](conformance.mts) | Erfüllen die tatsächlichen Rückgabewerte der TypeScript-Funktionen den Vertrag in den ausgewählten Fällen? | Zusätzlich die Entwicklerabhängigkeiten aus `app/` |

Nur der Abgleich importiert App-Code. Die App, Vitest und Playwright brauchen keinen Solver. Die Verifikation läuft außerhalb der Testabdeckung der App und verwendet ausschließlich fiktive Daten.

## Lokal ausführen

Führe die Befehle im Stammverzeichnis des Repositorys aus. Wenn `z3 -version` bereits funktioniert, kannst du die Installation überspringen. Unter Linux auf x86-64 lässt sich die in der CI verwendete Z3-Version in einer eigenen Umgebung installieren. Python dient nur zur Installation.

```sh
python3 -m venv .venv/verification
.venv/verification/bin/python -m pip install --only-binary=:all: --require-hashes -r verification/requirements.txt
export PATH="$PWD/.venv/verification/bin:$PATH"
```

Der Beweis läuft auch ohne installierte App.

```sh
node verification/prove.mjs
```

Für den Abgleich kannst du die bereits installierten App-Abhängigkeiten verwenden. In einer frischen Arbeitskopie installierst du sie einmalig mit `npm ci --prefix app --ignore-scripts`.

```sh
app/node_modules/.bin/tsc -p verification
app/node_modules/.bin/tsx verification/conformance.mts
```

## Was geprüft wird

**Kautionsabrechnung** · [Vertrag](deposit.smt2) · [Beweis](deposit.proof.smt2) · [`settlementFigures`](../app/src/lib/domain/deposit-settlement.ts)

Der Bestand darf ein Vorzeichen haben. Neue Zinsen und Einbehalte sind nichtnegativ. Die Abrechnung ist zulässig, wenn der Bestand einschließlich neuer Zinsen positiv ist und die Einbehalte deckt. Einbehalte, Verrechnung und Auszahlung müssen diesen Betrag vollständig aufteilen. Verrechnung und Restschuld ergeben zusammen den Rückstand, wobei ein Guthaben als null Rückstand zählt. Ohne Zustimmung ist die Verrechnung null. Mit Zustimmung muss entweder die Restschuld oder die Auszahlung null sein.

Der Abgleich umfasst auch Ablehnungen, mehrere Einbehalte bis zur Höchstzahl und einen Betrag an der Grenze der sicheren Ganzzahlen in JavaScript. Z3 prüft, ob die zurückgegebenen Einzelbeträge nichtnegativ sind und ihre Summe mit der Eingabesumme und dem ausgewiesenen Gesamtbetrag übereinstimmt. Die [Datenbanktests](../app/src/lib/server/deposit-settlements.spec.ts) prüfen zusätzlich, dass der Server jeden Einbehalt einzeln bucht und nach der Auszahlung kein Kautionsbestand übrig bleibt.

**Betriebskostenabrechnung** · [Vertrag](statement.smt2) · [Beweis](statement.proof.smt2) · [`approveLease`](../app/src/lib/domain/statement.ts)

Offene Vorauszahlungen stehen bereits im Soll. Zusammen mit der neuen Buchung müssen sie den freigegebenen Saldo ergeben. Bei einer verspäteten, nicht gerechtfertigten Wohnraumabrechnung darf die neue Buchung höchstens die Nettobuchung der letzten rechtzeitig zugestellten Fassung erreichen, ohne eine solche höchstens null. Eine niedrigere Forderung oder ein höheres Guthaben bleibt erhalten.

Beispiel mit 800 € Saldo und 200 € offenen Vorauszahlungen. Regulär ergeben sich 600 € zusätzliches Soll. Greift die Fristbegrenzung bei der ersten Freigabe, bleiben 200 € als Forderung und es kommt kein weiteres Soll dazu.

Der Abgleich variiert die Eingaben der Freigabe für Wohnraum, Gewerbe und Stellplätze. Er prüft den zurückgegebenen Saldo `posted`. Die zugehörige Buchung bleibt im Modell eine Unbekannte. Ob der [Server](../app/src/lib/server/statements.ts) genau diesen Betrag speichert, prüfen die [Datenbanktests](../app/src/lib/server/statements.spec.ts) gesondert.

**Ratenvereinbarung** · [Vertrag](instalments.smt2) · [Beweis](instalments.proof.smt2) · [`splitDesignation`](../app/src/lib/domain/instalments.ts)

Der ausdrücklich für einen Mietmonat bestimmte Betrag darf dessen Soll nicht übersteigen. Wir prüfen, wie er zwischen dem bei Abschluss bereits gedeckten Teil und den vereinbarten Raten aufzuteilen ist. Jeder Cent wird genau einmal verwendet. Weitere zweckgebundene Zahlungen decken zuerst die Raten. Erst wenn diese vollständig gedeckt sind, kann die Zahlung frühere allgemeine Zahlungseingänge wieder für andere Posten freigeben. Sinkt der zugeordnete Betrag unter den ursprünglichen Stand, entfällt davon nichts auf die Raten.

Das Modell setzt die Höhe der Monatsmiete, den ursprünglich zugeordneten Betrag und die vereinbarte Summe voraus. Die zeitliche Zuordnung im Mietkonto, Rückbuchungen und die Behandlung von Korrekturen prüfen die [Datenbanktests](../app/src/lib/server/instalments.spec.ts).

**Heizkostenvorauszahlung** · [Vertrag](heating-prepayment.smt2) · [Beweis](heating-prepayment.proof.smt2) · [`projectPrepayments`](../app/src/lib/domain/prepayment-forecast.ts)

Der Vergleich setzt bekannte, nichtnegative Kostenanteile und einen Heizbedarf in ganzen Promille voraus. Die Verbrauchskosten für Raumwärme folgen dem Anteil am jährlichen Heizbedarf, Grundkosten und Warmwasser den Kalendertagen. Die beiden Jahresbeträge werden jeweils auf Cent gerundet. Danach wird die bekannte jährliche Preisänderung einmal berücksichtigt. Der vorgeschlagene Monatsbetrag muss die Jahreskosten bei zwölf Zahlungen so genau wie möglich treffen. Bei gleichem Abstand wird aufgerundet.

Für ein volles Jahr übernimmt die Prognose beide Beträge unverändert vor der Preisänderung. Der Abgleich umfasst Winter, Sommer, ein Schaltjahr, reine Zeitanteile, Mischfälle, Preisänderungen und den Verzicht auf eine Hochrechnung. Die Grenzen für die Hochrechnung sind Annahmen der Prognose. Wie die Kosten auf die Mieter verteilt wurden, bleibt außerhalb dieses Modells.

**Monatliche Vorauszahlung in der Prognose** · [Vertrag](settlement-prepayment.smt2) · [Beweis](settlement-prepayment.proof.smt2) · [`projectSettlement`](../app/src/lib/domain/forecast.ts)

Das Modell setzt bekannte Jahreskosten und nichtnegative Vorauszahlungen voraus. Auch negative Jahreskosten gehen vollständig in den Saldo ein. Der Vorschlag ist der kleinste nichtnegative Betrag in ganzen Euro, mit dem zwölf Zahlungen die Jahreskosten decken. Der Abgleich prüft Gutschriften, Kosten von null und die Rundung an der Grenze zwischen zwei Monatsbeträgen.

## Ergebnisse einordnen

Die Modelle rechnen mit mathematisch ganzen Centbeträgen. Die Beweise setzen die angegebenen Eingaben einschließlich Rückständen, Friststatus und Vorbuchungen voraus. Sie bestätigen weder die rechtliche Auslegung noch die Ermittlung dieser Werte. Der endliche Abgleich beweist keine allgemeine Korrektheit des TypeScript-Codes, seiner Zahlendarstellung oder paralleler Buchungen.

Jede Beweisdatei enthält vier Abfragen in fester Reihenfolge. Ein gültiges Beispiel muss möglich sein (`sat`). Eine Konstruktion darf für keine zugelassene Eingabe scheitern (`unsat`). Zwei verschiedene gültige Ergebnisse für dieselbe Eingabe müssen unmöglich sein (`unsat`). Die Gegenprobe muss ein Beispiel für den beschriebenen Fehler finden (`sat`).

Beim Abgleich setzt der Adapter die Eingaben und das beobachtete Ergebnis im Vertrag fest. Jede dieser Abfragen muss erfüllbar sein (`sat`). Bei einer Abweichung gibt der [Solver-Aufruf](solver.mjs) den betroffenen Fall aus. Auch `unknown`, fehlende oder zusätzliche Antworten, Prozessfehler und eine Laufzeit über 15 Sekunden pro Solver-Aufruf lassen die Prüfung scheitern.

Der [Workflow](../.github/workflows/verification.yml) führt beide Prüfungen getrennt aus. Bei einer neuen Regel ergänze den Vertrag, die Beweisabfragen samt Gegenprobe, den Aufruf in `prove.mjs` und Fälle für die echte App-Funktion in `conformance.mts`. Dokumentiere die Annahmen und Grenzen hier. Behalte für konkrete Fehler zusätzlich einen kleinen Regressionstest in der App.
