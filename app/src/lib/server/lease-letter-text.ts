import { and, eq, notExists } from 'drizzle-orm';
import { letterText, type LetterTextResult } from '../domain/letters';
import { auditEntry, type AuditContext } from './audit';
import type { Database } from './db';
import { runBatch } from './db/batch';
import { accounts, depositSettlements, paymentReminders, rentChanges } from './db/schema';

export const staleLetter = {
	ok: false,
	message: 'Das Schreiben wurde inzwischen geändert. Bitte lade es erneut.'
} as const;

export async function saveLeaseLetterText(
	db: Database,
	context: AuditContext,
	table: typeof paymentReminders | typeof rentChanges | typeof depositSettlements,
	row: { id: string; leaseId: string; letterText: string | null },
	paragraphs: unknown,
	summary: string,
	expectedText?: string
): Promise<LetterTextResult | undefined> {
	if (row.letterText === null) return undefined;
	if (expectedText !== undefined && row.letterText !== expectedText) return staleLetter;
	const result = letterText(paragraphs, table === rentChanges ? 1 : 2);
	if (!result.ok || result.text === row.letterText) return result;

	const where = and(
		eq(table.accountId, context.accountId),
		eq(table.leaseId, row.leaseId),
		eq(table.id, row.id),
		eq(table.letterText, row.letterText)
	);
	const current = db.select({ id: table.id }).from(table).where(where);
	// As in leaseLedger, a duplicate primary key aborts the entire batch if another
	// request changed or deleted the letter between the read and the write.
	const guard = db.insert(accounts).select(
		db
			.select()
			.from(accounts)
			.where(and(eq(accounts.id, context.accountId), notExists(current)))
	);
	try {
		await runBatch(db, [
			guard,
			db.update(table).set({ letterText: result.text }).where(where),
			auditEntry(db, context, 'lease', row.leaseId, 'update', summary)
		]);
		return result;
	} catch (cause) {
		if (!(await current).length) {
			const [existing] = await db
				.select({ letterText: table.letterText })
				.from(table)
				.where(
					and(
						eq(table.accountId, context.accountId),
						eq(table.leaseId, row.leaseId),
						eq(table.id, row.id)
					)
				);
			if (!existing || existing.letterText === null) return undefined;
			return staleLetter;
		}
		throw cause;
	}
}
