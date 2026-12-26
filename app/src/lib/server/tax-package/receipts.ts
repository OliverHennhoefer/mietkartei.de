import { and, asc, eq, gte, inArray, lte, or } from 'drizzle-orm';
import type { BankBooking } from '../bank/datev';
import type { Database } from '../db';
import { chunk } from '../db/batch';
import { documents, expenses } from '../db/schema';
import { listExpenses, type ExpenseRow } from '../expenses';
import { accountPrefix, getStorage, hasStoredObject, type Storage } from '../storage';

export type Receipt = {
	name: string;
	expenseId: string | null;
	key: string;
	filename: string;
	missing: boolean;
	/** Assigned only to an original referenced from the EXTF. */
	guid?: string;
};

export type JournalEntry = {
	expense: ExpenseRow;
	files: Receipt[];
	booking?: BankBooking;
	line?: number;
};

const datevTypes = new Map([
	['application/pdf', 'pdf'],
	['image/jpeg', 'jpg'],
	['image/png', 'png']
]);

// A stable UUID per original, including documents with an API-supplied, non-UUID id. Repeated
// exports and instalments use the same Beleglink, even when the file is renamed.
async function receiptGuid(accountId: string, documentId: string): Promise<string> {
	const key = new TextEncoder().encode(`mietkartei/DATEV/${accountId}/${documentId}`);
	const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', key)).subarray(0, 16);
	bytes[6] = (bytes[6] & 15) | 0x80;
	bytes[8] = (bytes[8] & 63) | 0x80;
	const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
	return [
		hex.slice(0, 8),
		hex.slice(8, 12),
		hex.slice(12, 16),
		hex.slice(16, 20),
		hex.slice(20)
	].join('-');
}

/**
 * One journal entry per expense, including manual entries and refunds. Only its own attachments
 * and those of the cost item it pays belong here. The payment date determines the tax year.
 */
export async function expenseJournal(
	db: Database,
	accountId: string,
	range: { from: string; to: string },
	bookings: BankBooking[],
	storage?: Storage
) {
	const period = and(
		eq(expenses.accountId, accountId),
		gte(expenses.date, range.from),
		lte(expenses.date, range.to)
	);
	const [rows, files] = await Promise.all([
		listExpenses(db, accountId, range),
		db
			.select({
				id: documents.id,
				name: documents.name,
				mimeType: documents.mimeType,
				key: documents.storageKey,
				expenseId: documents.expenseId,
				costItemId: documents.costItemId
			})
			.from(documents)
			.where(
				and(
					eq(documents.accountId, accountId),
					or(
						inArray(
							documents.expenseId,
							db.select({ id: expenses.id }).from(expenses).where(period)
						),
						inArray(
							documents.costItemId,
							db.select({ id: expenses.costItemId }).from(expenses).where(period)
						)
					)
				)
			)
			.orderBy(asc(documents.id))
	]);
	const byExpense = new Map<string, Receipt[]>();
	const byItem = new Map<string, Receipt[]>();
	const receipts: Receipt[] = [];
	const eligible = new Map<Receipt, string>();
	// Bound simultaneous storage requests on Workers. Check metadata only, in small batches,
	// so a large review does not wait for each R2 request in turn.
	const available = new Set<string>();
	const prefix = accountPrefix(accountId);
	for (const group of chunk(files, 5)) {
		const store = (storage ??= await getStorage());
		await Promise.all(
			group.map(async ({ key }) => {
				const name = key.slice(prefix.length);
				if (!key.startsWith(prefix) || !name || /[/\\]/.test(name) || name === '..') return;
				if (await hasStoredObject(store, key)) available.add(key);
			})
		);
	}
	for (const [index, file] of files.entries()) {
		const missing = !available.has(file.key);
		const type = datevTypes.get(file.mimeType);
		// Generated paths are unique and safe in XML, even for identical or malicious upload names.
		const extension =
			type ?? file.name.match(/\.(txt|csv|xml|tiff?|webp|gif|heic|docx?|xlsx?)$/i)?.[1] ?? 'bin';
		const filename = `Beleg_${String(index + 1).padStart(4, '0')}.${extension}`;
		const receipt = {
			name: file.name,
			expenseId: file.expenseId,
			key: file.key,
			filename,
			missing
		};
		if (!missing) {
			receipts.push(receipt);
			if (type) eligible.set(receipt, file.id);
		}
		if (file.expenseId)
			byExpense.set(file.expenseId, [...(byExpense.get(file.expenseId) ?? []), receipt]);
		if (file.costItemId)
			byItem.set(file.costItemId, [...(byItem.get(file.costItemId) ?? []), receipt]);
	}
	const byId = new Map<string, { booking: BankBooking; line: number }>();
	bookings.forEach((booking, index) => {
		if (booking.expenseId) byId.set(booking.expenseId, { booking, line: index + 3 });
	});
	const journal: JournalEntry[] = [];
	for (const expense of rows.reverse()) {
		const files = [
			...new Set([
				...(byExpense.get(expense.id) ?? []),
				...(expense.costItemId ? (byItem.get(expense.costItemId) ?? []) : [])
			])
		];
		const part = byId.get(expense.id);
		const target = part?.booking.bankTransactionId === expense.bankTransactionId ? part : undefined;
		// DATEV allows one link per booking. Never pick an arbitrary file or duplicate the amount.
		const id = files.length === 1 && eligible.get(files[0]);
		if (target && id) {
			files[0].guid ??= await receiptGuid(accountId, id);
			target.booking.receiptGuid = files[0].guid;
		}
		journal.push({ expense, files, ...target });
	}
	return { journal, receipts };
}

/** Only generated names, UUIDs, dates and the numeric year enter the XML. */
export function datevManifest(receipts: Receipt[], year: number, createdAt: Date): string {
	const ns = 'http://xml.datev.de/bedi/tps/document/v05.0';
	return [
		'<?xml version="1.0" encoding="UTF-8"?>',
		`<archive xmlns="${ns}" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="${ns} document_v050.xsd" version="5.0" generatingSystem="mietkartei">`,
		`<header><date>${createdAt.toISOString().slice(0, 19)}</date><description>mietkartei ${year}</description></header>`,
		'<content>',
		...receipts.map(
			(file) =>
				`<document processID="1" guid="${file.guid}" type="1"><extension xsi:type="File" name="${file.filename}"/></document>`
		),
		'</content>',
		'</archive>'
	].join('\n');
}
