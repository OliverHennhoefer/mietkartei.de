import { today } from '../dates';
import { calibrationYearError } from '../domain/meter-calibration';
import { allowsHeatedArea, CIRCLE_FROM_CATEGORY } from '../domain/operating-costs';
import {
	allocationKeyKinds,
	allocationKeyMeterKinds,
	fuels,
	meterKinds,
	taxReliefKinds
} from '../server/db/schema';
import type { CostCategoryInput } from '../server/operating-costs/categories';
import type { BillingCircleInput } from '../server/operating-costs/circles';
import type { CostItemInput, UnitAmount } from '../server/operating-costs/cost-items';
import type { AllocationKeyInput, KeyShare } from '../server/operating-costs/keys';
import type { MeterInput, ReadingInput } from '../server/operating-costs/meters';
import { FormParser, stringValues, type ParseResult } from './fields';

// Parsers of the operating costs setup forms. Whether the ids belong to the account is checked
// by the server module; the parsers only check shape and the rules a form can check on its own
// (the HeizKV range of a mixed key, period order, at least one unit in a circle).

export function parseCategory(form: FormData): ParseResult<CostCategoryInput> {
	const parser = new FormParser<CostCategoryInput>(form);
	const name = parser.text('name', { max: 100 });
	const betrkvItem = parser.number('betrkvItem', {
		required: false,
		integer: true,
		min: 1,
		max: 17
	});
	const allocable = parser.flag('allocable');
	const consumptionBased = parser.flag('consumptionBased');
	const allocationKeyId = parser.id('allocationKeyId', { required: false });
	const billingCircleId = parser.id('billingCircleId', { required: false });
	const sortOrder =
		parser.number('sortOrder', { required: false, integer: true, min: 0, max: 1000 }) ?? 0;
	return parser.result(() => ({
		name,
		betrkvItem,
		allocable,
		consumptionBased,
		allocationKeyId,
		billingCircleId,
		sortOrder
	}));
}

/** Meter kinds whose mixed key must split 50–70 % by consumption (§§ 7, 8 HeizKV). */
const heizkvMeterKinds: readonly string[] = ['heat', 'hot_water'];

export function parseKey(form: FormData): ParseResult<AllocationKeyInput> {
	const parser = new FormParser<AllocationKeyInput>(form);
	const name = parser.text('name', { max: 100 });
	const kind = parser.oneOf('kind', allocationKeyKinds);
	const propertyId = parser.id('propertyId', { required: false });
	const byMeter = kind === 'consumption' || kind === 'mixed';
	const meterKind = parser.oneOf('meterKind', allocationKeyMeterKinds, { required: byMeter });
	const consumptionPercent = parser.number('consumptionPercent', {
		required: kind === 'mixed',
		integer: true,
		min: 0,
		max: 100
	});
	if (
		kind === 'mixed' &&
		meterKind &&
		heizkvMeterKinds.includes(meterKind) &&
		consumptionPercent !== null &&
		(consumptionPercent < 50 || consumptionPercent > 70)
	) {
		parser.fail(
			'consumptionPercent',
			'Heiz- und Warmwasserkosten werden zu 50 bis 70 % nach Verbrauch verteilt (§§ 7, 8 HeizKV).'
		);
	}
	const heatedArea = parser.flag('heatedArea') && allowsHeatedArea(kind, meterKind);
	if (kind === 'custom' && !propertyId) {
		parser.fail('propertyId', 'Eigene Anteile gelten für ein Objekt; bitte wähle eines aus.');
	}
	return parser.result(() => ({
		name,
		kind: kind!,
		propertyId,
		meterKind: byMeter ? meterKind : null,
		consumptionPercent: kind === 'mixed' ? consumptionPercent : null,
		heatedArea
	}));
}

/** The result of a form with one input per unit: errors are keyed by the input name. */
export type PerUnitResult<T> =
	| { ok: true; data: T }
	| { ok: false; errors: Record<string, string>; values: Record<string, string> };

function perUnit<T>(parser: FormParser<Record<string, number>>, data: T): PerUnitResult<T> {
	if (parser.hasErrors) {
		return { ok: false, errors: parser.errors as Record<string, string>, values: parser.values };
	}
	return { ok: true, data };
}

/** Every string field of the form, for re-rendering it after a refusal of the server module. */
export function formValues(form: FormData): Record<string, string> {
	return stringValues(form, { trim: true });
}

/** One input `share-<unitId>` per unit of the property; empty means no share. */
export function parseKeyShares(
	form: FormData,
	unitIds: readonly string[]
): PerUnitResult<{ shares: KeyShare[] }> {
	const parser = new FormParser<Record<string, number>>(form);
	const shares: KeyShare[] = [];
	for (const unitId of unitIds) {
		const share = parser.number(`share-${unitId}`, { required: false, min: 0 });
		if (share !== null && share > 0) shares.push({ unitId, share });
	}
	return perUnit(parser, { shares });
}

export function parseCircle(form: FormData): ParseResult<BillingCircleInput> {
	const parser = new FormParser<BillingCircleInput>(form);
	const name = parser.text('name', { max: 100 });
	const unitIds = parser.ids('unitIds');
	if (unitIds.length === 0) parser.fail('unitIds', 'Bitte wähle mindestens eine Einheit aus.');
	return parser.result(() => ({ name, unitIds }));
}

export function parseMeter(form: FormData): ParseResult<MeterInput> {
	const parser = new FormParser<MeterInput>(form);
	// The empty option is the building itself.
	const unitId = parser.id('unitId', { required: false });
	const kind = parser.oneOf('kind', meterKinds);
	const serialNumber = parser.optionalText('serialNumber', 100);
	const unit = parser.text('unit', { max: 20 });
	const location = parser.optionalText('location', 200);
	const installedAt = parser.date('installedAt', { required: false });
	const year = parser.raw('calibrationYear');
	const calibrationYear = !year ? null : /^\d{4}$/.test(year) ? Number(year) : NaN;
	const issue = calibrationYearError(calibrationYear, kind, unit, today());
	if (issue) parser.fail('calibrationYear', issue);
	const calibrationDueDate = parser.date('calibrationDueDate', { required: false });
	if (
		!issue &&
		calibrationYear &&
		calibrationDueDate &&
		calibrationDueDate < `${calibrationYear}-01-01`
	)
		parser.fail('calibrationDueDate', 'Die Eichfrist endet vor dem angegebenen Fristbeginn.');
	return parser.result(() => ({
		unitId,
		kind: kind!,
		serialNumber,
		unit,
		location,
		installedAt,
		calibrationYear,
		calibrationDueDate
	}));
}

export function parseReading(form: FormData): ParseResult<ReadingInput> {
	const parser = new FormParser<ReadingInput>(form);
	const readAt = parser.date('readAt');
	const value = parser.number('value', { min: 0, max: 1_000_000_000 });
	const estimated = parser.flag('estimated');
	const note = parser.optionalText('note', 200);
	return parser.result(() => ({ readAt: readAt!, value: value!, estimated, note }));
}

export function parseRemoval(form: FormData): ParseResult<{ removedAt: string }> {
	const parser = new FormParser<{ removedAt: string }>(form);
	const removedAt = parser.date('removedAt');
	return parser.result(() => ({ removedAt: removedAt! }));
}

/** The cost item form; the key and circle may be left to the category (see applyCategoryDefaults). */
export type CostItemForm = Omit<CostItemInput, 'allocationKeyId' | 'billingCircleId'> & {
	/** Null: the default key of the category. */
	allocationKeyId: string | null;
	/** Null: all units of the property, unless `circleFromCategory`. */
	billingCircleId: string | null;
	/** The circle is left to the category (the REST API; the form sends the circle). */
	circleFromCategory: boolean;
	receipt: File | null;
};

export function parseCostItem(form: FormData): ParseResult<CostItemForm> {
	const parser = new FormParser<CostItemForm>(form);
	const propertyId = parser.id('propertyId');
	const categoryId = parser.id('categoryId');
	const allocationKeyId = parser.id('allocationKeyId', { required: false });
	const circleRaw = parser.raw('billingCircleId');
	const circleFromCategory = circleRaw === CIRCLE_FROM_CATEGORY;
	const billingCircleId = circleFromCategory || !circleRaw ? null : circleRaw;
	if (billingCircleId && billingCircleId.length > 64)
		parser.fail('billingCircleId', 'Ungültige Auswahl.');
	const description = parser.text('description', { max: 200 });
	const supplier = parser.optionalText('supplier', 200);
	const invoiceDate = parser.date('invoiceDate', { required: false });
	const periodStart = parser.date('periodStart');
	const periodEnd = parser.date('periodEnd');
	if (periodStart && periodEnd && periodEnd < periodStart) {
		parser.fail('periodEnd', 'Das Ende des Zeitraums liegt vor dem Beginn.');
	}
	// Credit notes are negative amounts.
	const amount = parser.money('amount', { min: -100_000_000_00 });
	const allocable = parser.flag('allocable');
	const fuel = parser.oneOf('fuel', fuels, { required: false });
	const fuelKwh = parser.number('fuelKwh', { required: false, min: 0 });
	const co2Kg = parser.number('co2Kg', { required: false, min: 0 });
	const co2Cost = parser.money('co2Cost', { required: false });
	const co2AlreadyDeducted = parser.flag('co2AlreadyDeducted');
	if (co2AlreadyDeducted && (!fuel || co2Kg === null || co2Cost === null))
		parser.fail(
			'co2Cost',
			'Gib für den bereits erfolgten Abzug Brennstoff, CO₂-Menge und CO₂-Kosten an.'
		);
	const association = parseAssociationShare(parser);
	const taxRelief = parseTaxRelief(parser, amount);
	const receipt = parser.file('receipt');
	return parser.result(() => ({
		propertyId: propertyId!,
		categoryId: categoryId!,
		allocationKeyId,
		billingCircleId,
		circleFromCategory,
		description,
		supplier,
		invoiceDate,
		periodStart: periodStart!,
		periodEnd: periodEnd!,
		amount: amount!,
		allocable,
		fuel: fuel ?? null,
		fuelKwh: fuel ? fuelKwh : null,
		co2Kg: fuel ? co2Kg : null,
		co2Cost: fuel ? co2Cost : null,
		...(co2AlreadyDeducted && { co2AlreadyDeducted }),
		...association,
		...taxRelief,
		receipt
	}));
}

/**
 * § 35a EStG: the kind of the service and the labor cost on the invoice. Both or none: the form
 * starts the kind from the Kostenart, so a kind without labor cost is a Beleg without any, and a
 * labor cost without kind is ignored, as the form keeps the field when the kind is set back to
 * none. The labor cost is part of the amount, so it cannot exceed it.
 */
function parseTaxRelief(parser: FormParser<CostItemForm>, amount: number | null) {
	const taxRelief = parser.oneOf('taxRelief', taxReliefKinds, { required: false });
	const laborCost = parser.money('laborCost', { required: false });
	if (taxRelief === null || laborCost === null) return { taxRelief: null, laborCost: null };
	if (laborCost === 0) parser.fail('laborCost', 'Die Arbeitskosten müssen über 0 € liegen.');
	else if (amount !== null && laborCost > amount) {
		parser.fail('laborCost', 'Die Arbeitskosten können nicht höher sein als der Betrag.');
	}
	return { taxRelief, laborCost };
}

/**
 * The figures of a WEG cost from the Hausgeldabrechnung: the cost of the whole WEG, the key and
 * the property's share of it. The total decides: without it the key fields are ignored, as the
 * form fills them from the property's MEA, and a cost billed to the owner directly (Grundsteuer)
 * has none. The key's name defaults to MEA.
 */
function parseAssociationShare(parser: FormParser<CostItemForm>) {
	const total = parser.money('associationTotal', { required: false, min: -100_000_000_00 });
	const keyName = parser.optionalText('associationKey', 50);
	const keyTotal = parser.number('associationKeyTotal', {
		required: total !== null,
		max: 1_000_000_000
	});
	const keyShare = parser.number('associationKeyShare', {
		required: total !== null,
		max: 1_000_000_000
	});
	const agreedAny = Boolean(
		parser.raw('agreedKey') || parser.raw('agreedKeyTotal') || parser.raw('agreedKeyShare')
	);
	const agreedKey = parser.optionalText('agreedKey', 50);
	const agreedKeyTotal = parser.number('agreedKeyTotal', {
		required: agreedAny,
		max: 1_000_000_000
	});
	const agreedKeyShare = parser.number('agreedKeyShare', {
		required: agreedAny,
		max: 1_000_000_000
	});
	const noAgreed = { agreedKey: null, agreedKeyTotal: null, agreedKeyShare: null };
	if (agreedAny && total === null) {
		parser.fail(
			'associationTotal',
			'Für einen abweichenden Schlüssel sind die Gesamtkosten der WEG erforderlich.'
		);
	}
	if (agreedAny && !agreedKey) {
		parser.fail('agreedKey', 'Bitte gib den vereinbarten Schlüssel an.');
	}
	if (total === null || keyTotal === null || keyShare === null) {
		return {
			associationTotal: null,
			associationKey: null,
			associationKeyTotal: null,
			associationKeyShare: null,
			...noAgreed
		};
	}
	if (keyTotal <= 0) parser.fail('associationKeyTotal', 'Die Summe muss über 0 liegen.');
	else if (keyShare > keyTotal) {
		parser.fail(
			'associationKeyShare',
			'Der Anteil der Wohnung kann nicht größer sein als die Summe der WEG.'
		);
	}
	if (agreedKeyTotal !== null && agreedKeyShare !== null) {
		if (agreedKeyTotal <= 0) parser.fail('agreedKeyTotal', 'Die Summe muss über 0 liegen.');
		else if (agreedKeyShare > agreedKeyTotal) {
			parser.fail(
				'agreedKeyShare',
				'Der Anteil der Wohnung kann nicht größer sein als die Summe des Schlüssels.'
			);
		}
	}
	return {
		associationTotal: total,
		associationKey: keyName ?? 'MEA',
		associationKeyTotal: keyTotal,
		associationKeyShare: keyShare,
		agreedKey,
		agreedKeyTotal,
		agreedKeyShare
	};
}

/**
 * One input `amount-<unitId>` per unit, and for a unit that changed tenants one input
 * `amount-<unitId>-<leaseId>` per lease too; empty means 0. A unit takes either its own amount
 * or amounts per lease, not both.
 */
export function parseUnitAmounts(
	form: FormData,
	units: readonly { unitId: string; leaseIds?: readonly string[] }[]
): PerUnitResult<{ amounts: UnitAmount[] }> {
	const parser = new FormParser<Record<string, number>>(form);
	const amounts: UnitAmount[] = [];
	for (const { unitId, leaseIds = [] } of units) {
		const own = parser.money(`amount-${unitId}`, { required: false, min: -100_000_000_00 });
		const perLease = leaseIds.flatMap((leaseId) => {
			const amount = parser.money(`amount-${unitId}-${leaseId}`, {
				required: false,
				min: -100_000_000_00
			});
			return amount !== null && amount !== 0 ? [{ unitId, leaseId, amount }] : [];
		});
		if (own !== null && own !== 0 && perLease.length > 0) {
			parser.fail(`amount-${unitId}`, costItemMessages['mixed-amounts']);
		}
		if (perLease.some((row) => row.amount < 0) && perLease.some((row) => row.amount > 0)) {
			parser.fail(`amount-${unitId}-${perLease[0].leaseId}`, costItemMessages['mixed-signs']);
		}
		if (own !== null && own !== 0) amounts.push({ unitId, leaseId: null, amount: own });
		amounts.push(...perLease);
	}
	return perUnit(parser, { amounts });
}

export function parseReceipt(form: FormData): ParseResult<{ receipt: File }> {
	const parser = new FormParser<{ receipt: File }>(form);
	const receipt = parser.file('receipt', { required: true });
	return parser.result(() => ({ receipt: receipt! }));
}

// The German sentences for the refusals of the server module, and the field each belongs to.

export const categoryMessages = {
	missing: 'Diese Kostenart gibt es nicht.',
	'duplicate-name': 'Eine Kostenart mit diesem Namen gibt es schon.',
	'unknown-key': 'Diesen Umlageschlüssel gibt es nicht.',
	'unknown-circle': 'Diesen Abrechnungskreis gibt es nicht.'
} as const;

export function categoryErrorField(reason: keyof typeof categoryMessages): keyof CostCategoryInput {
	if (reason === 'unknown-key') return 'allocationKeyId';
	if (reason === 'unknown-circle') return 'billingCircleId';
	return 'name';
}

export const keyMessages = {
	missing: 'Diesen Umlageschlüssel gibt es nicht.',
	'duplicate-name': 'Einen Umlageschlüssel mit diesem Namen gibt es schon.',
	'unknown-property': 'Dieses Objekt gibt es nicht.',
	'property-in-use':
		'Der Umlageschlüssel wird von Belegen verwendet; sein Objekt kann nicht geändert werden. Ordne den Belegen zuerst einen anderen Schlüssel zu.',
	'kind-in-use':
		'Der Umlageschlüssel wird von Belegen verwendet; er kann nicht zu Beträgen je Einheit oder davon weg wechseln. Ordne den Belegen zuerst einen anderen Schlüssel zu.'
} as const;

export function keyErrorField(reason: keyof typeof keyMessages): keyof AllocationKeyInput {
	switch (reason) {
		case 'unknown-property':
		case 'property-in-use':
			return 'propertyId';
		case 'kind-in-use':
			return 'kind';
		default:
			return 'name';
	}
}

export const costItemMessages = {
	'duplicate-invoice': 'Diese Rechnungsnummer gibt es bei diesem Lieferanten bereits.',
	'invoice-supplier': 'Bitte gib zur Rechnungsnummer einen Lieferanten an.',
	missing: 'Diesen Beleg gibt es nicht.',
	'unknown-property': 'Dieses Objekt gibt es nicht.',
	'unknown-category': 'Diese Kostenart gibt es nicht.',
	'unknown-key': 'Dieser Umlageschlüssel gilt nicht für das gewählte Objekt.',
	'not-direct': 'Für diese Aufteilung wähle den Umlageschlüssel „Beträge je Einheit“.',
	'unknown-unit':
		'Prüfe die Beträge je Einheit und Mietvertrag für diesen Abrechnungskreis und Zeitraum.',
	'duplicate-amount': 'Gib jeden Betrag je Einheit oder Mietvertrag nur einmal an.',
	'mixed-amounts': 'Trage entweder den Betrag der Einheit ein oder die Beträge je Mietvertrag.',
	'mixed-signs':
		'Die Beträge je Mietvertrag einer Einheit sind entweder alle Kosten oder alle Gutschriften.',
	'agreed-direct':
		'Für den vereinbarten Schlüssel wähle einen Umlageschlüssel ohne feste Beträge je Einheit.',
	'unknown-circle': 'Dieser Abrechnungskreis gehört nicht zum gewählten Objekt.',
	'no-key': 'Bitte wähle einen Umlageschlüssel.'
} as const;

export function costItemErrorField(reason: keyof typeof costItemMessages): keyof CostItemForm {
	switch (reason) {
		case 'duplicate-invoice':
		case 'invoice-supplier':
			return 'supplier';
		case 'unknown-property':
			return 'propertyId';
		case 'unknown-category':
			return 'categoryId';
		case 'unknown-key':
		case 'not-direct':
		case 'unknown-unit':
		case 'duplicate-amount':
		case 'mixed-amounts':
		case 'mixed-signs':
		case 'agreed-direct':
		case 'no-key':
			return 'allocationKeyId';
		case 'unknown-circle':
			return 'billingCircleId';
		default:
			return 'description';
	}
}

// Zahlungen eines Belegs.

export type CostItemPaymentFields = { paidOn: string; paidAmount: string };

/** A payment of a Beleg made outside the imported bank accounts: when and how much. */
export function parseCostItemPayment(
	form: FormData
): ParseResult<{ date: string; amount: number }, CostItemPaymentFields> {
	const parser = new FormParser<CostItemPaymentFields>(form);
	const date = parser.date('paidOn');
	const amount = parser.money('paidAmount', { min: 1 });
	return parser.result(() => ({ date: date!, amount: amount! }));
}

/**
 * „Bezahlt am …“ of the create form: empty when the Beleg is not paid yet or is paid from an
 * imported bank account, whose transaction is linked later.
 */
export function parsePaidOn(form: FormData): ParseResult<{ paidOn: string | null }> {
	const parser = new FormParser<{ paidOn: string | null }>(form);
	const paidOn = parser.date('paidOn', { required: false });
	return parser.result(() => ({ paidOn }));
}

/** The expenses ticked in the list of possible payments. */
export function parsePaymentLinks(form: FormData): ParseResult<{ expenseIds: string[] }> {
	const parser = new FormParser<{ expenseIds: string[] }>(form);
	const expenseIds = parser.ids('expenseIds', 200);
	if (expenseIds.length === 0)
		parser.fail('expenseIds', 'Bitte wähle mindestens eine Zahlung aus.');
	return parser.result(() => ({ expenseIds }));
}
