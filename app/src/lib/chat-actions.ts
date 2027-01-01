import { formatDate } from './dates';
import { expenseCategoryLabels, taskCategoryLabels } from './labels';
import { formatCents } from './money';
import type { PendingAction } from './server/assistant/tools';

export type Pending = PendingAction & {
	state: 'open' | 'running' | 'done' | 'discarded' | 'failed';
	note?: string;
	result?: ActionResult;
};

export type Message = {
	role: 'user' | 'assistant';
	content: string;
	fixed?: boolean;
	error?: boolean;
	failed?: boolean;
	pending?: Pending;
};

/** Send eight earlier turns at most. Card contents, especially returned secrets, stay in the tab. */
export function conversation(messages: Message[]) {
	return messages
		.filter((message) => !message.error && !message.failed)
		.slice(-9)
		.map(({ role, content }) => ({ role, content }));
}

type ActionResult =
	| { kind: 'link'; text: string; label: string; expires?: string }
	| { kind: 'data'; text: string }
	| { kind: 'error'; text: string };

const links: Record<string, { key: string; path: string; label: string }> = {
	create_tenant_portal_link: {
		key: 'linkUrl',
		path: 'mieterportal',
		label: 'Link zum Mieterportal'
	},
	create_self_disclosure_link: {
		key: 'linkUrl',
		path: 'selbstauskunft',
		label: 'Link zur Selbstauskunft'
	},
	create_booking_link: {
		key: 'bookingUrl',
		path: 'besichtigung',
		label: 'Buchungslink zur Besichtigung'
	}
};

/** Treat action output as plain data. Only the expected one-time link gets its own copy field. */
export function actionResult(
	tool: string,
	raw: string | undefined,
	origin: string
): ActionResult | undefined {
	const invalid = {
		kind: 'error',
		text: 'Das Ergebnis konnte nicht angezeigt werden. Prüfe die Änderung in der App.'
	} as const;
	if (!raw) return invalid;
	let data;
	try {
		data = JSON.parse(raw);
	} catch {
		return invalid;
	}
	const link = links[tool];
	if (link) {
		const text = data?.[link.key];
		const prefix = [origin, link.path, ''].join('/');
		if (
			typeof text !== 'string' ||
			!text.startsWith(prefix) ||
			!/^[\w-]{43}$/.test(text.slice(prefix.length))
		)
			return invalid;
		return {
			kind: 'link',
			text,
			label: link.label,
			...(typeof data.linkExpires === 'string' ? { expires: data.linkExpires } : {})
		};
	}
	if (data?.ok === true && Object.keys(data).length === 1) return undefined;
	return { kind: 'data', text: raw };
}

/** Every top-level amount a write operation accepts, in euro cents. */
const amounts: Record<string, string> = {
	amount: 'Betrag',
	splitAmount: 'Zweiter Teilbetrag',
	...Object.fromEntries([1, 2, 3, 4, 5].map((i) => [`amount${i}`, `Einbehalt ${i}`])),
	baseRent: 'Kaltmiete',
	parkingRent: 'Stellplatzmiete',
	operatingCostPrepayment: 'Betriebskosten',
	heatingCostPrepayment: 'Heizkosten',
	comparativeRent: 'Vergleichsmiete je m²',
	securityDeposit: 'Kaution',
	openingBalance: 'Anfangssaldo',
	interest: 'Zinsen',
	co2Cost: 'CO₂-Kosten',
	laborCost: 'Arbeitskosten',
	associationTotal: 'Gesamtkosten (WEG)',
	annualPremium: 'Jahresbeitrag',
	allocableCosts: 'Umlagefähige Kosten',
	nonAllocableCosts: 'Nicht umlagefähige Kosten',
	associationIncome: 'Erträge der WEG',
	reserveContribution: 'Zuführung zur Rücklage',
	reserveWithdrawal: 'Entnahme aus der Rücklage',
	feesDue: 'Hausgeld',
	statedBalance: 'Saldo laut Verwalter',
	acquisitionCost: 'Anschaffungskosten',
	loanInterest: 'Darlehenszinsen',
	loanAmount: 'Darlehensbetrag',
	principal: 'Darlehensbetrag',
	payment: 'Monatliche Rate',
	netIncome: 'Nettoeinkommen'
};

/** German names of the input fields a proposed change has most often; others show as they are. */
const fieldLabels: Record<string, string> = {
	title: 'Titel',
	name: 'Name',
	field: 'Feld',
	pattern: 'Enthält',
	confirmed: 'Automatisch buchen',
	direction: 'Richtung',
	description: 'Beschreibung',
	note: 'Notiz',
	category: 'Kategorie',
	dueDate: 'Fällig am',
	date: 'Datum',
	...amounts,
	validFrom: 'Gültig ab',
	reason: 'Grund',
	shares: 'Anteile',
	unitAmounts: 'Beträge je Einheit',
	repeatMonths: 'Wiederholen alle (Monate)',
	propertyId: 'Objekt',
	leaseId: 'Mietvertrag',
	splitLeaseId: 'Zweiter Mietvertrag',
	rentPeriod: 'Mietmonat',
	expenseId: 'Ausgabe',
	unitId: 'Wohnung',
	tenantId: 'Mieter',
	id: 'Datensatz',
	reading: 'Zählerstand',
	meterId: 'Zähler',
	contraAccountId: 'Gegenkonto',
	splits: 'Aufteilung',
	terms: 'Vereinbarte Raten',
	systems: 'Heizanlagen',
	allocationConfirmed: 'Umlage geprüft und bestätigt',
	confirmDuplicate: 'Weitere gleich hohe Zahlung bestätigt',
	values: 'Werte je Zeile'
};

/** The fields of a proposed change, in German where known; the requestId of a retry is left out. */
export function fields(pending: PendingAction): [string, string][] {
	const agreement =
		pending.tool === 'record_instalment_agreement' || pending.tool === 'end_instalment_agreement';
	return Object.entries(pending.input)
		.filter(([key]) => key !== 'requestId')
		.map(([key, value]) => [
			key === 'confirmed' && agreement ? 'Vereinbarung bestätigt' : (fieldLabels[key] ?? key),
			shown(key, value, pending)
		]);
}

/** A value of a proposed change as the card shows it: amounts in euros, dates as TT.MM.JJJJ. */
function shown(
	key: string,
	value: unknown,
	{ tool, contraAccountLabels, input }: PendingAction
): string {
	// Tasks and expenses use the same key "maintenance" for different categories; document categories are free text.
	const categoryLabels: Record<string, string> = tool.endsWith('_task')
		? taskCategoryLabels
		: tool === 'assign_document'
			? {}
			: expenseCategoryLabels;
	const accountLabel = (id: string) => contraAccountLabels?.[id] ?? id;
	if (key === 'contraAccountId' && typeof value === 'string') return accountLabel(value);
	if (typeof value === 'number' && Object.hasOwn(amounts, key)) return formatCents(value);
	if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return formatDate(value);
	if (key === 'category' && typeof value === 'string') return categoryLabels[value] ?? value;
	if ((key === 'splits' || key === 'unitAmounts') && Array.isArray(value)) {
		if (!value.length) return 'Keine';
		return value
			.map((item) => {
				if (!item || typeof item !== 'object') return JSON.stringify(item);
				const part = item as Record<string, unknown>;
				const amount = typeof part.amount === 'number' ? formatCents(part.amount) : '';
				if (key === 'unitAmounts')
					return [part.unitId, part.leaseId, amount].filter(Boolean).join(' · ');
				const target =
					typeof part.category === 'string'
						? (categoryLabels[part.category] ?? part.category)
						: typeof part.contraAccountId === 'string'
							? accountLabel(part.contraAccountId)
							: '';
				return [target, amount].filter(Boolean).join(': ');
			})
			.join(', ');
	}
	if (key === 'terms' && Array.isArray(value) && tool === 'record_instalment_agreement')
		return value
			.map((part) =>
				typeof part?.dueDate === 'string' && typeof part?.amount === 'number'
					? formatDate(part.dueDate) + ' · ' + formatCents(part.amount)
					: JSON.stringify(part)
			)
			.join(', ');
	if (Array.isArray(value) && (key === 'systems' || key === 'values')) {
		// Keep the entire nested input visible, including non-monetary readings.
		return JSON.stringify(value, (field, raw) => {
			if (typeof raw !== 'number') return raw;
			if (tool === 'set_statement_heating' && (field === 'cost' || field === 'co2Cost'))
				return formatCents(raw);
			if (
				tool === 'set_statement_room_evidence' &&
				field === 'value' &&
				input.method !== 'readings'
			)
				return formatCents(raw);
			return raw;
		});
	}
	if (typeof value === 'string') return value;
	if (typeof value === 'boolean') return value ? 'ja' : 'nein';
	return JSON.stringify(value);
}
