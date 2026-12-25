import { matching, readPolicy } from '#lib/domain/receipt-rules.ts';
import { assignments } from './assignments.server';
import { and, desc, eq, isNotNull, isNull } from 'drizzle-orm';
import { addDays, addMonths, isIsoDate, today } from '#lib/dates.ts';
import type { Facts } from '#lib/domain/invoice.ts';
import {
	initialFields,
	invoiceKey,
	normalize,
	suggestedCategory,
	type Draft,
	type Fields
} from '#lib/domain/receipt-draft.ts';
import { formatCents, parseCents } from '#lib/money.ts';
import type { Database } from '#lib/server/db/index.ts';
import { costItems, documents, properties, costCategories } from '#lib/server/db/schema.ts';
import {
	getCategoryForProperty,
	listCategories,
	paymentCandidates
} from '#lib/server/operating-costs.ts';
import { listProperties } from '#lib/server/properties.ts';

export async function activeRules(db: Database, accountId: string) {
	return db
		.select({
			id: documents.id,
			identity: documents.receiptRule,
			policy: documents.receiptPolicy,
			propertyName: properties.name,
			categoryName: costCategories.name,
			item: costItems
		})
		.from(documents)
		.innerJoin(costItems, eq(costItems.id, documents.costItemId))
		.innerJoin(properties, eq(properties.id, costItems.propertyId))
		.innerJoin(costCategories, eq(costCategories.id, costItems.categoryId))
		.where(
			and(
				eq(documents.accountId, accountId),
				eq(costItems.accountId, accountId),
				isNotNull(documents.receiptRule),
				isNull(properties.archivedAt)
			)
		);
}
type Rule = Awaited<ReturnType<typeof activeRules>>[number];

async function history(db: Database, accountId: string, supplier: string) {
	if (!normalize(supplier)) return [];
	const rows = await db
		.select({
			id: costItems.id,
			propertyId: costItems.propertyId,
			supplier: costItems.supplier,
			invoiceDate: costItems.invoiceDate,
			description: costItems.description,
			categoryId: costItems.categoryId,
			allocationKeyId: costItems.allocationKeyId,
			billingCircleId: costItems.billingCircleId,
			allocable: costItems.allocable,
			amount: costItems.amount,
			periodStart: costItems.periodStart,
			periodEnd: costItems.periodEnd
		})
		.from(costItems)
		.where(and(eq(costItems.accountId, accountId), isNotNull(costItems.supplier)))
		.orderBy(desc(costItems.periodEnd), desc(costItems.createdAt));
	const name = normalize(supplier);
	return rows.filter((r) => normalize(r.supplier ?? '') === name);
}

function consecutive(rule: Rule, f: Facts) {
	const previous = rule.item;
	if (
		!previous.invoiceDate ||
		f.date <= previous.invoiceDate ||
		f.date > today() ||
		f.date < f.start ||
		f.date > addMonths(f.end, 2) ||
		addDays(previous.periodEnd, 1) !== f.start
	)
		return false;
	// Only whole repeating calendar months, quarters or years.
	return [1, 3, 12].some(
		(months) =>
			previous.periodStart.endsWith('-01') &&
			addMonths(previous.periodStart, months) === f.start &&
			addMonths(f.start, months) === addDays(f.end, 1)
	);
}
function atAddress(street: string, postalCode: string, address: string) {
	return (
		normalize(street + ' ' + postalCode) === normalize(address) &&
		!!street.trim() &&
		!!postalCode.trim()
	);
}
export async function matchesOriginal(db: Database, accountId: string, f: Facts, fields: Fields) {
	if (
		!f.identity ||
		fields.positions.length !== 1 ||
		fields.supplier !== f.supplier ||
		fields.number !== f.number ||
		fields.invoiceDate !== f.date ||
		fields.periodStart !== f.start ||
		fields.periodEnd !== f.end ||
		parseCents(fields.total) !== parseCents(f.total) ||
		fields.positions[0].description !== f.description ||
		!f.start.endsWith('-01') ||
		![1, 3, 12].some((m) => addMonths(f.start, m) === addDays(f.end, 1))
	)
		return false;
	const matches = (await listProperties(db, accountId)).filter((p) =>
		atAddress(p.street, p.postalCode, f.address)
	);
	return matches.length === 1 && matches[0].id === fields.propertyId;
}

export async function suggest(db: Database, accountId: string, facts: Facts) {
	const fields = initialFields(facts);
	const hints: string[] = [];
	const [objects, categories, previous, rules, saved] = await Promise.all([
		listProperties(db, accountId),
		listCategories(db, accountId),
		history(db, accountId, facts.supplier),
		facts.identity ? activeRules(db, accountId) : [],
		assignments(db, accountId)
	]);
	const location = objects.filter(
		(p) =>
			atAddress(p.street, p.postalCode, facts.address) ||
			normalize(p.street) === normalize(facts.address)
	);
	const known = objects.filter((p) => previous.some((row) => row.propertyId === p.id));
	const preferences = saved.filter((r) => objects.some((o) => o.id === r.propertyId));
	// A spelling correction is a suggestion only for the same pair of words on another PDF or scan.
	const corrected =
		['PDF', 'Scan'].includes(facts.source) &&
		normalize(facts.supplier) &&
		!matching(preferences, facts.supplier, facts.description, location[0]?.id ?? '')
			? preferences.filter(
					(r) =>
						!r.paused &&
						r.recognizedSupplier &&
						normalize(r.recognizedSupplier) === normalize(facts.supplier) &&
						normalize(r.recognizedDescription ?? '') === normalize(facts.description) &&
						(!facts.address || (location.length === 1 && r.propertyId === location[0].id))
				)
			: [];
	if (corrected.length === 1) {
		fields.supplier = corrected[0].supplier;
		fields.positions[0].description = corrected[0].description;
		hints.push('Schreibweise aus deiner gespeicherten Korrektur vorgeschlagen.');
	}
	const suggested = matching(preferences, fields.supplier, fields.positions[0].description, '');
	if (location.length === 1) {
		fields.propertyId = location[0].id;
		hints.push('Objekt anhand des Leistungsorts erkannt.');
	} else if (!facts.address && suggested) {
		fields.propertyId = suggested.propertyId;
		hints.push('Objekt aus deiner Zuordnungsregel vorgeschlagen.');
	} else if (!facts.address && known.length === 1) {
		fields.propertyId = known[0].id;
		hints.push('Bisheriges Objekt des Lieferanten vorgeschlagen.');
	} else if (!facts.address && objects.length === 1) {
		fields.propertyId = objects[0].id;
		hints.push('Einziges aktives Objekt vorausgewählt.');
	} else if (facts.address || known.length > 1)
		hints.push('Objekt nicht eindeutig. Bitte auswählen.');
	const same = previous.filter((r) => r.propertyId === fields.propertyId);
	const matchingDescriptions = same.filter(
		(r) => normalize(r.description) === normalize(facts.description)
	);
	const candidates = matchingDescriptions.length ? matchingDescriptions : same;
	const kind = suggestedCategory(facts.description);
	const choices = categories.filter((c) => c.betrkvItem === kind);
	const prior = candidates[0];
	const pos = fields.positions[0];
	const rulesForInvoice = rules.filter(
		(r) => r.identity === facts.identity && r.item.propertyId === fields.propertyId
	);
	const exact =
		rulesForInvoice.length === 1 &&
		(!rulesForInvoice[0].policy || readPolicy(rulesForInvoice[0].policy)?.paused === false) &&
		consecutive(rulesForInvoice[0], facts)
			? rulesForInvoice[0]
			: undefined;
	const usePrior =
		prior &&
		candidates.every((r) => r.categoryId === prior.categoryId) &&
		(!choices.length || choices.some((c) => c.id === prior.categoryId));
	const preference = fields.propertyId
		? matching(preferences, fields.supplier, pos.description, fields.propertyId)
		: undefined;
	const source = exact
		? { ...exact.item, ...readPolicy(exact.policy)?.allocation }
		: (preference ?? (usePrior ? prior : null));
	if (source) {
		Object.assign(pos, {
			description: pos.description || source.description,
			categoryId: source.categoryId,
			allocationKeyId: source.allocationKeyId,
			billingCircleId: source.billingCircleId ?? '',
			allocable: source.allocable
		});
		hints.push(
			preference && !exact
				? 'Kostenart und Verteilung aus deiner Zuordnungsregel vorgeschlagen.'
				: 'Kostenart und Verteilung aus einem früheren Beleg übernommen.'
		);
	} else if (choices.length === 1) {
		const category = await getCategoryForProperty(db, accountId, choices[0].id, fields.propertyId);
		if (category) {
			Object.assign(pos, {
				categoryId: category.id,
				allocationKeyId: category.allocationKeyId ?? '',
				billingCircleId: category.billingCircleId ?? '',
				allocable: category.allocable
			});
			hints.push('Kostenart aus der Leistungsbeschreibung vorgeschlagen.');
		}
	}
	const draft: Draft = { revision: crypto.randomUUID(), facts, fields, hints };
	return { draft, rule: exact };
}

export async function review(
	db: Database,
	accountId: string,
	fields: Fields,
	except: string,
	excludeItems: string[] = []
) {
	const key = invoiceKey(fields);
	const amount = parseCents(fields.total);
	const [booked, pending, previous] = await Promise.all([
		key
			? db
					.select({ id: documents.id, name: documents.name, item: documents.costItemId })
					.from(documents)
					.where(and(eq(documents.accountId, accountId), eq(documents.invoiceKey, key)))
			: [],
		key
			? db
					.select({ id: documents.id, draft: documents.receiptDraft })
					.from(documents)
					.where(and(eq(documents.accountId, accountId), isNotNull(documents.receiptDraft)))
			: [],
		history(db, accountId, fields.supplier)
	]);
	const duplicate = booked.find((row) => row.id !== except);
	const other = pending.find(
		(row) => row.id !== except && invoiceKey((JSON.parse(row.draft!) as Draft).fields) === key
	);
	const same = previous.filter(
		(r) => r.propertyId === fields.propertyId && !excludeItems.includes(r.id)
	);
	const similar = same.find(
		(r) =>
			r.amount === amount &&
			((fields.invoiceDate && r.invoiceDate === fields.invoiceDate) ||
				(r.periodStart === fields.periodStart && r.periodEnd === fields.periodEnd))
	);
	const prior = same.find((r) => r.categoryId === fields.positions[0].categoryId);
	const categories = new Set(fields.positions.map((p) => p.categoryId));
	const warnings: string[] = [];
	if (
		!similar &&
		same.some(
			(item) =>
				categories.has(item.categoryId) &&
				item.periodStart <= fields.periodEnd &&
				item.periodEnd >= fields.periodStart
		)
	)
		warnings.push(
			'Ein Beleg dieses Lieferanten und dieser Kostenart deckt bereits einen Teil des Zeitraums ab.'
		);
	if (fields.invoiceDate > today()) warnings.push('Das Rechnungsdatum liegt in der Zukunft.');
	if (other)
		warnings.push('Dieselbe Rechnungsnummer dieses Lieferanten ist noch einmal im Eingang.');
	if (similar)
		warnings.push(
			'Gleicher Lieferant und Betrag mit demselben Rechnungsdatum oder Zeitraum. Mögliche Dublette.'
		);
	if (
		prior &&
		prior.amount &&
		amount !== undefined &&
		Math.abs(amount - prior.amount) > Math.abs(prior.amount) * 0.2
	)
		warnings.push(
			`Der Betrag weicht um mehr als 20 % vom letzten Beleg dieser Kostenart ab (${formatCents(prior.amount)}).`
		);
	const payments =
		fields.positions.length === 1 &&
		fields.propertyId &&
		isIsoDate(fields.periodStart) &&
		isIsoDate(fields.periodEnd) &&
		(!fields.invoiceDate || isIsoDate(fields.invoiceDate))
			? (
					await paymentCandidates(db, accountId, {
						...fields,
						id: except,
						description: fields.positions[0].description
					})
				)
					.filter((p) => p.likely || p.amount === amount)
					.slice(0, 20)
			: [];
	return { duplicate, similarId: similar?.id, warnings, payments };
}
