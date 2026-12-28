import { leaseRecipient, printedIban } from './bank/rent-account';
import { giroCode, paymentPurpose } from '../domain/girocode';
import { and, desc, eq } from 'drizzle-orm';
import { formatDate, today, type IsoDate } from '../dates';
import {
	currentReminders,
	nextLevel,
	reminderLevelLabels,
	reminderRows,
	reminderText,
	type OpenItem
} from '../domain/reminders';
import { defaultInterest, type InterestResult } from '../domain/default-interest';
import {
	letterText as editedLetterText,
	type Letter,
	type LetterTextResult
} from '../domain/letters';
import { formatCents } from '../money';
import { addressLines, landlordAddress } from './accounts';
import { auditEntry, type AuditContext } from './audit';
import { currentBaseRates, type BaseRateState } from './base-rate';
import type { Database } from './db';
import { runBatch } from './db/batch';
import { payments, paymentReminders, rentCharges, type ReminderLevel } from './db/schema';
import { getLease } from './leases';
import { chargeLabel, ensureCharges, ledgerOpenItems, loadChargeLeases } from './ledger';
import { assertQuota } from './quotas';
import { reminderBankReview, type PendingPayment, type ReminderBankReview } from './reminder-bank';
import { recipientLines } from './rent-adjustments';

// Zahlungserinnerungen and Mahnungen of a lease: the open items on the day of the letter, the
// letters already sent and the PDF of each. A letter is stored with its items and text as
// written; deleting it only removes the record.

export type ReminderRow = typeof paymentReminders.$inferSelect;

/** The letters of a lease, newest first. */
async function listReminders(
	db: Database,
	accountId: string,
	leaseId: string
): Promise<ReminderRow[]> {
	return db
		.select()
		.from(paymentReminders)
		.where(and(eq(paymentReminders.accountId, accountId), eq(paymentReminders.leaseId, leaseId)))
		.orderBy(desc(paymentReminders.date), desc(paymentReminders.createdAt));
}

/** Every letter of the account by lease, newest first, for the overview of all arrears. */
export async function listRemindersByLease(
	db: Database,
	accountId: string
): Promise<Map<string, ReminderRow[]>> {
	const rows = await db
		.select()
		.from(paymentReminders)
		.where(eq(paymentReminders.accountId, accountId))
		.orderBy(desc(paymentReminders.date), desc(paymentReminders.createdAt));
	const byLease = new Map<string, ReminderRow[]>();
	for (const row of rows) {
		const group = byLease.get(row.leaseId);
		if (group) group.push(row);
		else byLease.set(row.leaseId, [row]);
	}
	return byLease;
}

/** Load the lease's charges and payments after syncing scheduled rent charges. */
async function loadLeaseLedger(db: Database, accountId: string, leaseId: string) {
	await ensureCharges(db, accountId, [leaseId]);
	const [chargeRows, paymentRows] = await Promise.all([
		db
			.select({
				id: rentCharges.id,
				referenceId: rentCharges.referenceId,
				reversesChargeId: rentCharges.reversesChargeId,
				kind: rentCharges.kind,
				period: rentCharges.period,
				note: rentCharges.note,
				dueDate: rentCharges.dueDate,
				amount: rentCharges.amount
			})
			.from(rentCharges)
			.where(and(eq(rentCharges.accountId, accountId), eq(rentCharges.leaseId, leaseId))),
		db
			.select({
				date: payments.date,
				amount: payments.amount,
				note: payments.note,
				rentPeriod: payments.rentPeriod
			})
			.from(payments)
			.where(and(eq(payments.accountId, accountId), eq(payments.leaseId, leaseId)))
	]);
	// Only an advance payment for a month outside the synced ledger needs the contract.
	const months = new Set(chargeRows.filter((row) => row.kind === 'rent').map((row) => row.period));
	const [lease] = paymentRows.some((row) => row.rentPeriod && !months.has(row.rentPeriod))
		? await loadChargeLeases(db, accountId, [leaseId])
		: [];
	return {
		lease,
		charges: chargeRows.map((row) => ({ ...row, label: chargeLabel(row) })),
		payments: paymentRows
	};
}

export type ReminderState = {
	/** What is open on `asOf`, oldest first. */
	items: OpenItem[];
	/** Possible unassigned incoming bank payments to review before writing another letter. */
	pendingPayments: PendingPayment[];
	overdue: number;
	/** Every letter of the lease, newest first. */
	reminders: ReminderRow[];
	/** The letters sent since the current Rückstand began, newest first. */
	current: ReminderRow[];
	/** The level the next letter should have. */
	suggestedLevel: ReminderLevel;
	/** Verzugszinsen on the open items by `asOf`. */
	interest: InterestResult;
	/** The Basiszinssatz the interest is computed with. */
	baseRates: Omit<BaseRateState, 'rates'> & { latest: { validFrom: IsoDate; rate: number } | null };
};

/** The open items of a lease on `asOf` with its letters and full bank review, for the Mietkonto tab. */
export async function reminderStateWithReview(
	db: Database,
	accountId: string,
	leaseId: string,
	asOf: IsoDate = today()
): Promise<{ state: ReminderState; bankReview: ReminderBankReview }> {
	const [ledger, reminders, baseRates] = await Promise.all([
		loadLeaseLedger(db, accountId, leaseId),
		listReminders(db, accountId, leaseId),
		currentBaseRates(db, asOf)
	]);
	const items = ledgerOpenItems(ledger.charges, ledger.payments, asOf, ledger.lease).items;
	const bankReview = await reminderBankReview(db, accountId, leaseId, items, asOf);
	const pendingPayments: PendingPayment[] =
		bankReview?.matches.map(({ id, bookingDate, amount, source }) => ({
			transactionId: id,
			bookingDate,
			amount,
			source
		})) ?? [];
	const current = currentReminders(reminders, items[0]?.dueDate ?? null);
	return {
		state: {
			items,
			pendingPayments,
			overdue: items.reduce((sum, item) => sum + item.open, 0),
			reminders,
			current,
			suggestedLevel: nextLevel(current),
			interest: defaultInterest(items, baseRates.rates, asOf),
			baseRates: {
				outdated: baseRates.outdated,
				error: baseRates.error,
				latest: baseRates.rates.at(-1) ?? null
			}
		},
		bankReview
	};
}

/** The open items of a lease on `asOf` with its letters, without sensitive bank details. */
export async function reminderState(
	db: Database,
	accountId: string,
	leaseId: string,
	asOf: IsoDate = today()
): Promise<ReminderState> {
	return (await reminderStateWithReview(db, accountId, leaseId, asOf)).state;
}

export type ReminderInput = { level: ReminderLevel; date: IsoDate; paymentDeadline: IsoDate };

export type ReminderResult =
	{ ok: true; id: string } | { ok: false; message: string; bankReview?: ReminderBankReview };

function reminderSummary(reminder: { level: ReminderLevel; date: IsoDate; amount: number }) {
	return `${reminderLevelLabels[reminder.level]} vom ${formatDate(reminder.date)} über ${formatCents(reminder.amount)}`;
}

/**
 * Writes a letter about what is overdue on its date. Refused when nothing is. Returns undefined
 * when the lease is not in the account.
 */
export async function createReminder(
	db: Database,
	context: AuditContext,
	leaseId: string,
	input: ReminderInput,
	review?: { key: string; reason: string },
	createdOn: IsoDate = today()
): Promise<ReminderResult | undefined> {
	const lease = await getLease(db, context.accountId, leaseId);
	if (!lease) return undefined;
	// The open items are those booked by the letter date; a later date would anticipate rent the
	// ledger does not hold yet.
	if (input.date > createdOn) {
		return { ok: false, message: 'Das Schreiben kann nicht in die Zukunft datiert werden.' };
	}
	if (input.paymentDeadline <= input.date) {
		return { ok: false, message: 'Die Zahlungsfrist muss nach dem Datum des Schreibens liegen.' };
	}
	const [ledger, reminders, recipient, baseRates] = await Promise.all([
		loadLeaseLedger(db, context.accountId, leaseId),
		listReminders(db, context.accountId, leaseId),
		leaseRecipient(db, context.accountId, lease),
		currentBaseRates(db, input.date)
	]);
	const items = ledgerOpenItems(ledger.charges, ledger.payments, input.date, ledger.lease).items;
	if (items.length === 0) {
		return {
			ok: false,
			message: `Am ${formatDate(input.date)} ist auf diesem Mietkonto nichts überfällig.`
		};
	}
	// A backdated letter must not demand money that has since arrived, even when new rent
	// has fallen due in the meantime.
	if (input.date < createdOn) {
		const stillOpen = ledgerOpenItems(ledger.charges, ledger.payments, createdOn, ledger.lease)
			.items.filter((item) => item.dueDate <= input.date)
			.reduce((sum, item) => sum + item.open, 0);
		const openOnDate = items.reduce((sum, item) => sum + item.open, 0);
		if (stillOpen < openOnDate) {
			return {
				ok: false,
				message:
					'Seit dem gewählten Datum hat sich der Rückstand verringert. Verwende das heutige Datum für das Schreiben.'
			};
		}
	}
	// Review again on submission, including the first letter and requests from the API.
	// Never carry an explanation over to a different set of payments.
	const bankReview = await reminderBankReview(db, context.accountId, leaseId, items, createdOn);
	const key = bankReview?.key ?? '';
	if (key !== (review?.key ?? '')) {
		return {
			ok: false,
			message:
				'Bitte prüfe die offenen Posten und die möglichen Zahlungseingänge im Mietkonto erneut.',
			bankReview
		};
	}
	const reason = review?.reason.trim() ?? '';
	let auditNote = '';
	if (bankReview?.matches.length) {
		if (!reason || reason.length > 240) {
			return {
				ok: false,
				message:
					'Ordne die Zahlung zu oder begründe in höchstens 240 Zeichen, warum du das Schreiben trotzdem erstellst.',
				bankReview
			};
		}
		auditNote = ` · Bankprüfung (${bankReview.matches.length} Treffer) – ${reason}`;
	}
	await assertQuota(db, context.accountId, 'paymentReminders');
	const amount = items.reduce((sum, item) => sum + item.open, 0);
	const [previous] = currentReminders(
		reminders.filter((reminder) => reminder.date <= input.date),
		items[0].dueDate
	);
	const letterText = reminderText({
		...input,
		unitName: lease.unit.name,
		tenants: lease.tenants,
		amount,
		previous: previous ?? null,
		iban: recipient.iban,
		bankName: recipient.bankName,
		// An unavailable half-year rate must not turn an estimate into a written demand.
		interest: baseRates.outdated ? 0 : defaultInterest(items, baseRates.rates, input.date).amount
	});
	const id = crypto.randomUUID();
	await runBatch(db, [
		db.insert(paymentReminders).values({
			id,
			accountId: context.accountId,
			leaseId,
			...input,
			amount,
			paymentIban: recipient.iban,
			paymentHolder: recipient.paymentHolder,
			items: reminderRows(items),
			letterText
		}),
		auditEntry(
			db,
			context,
			'lease',
			leaseId,
			'create',
			`${reminderSummary({ ...input, amount })} erstellt${auditNote}`
		)
	]);
	return { ok: true, id };
}

export async function deleteReminder(
	db: Database,
	context: AuditContext,
	leaseId: string,
	reminderId: string
): Promise<boolean> {
	const where = and(
		eq(paymentReminders.accountId, context.accountId),
		eq(paymentReminders.leaseId, leaseId),
		eq(paymentReminders.id, reminderId)
	);
	const [reminder] = await db.select().from(paymentReminders).where(where);
	if (!reminder) return false;
	await runBatch(db, [
		db.delete(paymentReminders).where(where),
		auditEntry(db, context, 'lease', leaseId, 'delete', `${reminderSummary(reminder)} gelöscht`)
	]);
	return true;
}

/**
 * Replaces the text of a letter with the paragraphs edited on its sheet. The salutation and the
 * paragraph that announces the table stay, so the table keeps its place. Undefined when the
 * letter is not the lease's.
 */
export async function updateReminderText(
	db: Database,
	context: AuditContext,
	leaseId: string,
	reminderId: string,
	paragraphs: unknown
): Promise<LetterTextResult | undefined> {
	const where = and(
		eq(paymentReminders.accountId, context.accountId),
		eq(paymentReminders.leaseId, leaseId),
		eq(paymentReminders.id, reminderId)
	);
	const [reminder] = await db.select().from(paymentReminders).where(where);
	if (!reminder) return undefined;
	const result = editedLetterText(paragraphs, 2);
	if (!result.ok || result.text === reminder.letterText) return result;
	await runBatch(db, [
		db.update(paymentReminders).set({ letterText: result.text }).where(where),
		auditEntry(
			db,
			context,
			'lease',
			leaseId,
			'update',
			`Text: ${reminderSummary(reminder)} geändert`
		)
	]);
	return result;
}

/** A stored letter as a Letter for renderLetter; undefined when it is not the lease's. */
export async function reminderLetter(
	db: Database,
	accountId: string,
	leaseId: string,
	reminderId: string
): Promise<{ letter: Letter; filename: string } | undefined> {
	const [reminder] = await db
		.select()
		.from(paymentReminders)
		.where(
			and(
				eq(paymentReminders.accountId, accountId),
				eq(paymentReminders.leaseId, leaseId),
				eq(paymentReminders.id, reminderId)
			)
		);
	if (!reminder) return undefined;
	const lease = await getLease(db, accountId, leaseId);
	if (!lease) return undefined;
	const landlord = await landlordAddress(db, accountId);

	const label = reminderLevelLabels[reminder.level];
	const date = formatDate(reminder.date);
	const code = giroCode({
		name: reminder.paymentHolder ?? landlord.name,
		iban: await printedIban(db, accountId, reminder),
		amount: reminder.amount,
		purpose: paymentPurpose(
			`Mietrückstand ${label} vom ${date}`,
			[lease.unit.name],
			lease.tenants.map((tenant) => tenant.lastName)
		)
	});
	// The table of open items follows the paragraph that announces it, the second one.
	const [salutation, intro, ...rest] = reminder.letterText.split('\n\n');
	const letter: Letter = {
		sender: addressLines(landlord),
		recipient: recipientLines(lease),
		date: landlord.city ? `${landlord.city}, ${date}` : date,
		subject: `${label} zum Mietkonto ${lease.unit.name}`,
		paragraphs: [],
		blocks: [
			{ paragraph: salutation },
			{ paragraph: intro },
			{
				table: {
					columns: [
						{ label: 'Fällig am', width: 0.18 },
						{ label: 'Buchung' },
						{ label: 'Offen', align: 'right', width: 0.2 }
					],
					rows: reminder.items,
					footer: ['', 'Summe', formatCents(reminder.amount)]
				}
			},
			...rest.map((paragraph) => ({ paragraph })),
			...(code ? [{ giroCode: code }] : [])
		],
		closing: ['Mit freundlichen Grüßen', '', landlord.name]
	};
	const names = lease.tenants.map((tenant) => tenant.lastName).join(', ') || lease.unit.name;
	return { letter, filename: `${label} ${names} ${date}.pdf` };
}
