import { and, desc, eq, isNotNull } from 'drizzle-orm';
import { isIsoDate, today } from '#lib/dates.ts';
import { type Facts } from '#lib/domain/invoice.ts';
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
import { costItems, documents } from '#lib/server/db/schema.ts';
import {
	getCategoryForProperty,
	listCategories,
	paymentCandidates
} from '#lib/server/operating-costs.ts';
import { listProperties } from '#lib/server/properties.ts';

function atAddress(street: string, postalCode: string, address: string) {
	return (
		normalize(street + ' ' + postalCode) === normalize(address) &&
		!!street.trim() &&
		!!postalCode.trim()
	);
}

export async function history(db: Database, accountId: string, supplier: string) {
	const key = normalize(supplier);
	if (!key) return [];
	const rows = await db
		.select({
			id: costItems.id,
			propertyId: costItems.propertyId,
			categoryId: costItems.categoryId,
			allocationKeyId: costItems.allocationKeyId,
			billingCircleId: costItems.billingCircleId,
			description: costItems.description,
			supplier: costItems.supplier,
			invoiceDate: costItems.invoiceDate,
			periodStart: costItems.periodStart,
			periodEnd: costItems.periodEnd,
			amount: costItems.amount,
			allocable: costItems.allocable
		})
		.from(costItems)
		.where(and(eq(costItems.accountId, accountId), isNotNull(costItems.supplier)))
		.orderBy(desc(costItems.periodEnd), desc(costItems.createdAt));
	return rows.filter((row) => normalize(row.supplier ?? '') === key);
}

export async function suggest(db: Database, accountId: string, facts: Facts): Promise<Draft> {
	const fields = initialFields(facts);
	const hints: string[] = [];
	const [objects, categories, previous] = await Promise.all([
		listProperties(db, accountId),
		listCategories(db, accountId),
		history(db, accountId, facts.supplier)
	]);
	const location = objects.filter(
		(p) =>
			atAddress(p.street, p.postalCode, facts.address) ||
			normalize(p.street) === normalize(facts.address)
	);
	const known = objects.filter((p) => previous.some((row) => row.propertyId === p.id));
	if (location.length === 1) {
		fields.propertyId = location[0].id;
		hints.push('Objekt anhand des Leistungsorts erkannt.');
	} else if (!facts.address && known.length === 1) {
		fields.propertyId = known[0].id;
		hints.push('Bisheriges Objekt des Lieferanten vorgeschlagen.');
	} else if (!facts.address && objects.length === 1) {
		fields.propertyId = objects[0].id;
		hints.push('Einziges aktives Objekt vorausgewählt.');
	} else if (facts.address || known.length > 1) {
		hints.push('Objekt nicht eindeutig. Bitte auswählen.');
	}

	const same = previous.filter((r) => r.propertyId === fields.propertyId);
	const matchingDescriptions = same.filter(
		(r) => normalize(r.description) === normalize(facts.description)
	);
	const candidates = matchingDescriptions.length ? matchingDescriptions : same;
	const kind = suggestedCategory(facts.description);
	const choices = categories.filter((c) => c.betrkvItem === kind);
	const prior = candidates[0];
	const usePrior =
		prior &&
		candidates.every((r) => r.categoryId === prior.categoryId) &&
		(!choices.length || choices.some((c) => c.id === prior.categoryId));

	if (usePrior) {
		fields.description = fields.description || prior.description;
		fields.categoryId = prior.categoryId;
		fields.allocationKeyId = prior.allocationKeyId;
		fields.billingCircleId = prior.billingCircleId ?? '';
		fields.allocable = prior.allocable;
		hints.push('Kostenart und Verteilung aus einem früheren Beleg übernommen.');
	} else if (choices.length === 1) {
		// Apply property-specific defaults (including billingCircleId) via getCategoryForProperty.
		const category = await getCategoryForProperty(db, accountId, choices[0].id, fields.propertyId);
		if (category) {
			fields.categoryId = category.id;
			fields.allocationKeyId = category.allocationKeyId ?? '';
			fields.billingCircleId = category.billingCircleId ?? '';
			fields.allocable = category.allocable;
			hints.push('Kostenart aus der Leistungsbeschreibung vorgeschlagen.');
		}
	}
	return { revision: crypto.randomUUID(), facts, fields, hints };
}

export async function review(db: Database, accountId: string, fields: Fields, except: string) {
	const key = invoiceKey(fields);
	const amount = parseCents(fields.total);
	const [booked, pending, previous] = await Promise.all([
		key
			? db
					.select({ id: documents.id, name: documents.name, item: documents.costItemId })
					.from(documents)
					.where(
						and(
							eq(documents.accountId, accountId),
							eq(documents.invoiceKey, key),
							isNotNull(documents.costItemId)
						)
					)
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
	const same = previous.filter((r) => r.propertyId === fields.propertyId);
	const similar = same.find(
		(r) =>
			r.amount === amount &&
			((fields.invoiceDate && r.invoiceDate === fields.invoiceDate) ||
				(r.periodStart === fields.periodStart && r.periodEnd === fields.periodEnd))
	);
	const prior = same.find((r) => r.categoryId === fields.categoryId);
	const warnings: string[] = [];
	if (
		!similar &&
		fields.categoryId &&
		fields.periodStart &&
		fields.periodEnd &&
		same.some(
			(item) =>
				item.categoryId === fields.categoryId &&
				item.periodStart <= fields.periodEnd &&
				item.periodEnd >= fields.periodStart
		)
	) {
		warnings.push(
			'Ein Beleg dieses Lieferanten und dieser Kostenart deckt bereits einen Teil des Zeitraums ab.'
		);
	}
	if (fields.invoiceDate && fields.invoiceDate > today()) {
		warnings.push('Das Rechnungsdatum liegt in der Zukunft.');
	}
	if (other) {
		warnings.push('Dieselbe Rechnungsnummer dieses Lieferanten ist noch einmal im Eingang.');
	}
	if (similar) {
		warnings.push(
			'Gleicher Lieferant und Betrag mit demselben Rechnungsdatum oder Zeitraum. Mögliche Dublette.'
		);
	}
	if (
		prior &&
		prior.amount &&
		amount !== undefined &&
		Math.abs(amount - prior.amount) > Math.abs(prior.amount) * 0.2
	) {
		warnings.push(
			`Der Betrag weicht um mehr als 20 % vom letzten Beleg dieser Kostenart ab (${formatCents(prior.amount)}).`
		);
	}
	const payments =
		fields.propertyId &&
		isIsoDate(fields.periodStart) &&
		isIsoDate(fields.periodEnd) &&
		(!fields.invoiceDate || isIsoDate(fields.invoiceDate))
			? (
					await paymentCandidates(db, accountId, {
						id: except,
						propertyId: fields.propertyId,
						periodStart: fields.periodStart,
						periodEnd: fields.periodEnd,
						invoiceDate: fields.invoiceDate || null,
						supplier: fields.supplier || null,
						description: fields.description
					})
				)
					.filter((p) => p.likely || p.amount === amount)
					.slice(0, 20)
			: [];
	// A correction can change the risk even when the warning text stays the same.
	const confirmation = warnings.length
		? JSON.stringify([
				except,
				fields.supplier,
				fields.number,
				fields.invoiceDate,
				fields.periodStart,
				fields.periodEnd,
				fields.total,
				fields.propertyId,
				fields.categoryId,
				warnings
			])
		: '';
	return { duplicate, similarId: similar?.id, warnings, confirmation, payments };
}
