import { eq } from 'drizzle-orm';
import { receiptItems } from '#lib/server/db/schema.ts';
import { parseDocumentFilter } from '#lib/forms/documents.ts';
import { countUnassignedDocuments, listDocuments } from '#lib/server/documents.ts';
import { requireAccount } from '#lib/server/session.ts';
import {
	assignDocument,
	documentRow,
	loadDocumentLinkOptions,
	removeDocument,
	uploadDocument
} from './helpers.server';
import type { Actions, PageServerLoad } from './$types';

// All documents of the account, narrowed by the link query parameters or to the inbox of
// documents linked to nothing yet (?unassigned=1), with the upload form.
export const load: PageServerLoad = async ({ locals, url }) => {
	const accountId = requireAccount(locals);
	const filter = parseDocumentFilter(url.searchParams);
	const [rows, options, unassigned, splitRows] = await Promise.all([
		listDocuments(locals.db, accountId, filter),
		loadDocumentLinkOptions(locals.db, accountId),
		countUnassignedDocuments(locals.db, accountId),
		locals.db
			.select({ id: receiptItems.documentId, item: receiptItems.costItemId })
			.from(receiptItems)
			.where(eq(receiptItems.accountId, accountId))
	]);
	const split = new Map<string, string[]>();
	for (const row of splitRows) split.set(row.id, [...(split.get(row.id) ?? []), row.item]);
	return {
		documents: rows.map((row) => ({
			...documentRow(row),
			draft: !!row.receiptDraft,
			positions: split.get(row.id)
		})),
		options,
		unassigned,
		filter,
		filtered: Object.keys(filter).length > 0
	};
};

export const actions: Actions = {
	upload: ({ locals, request }) => uploadDocument(locals, request),
	assign: ({ locals, request, url }) => {
		// Back to the list as it was filtered, without the dialog.
		const query = new URLSearchParams(url.search);
		query.delete('bearbeiten');
		for (const name of [...query.keys()]) if (name.startsWith('/')) query.delete(name);
		const search = query.toString();
		return assignDocument(locals, request, `/dokumente${search ? `?${search}` : ''}`);
	},
	delete: ({ locals, request }) => removeDocument(locals, request, '/dokumente')
};
