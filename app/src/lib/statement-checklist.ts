import { formatDate } from './dates';
import type { WarningCode } from './domain/statement';

/** What Aufgaben needs without the underlying charges, addresses or bank data. */
export type DraftChecks = {
	periodEnd: string | null;
	hints: { key: string; code: WarningCode; blocking: boolean; dismissed: boolean }[];
	addresses: { leaseId: string; label: string }[];
	previous: { id: string; version: number } | null;
	emptyCredit: boolean;
	unbilled: number;
	missing: string[];
	payments: number;
	justifiedPayments: number;
};

const guide = 'https://docs.mietkartei.de/anleitungen/';
const statement = guide + 'nebenkostenabrechnung/#';
const review = statement + '3-entwurf-erstellen-und-prufen';
const delivery = statement + '4-freigeben-und-zustellen';
const bills = statement + '2-belege-erfassen';
const heating = statement + 'heizkosten-einer-eigenen-anlage-aufteilen';
const allocation = guide + 'umlageschluessel/';
const vacancy = allocation + '#leerstand';

const topics: Record<WarningCode, [string, string]> = {
	heating_setup: ['Heizkosten prüfen', heating],
	heating_co2: ['CO₂-Angaben prüfen', heating],
	missing_area: ['Wohnfläche ergänzen', statement + 'bevor-du-anfangst'],
	co2_missing_area: ['Wohnfläche für die CO₂-Aufteilung prüfen', review],
	missing_meter: ['Zähler ergänzen', statement + 'bevor-du-anfangst'],
	missing_reading: ['Zählerstand ergänzen', review],
	decreasing_reading: ['Sinkenden Zählerstand prüfen', review],
	estimated_reading: ['Geschätzten Zählerstand prüfen', review],
	estimated_share: ['Anteil der Schätzungen prüfen', allocation],
	no_interim_reading: ['Zwischenablesung prüfen', review],
	room_allocation: [
		'WG-Zimmer und Nachweise prüfen',
		guide + 'mietvertrag/#betriebskosten-auf-zimmer-verteilen'
	],
	no_lease: ['Leerstand prüfen', vacancy],
	vacancy_without_persons: ['Personenzahl bei Leerstand prüfen', vacancy],
	heizkv_key: ['Heizkostenschlüssel prüfen', allocation],
	missing_share: ['Anteil der Einheit prüfen', allocation],
	direct_mismatch: ['Beträge je Einheit prüfen', bills],
	direct_by_days: ['Aufteilung nach Tagen prüfen', allocation],
	no_weight: ['Verteilung des Belegs prüfen', allocation],
	flat_lease: ['Pauschale oder Inklusivmiete prüfen', guide + 'mietvertrag/'],
	own_heating_share: ['Heizvertrag prüfen', statement + 'bevor-du-anfangst'],
	prepayments_elsewhere: [
		'Vorauszahlungen prüfen',
		guide + 'mietvertrag/#vorauszahlungen-und-mietkonto-festlegen'
	],
	deadline_passed: ['Abrechnungsfrist prüfen', delivery],
	unknown_key: ['Umlageschlüssel prüfen', allocation],
	unknown_category: ['Kostenart prüfen', bills],
	association_mismatch: ['WEG-Anteil prüfen', guide + 'eigentumswohnung/'],
	association_key_change: ['Verteilerschlüssel der WEG prüfen', guide + 'eigentumswohnung/'],
	above_benchmark: ['Kosten mit dem Betriebskostenspiegel vergleichen', review]
};

type Step = { label: string; href: string; help: string; count: number };

export function pendingDeliveriesHref(id: string) {
	return '/betriebskosten/abrechnungen/' + id + '?zustellung=offen#mietvertraege';
}

/** A row leads to the first open finding of its kind. Count underlying checks, not links. */
export function statementChecklist(
	checks: DraftChecks,
	changed: Record<string, boolean> = {},
	justified = false
) {
	const blocked: Step[] = [];
	const required: Step[] = [];
	const notes: Step[] = [];
	for (const { key, code, blocking, dismissed } of checks.hints) {
		if (!blocking && (changed[key] ?? dismissed)) continue;
		const group = blocking ? blocked : notes;
		const [label, help] = Object.hasOwn(topics, code) ? topics[code] : ['Hinweis prüfen', review];
		const same = group.find((step) => step.label === label);
		if (same) same.count++;
		else group.push({ label, help, href: '#hinweis-' + key, count: 1 });
	}
	if (checks.periodEnd) {
		blocked.push({
			label: 'Freigabe erst nach dem ' + formatDate(checks.periodEnd),
			href: '#freigabe',
			help: review,
			count: 1
		});
	}
	for (const { leaseId, label } of checks.addresses) {
		required.push({
			label: 'Anschrift prüfen · ' + label,
			href: '#vertrag-' + leaseId,
			help: delivery,
			count: 1
		});
	}
	if (checks.previous) {
		required.push({
			label: 'Zugang der Version ' + checks.previous.version + ' prüfen',
			href: pendingDeliveriesHref(checks.previous.id),
			help: delivery,
			count: 1
		});
	}
	if (checks.emptyCredit) {
		required.push({
			label: 'Freigabe ohne Belege begründen',
			href: '#freigabe',
			help: review,
			count: 1
		});
	}
	if (checks.unbilled) {
		notes.push({
			label: 'Wiederkehrende Zahlungen ohne Beleg prüfen',
			href: '#zahlungen',
			help: statement + 'betriebskosten-ohne-beleg',
			count: checks.unbilled
		});
	}
	const payments = justified ? checks.justifiedPayments : checks.payments;
	if (payments) {
		notes.push({
			label: 'Zahlungswege im PDF prüfen',
			href: '#zahlungswege',
			help: statement + 'mietkonto-fur-uberweisungen',
			count: payments
		});
	}
	if (checks.missing.length) {
		notes.push({
			label: 'Belegdatei ergänzen (optional)',
			href: '/betriebskosten/belege/' + checks.missing[0] + '#belegdatei',
			help: bills,
			count: checks.missing.length
		});
	}
	const total = (steps: Step[]) => steps.reduce((sum, step) => sum + step.count, 0);
	const steps = [
		...blocked.map((step) => ({ ...step, status: 'Blockiert die Freigabe' })),
		...required.map((step) => ({ ...step, status: 'Bestätigung nötig' })),
		...notes.map((step) => ({ ...step, status: 'Hinweis' }))
	];
	return {
		steps,
		count: total(steps),
		blocked: total(blocked),
		required: total(required),
		notes: total(notes)
	};
}
