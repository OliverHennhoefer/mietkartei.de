import { error, fail, redirect, type ActionFailure } from '@sveltejs/kit';
import { and, asc, desc, eq, gte, inArray, isNotNull, or } from 'drizzle-orm';
import type { DocumentLinkIds, DocumentLinkOptions } from '#lib/domain/documents.ts';
import { isHandoverSignatureCategory } from '#lib/domain/handover.ts';
import { leaseTenantName } from '#lib/domain/addressee.ts';
import { formatDate, today } from '#lib/dates.ts';
import { personName } from '#lib/format.ts';
import {
	documentErrorMessage,
	parseDocumentCategory,
	parseDocumentId,
	parseDocumentLinks,
	parseDocumentItems,
	parseDocumentUpload,
	parseExtractedPages,
	type DocumentUploadInput
} from '#lib/forms/documents.ts';
import type { FieldErrors } from '#lib/forms/fields.ts';
import type { Database } from '#lib/server/db/index.ts';
import { costItems, documents, expenses } from '#lib/server/db/schema.ts';
import { formatCents } from '#lib/money.ts';
import {
	deleteDocument,
	storeDocument,
	updateDocumentLinks,
	type Document,
	type DocumentLinks
} from '#lib/server/documents.ts';
import { leaseLabel, listLeases, listUnitsWithProperty } from '#lib/server/leases.ts';
import { listProperties } from '#lib/server/properties.ts';
import { auditContext } from '#lib/server/session.ts';
import { listTenants } from '#lib/server/tenants.ts';

// Shared by /dokumente and the lease's Dokumente tab: the rows a document can be linked to,
// the row a page sends to the browser, and the upload and delete actions.

/** What a page shows of a document; the storage key stays on the server. */
export type DocumentRow = DocumentLinkIds & {
	id: string;
	name: string;
	category: string | null;
	mimeType: string;
	size: number;
	createdAt: Date;
};

export function documentRow(document: Document): DocumentRow {
	return {
		id: document.id,
		name: document.name,
		category: document.category,
		mimeType: document.mimeType,
		size: document.size,
		createdAt: document.createdAt,
		propertyId: document.propertyId,
		unitId: document.unitId,
		leaseId: document.leaseId,
		tenantId: document.tenantId,
		costItemId: document.costItemId,
		costItemIds: document.costItemIds,
		expenseId: document.expenseId
	};
}

/**
 * The rows of the account a document can be linked to, as select options and for the link
 * texts of a list: one query per table (the leases take their fixed handful).
 */
export async function loadDocumentLinkOptions(
	db: Database,
	accountId: string
): Promise<DocumentLinkOptions> {
	const [propertyRows, unitRows, leaseRows, tenantRows, costItemRows, expenseRows] =
		await Promise.all([
			listProperties(db, accountId, { archived: true }),
			listUnitsWithProperty(db, accountId, { archived: true }),
			listLeases(db, accountId),
			listTenants(db, accountId, { archived: true }),
			db
				.select({
					id: costItems.id,
					description: costItems.description,
					propertyId: costItems.propertyId,
					start: costItems.periodStart,
					end: costItems.periodEnd,
					amount: costItems.amount
				})
				.from(costItems)
				.where(eq(costItems.accountId, accountId))
				.orderBy(asc(costItems.description), asc(costItems.createdAt)),
			db
				.select({
					id: expenses.id,
					date: expenses.date,
					description: expenses.description,
					amount: expenses.amount,
					bankTransactionId: expenses.bankTransactionId
				})
				.from(expenses)
				.where(
					and(
						eq(expenses.accountId, accountId),
						// The recent years to choose from, and the older ones a document already names,
						// so the page stays small however long the books go back.
						or(
							gte(expenses.date, `${Number(today().slice(0, 4)) - 2}-01-01`),
							inArray(
								expenses.id,
								db
									.select({ id: documents.expenseId })
									.from(documents)
									.where(and(eq(documents.accountId, accountId), isNotNull(documents.expenseId)))
							)
						)
					)
				)
				.orderBy(desc(expenses.date), desc(expenses.createdAt))
		]);
	const propertyNames = new Map(propertyRows.map((property) => [property.id, property.name]));
	return {
		properties: propertyRows.map((property) => ({ id: property.id, label: property.name })),
		units: unitRows.map(({ unit, property }) => ({
			id: unit.id,
			label: `${unit.name} · ${property.name}`,
			propertyId: property.id
		})),
		leases: leaseRows.map((lease) => {
			const names = leaseTenantName(lease.tenants);
			return { id: lease.id, label: names ? `${leaseLabel(lease)} · ${names}` : leaseLabel(lease) };
		}),
		tenants: tenantRows.map((tenant) => ({ id: tenant.id, label: personName(tenant) })),
		costItems: costItemRows.map((item) => ({
			id: item.id,
			label: `${item.description} · ${propertyNames.get(item.propertyId)} · ${formatDate(item.start)} – ${formatDate(item.end)} · ${formatCents(item.amount)}`
		})),
		expenses: expenseRows.map((expense) => {
			const year = expense.date.slice(0, 4);
			// One from a bank transaction is changed under Bank, so its year's list is the page.
			const edit = expense.bankTransactionId ? '' : `&bearbeiten=${expense.id}`;
			return {
				id: expense.id,
				label: `${formatDate(expense.date)} · ${expense.description} · ${formatCents(expense.amount)}`,
				href: `/auswertung/ausgaben?jahr=${year}${edit}`
			};
		})
	};
}

const itemError = 'Prüfe die Verknüpfungen. Alle Belege müssen zum selben Objekt gehören.';

type UploadFailure = ActionFailure<{
	errors: FieldErrors<DocumentUploadInput>;
	values: Record<string, string>;
}>;

/**
 * The upload action: parses the form, stores the file and answers with the stored name. Links
 * in `fixed` win over the form's (the lease tab fixes the lease and its property); a refusal
 * of the server module becomes a field error.
 */
export async function uploadDocument(
	locals: App.Locals,
	request: Request,
	fixed: DocumentLinks = {}
): Promise<UploadFailure | { uploaded: string }> {
	const context = auditContext(locals);
	const form = await request.formData();
	const result = parseDocumentUpload(form);
	if (!result.ok) return fail(400, { errors: result.errors, values: result.values });
	const { file, name, category, ...chosen } = result.data;
	if (isHandoverSignatureCategory(category)) {
		const values = Object.fromEntries(
			Object.entries({ name, category, ...chosen }).map(([key, value]) => [key, value ?? ''])
		);
		return fail(400, { errors: { category: documentErrorMessage('signature-locked') }, values });
	}
	const costItemIds = parseDocumentItems(form);
	if (!costItemIds) return fail(400, { errors: { file: 'Ungültige Belegauswahl.' }, values: {} });
	const extractedPages = parseExtractedPages(form);
	const stored = await storeDocument(locals.db, context, {
		name,
		category,
		mimeType: file.type,
		bytes: new Uint8Array(await file.arrayBuffer()),
		links: { ...chosen, costItemIds, ...fixed },
		extractedPages
	});
	if (stored.ok) return { uploaded: name };

	const message =
		costItemIds.length && stored.reason === 'unknown-link'
			? itemError
			: documentErrorMessage(stored.reason);
	const errors: FieldErrors<DocumentUploadInput> = {};
	if (stored.reason === 'unknown-link') {
		for (const key of ['propertyId', 'leaseId', 'tenantId'] as const) {
			if (chosen[key]) errors[key] = message;
		}
	}
	if (Object.keys(errors).length === 0) errors.file = message;
	const values = Object.fromEntries(
		Object.entries({ name, category, ...chosen }).map(([key, value]) => [key, value ?? ''])
	);
	return fail(400, { errors, values });
}

/** The delete action behind a ConfirmButton with a hidden `documentId`. */
/** Deletes the document named by the form, then goes `back` to the list it was opened from. */
export async function removeDocument(
	locals: App.Locals,
	request: Request,
	back: string
): Promise<never> {
	const context = auditContext(locals);
	const documentId = parseDocumentId(await request.formData());
	if (!documentId) error(400, 'Bitte gib an, welches Dokument gelöscht werden soll.');
	if (!(await deleteDocument(locals.db, context, documentId))) {
		error(404, 'Dieses Dokument gibt es nicht.');
	}
	redirect(303, back);
}

/**
 * The assign action of the document dialog on /dokumente: replaces what the document belongs to,
 * then goes `back` to the list without the dialog.
 */
export async function assignDocument(
	locals: App.Locals,
	request: Request,
	back: string
): Promise<ActionFailure<{ message: string }> | never> {
	const form = await request.formData();
	const documentId = parseDocumentId(form);
	if (!documentId) error(400, 'Bitte gib an, welches Dokument zugeordnet werden soll.');
	const costItemIds = parseDocumentItems(form);
	if (!costItemIds) return fail(400, { message: 'Ungültige Belegauswahl.' });
	const links = { ...parseDocumentLinks(form), costItemIds };
	const parsed = parseDocumentCategory(form);
	if (!parsed.ok) return fail(400, { message: parsed.message });
	if (isHandoverSignatureCategory(parsed.category)) {
		return fail(400, { message: documentErrorMessage('signature-locked') });
	}
	const originalLinks = form.get('originalLinks');
	const originalCategory = form.get('originalCategory');
	const result = await updateDocumentLinks(
		locals.db,
		auditContext(locals),
		documentId,
		links,
		parsed.category,
		typeof originalLinks === 'string' && typeof originalCategory === 'string'
			? { links: originalLinks, category: originalCategory || null }
			: undefined
	);
	if (!result.ok && result.reason === 'missing') error(404, 'Dieses Dokument gibt es nicht.');
	if (!result.ok && result.reason === 'stale')
		return fail(409, {
			message: 'Das Dokument wurde inzwischen geändert. Lade die Seite neu und prüfe die Zuordnung.'
		});
	if (!result.ok)
		return fail(400, {
			message:
				result.reason === 'unknown-link' && costItemIds.length
					? itemError
					: documentErrorMessage(
							result.reason === 'property-locked' ||
								result.reason === 'draft-locked' ||
								result.reason === 'signature-locked'
								? result.reason
								: 'unknown-link'
						)
		});
	redirect(303, back);
}
