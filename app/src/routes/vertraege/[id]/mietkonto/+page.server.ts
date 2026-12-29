import { leaseRecipient } from '#lib/server/bank/rent-account.ts';
import { error, fail, redirect } from '@sveltejs/kit';
import { firstOfMonth, lastOfMonth, monthOf, today } from '#lib/dates.ts';
import { MAX_INSTALMENTS } from '#lib/domain/instalments.ts';
import { parseAmount } from '#lib/money.ts';
import { recordAgreement } from '#lib/server/instalments.ts';
import { defaultPaymentDeadline } from '#lib/domain/reminders.ts';
import { total } from '#lib/domain/rents.ts';
import { ledgerRange, parseAdjustment, parsePayment } from '#lib/forms/ledger.ts';
import { stringValues } from '#lib/forms/fields.ts';
import { parseReminder } from '#lib/forms/reminders.ts';
import { landlordAddress } from '#lib/server/accounts.ts';
import {
	createPayment,
	deleteCharge,
	deletePayment,
	getEditableLine,
	lastPayment,
	listLedger,
	listLedgerLineDetails,
	postCharge,
	updateAdjustment,
	updatePayment,
	type LedgerLine
} from '#lib/server/ledger.ts';
import { createReminder, deleteReminder, reminderStateWithReview } from '#lib/server/reminders.ts';
import { auditContext, requireAccount, requireOwner } from '#lib/server/session.ts';
import type { Actions, PageServerLoad } from './$types';

// The Mietkonto tab of a lease: the ledger lines of the chosen months, a form to book a payment,
// one to post a correction and the Zahlungserinnerungen and Mahnungen with the form for the next. The lease comes from the layout, which answers 404 for a lease of
// another account; the actions run without it, so the ledger module checks the account and they
// only ever post to params.id.

export type LedgerRow = LedgerLine & {
	/** A manual payment or an adjustment: the landlord may delete it here. */
	deletable: boolean;
	/** A payment assigned from a bank transaction: undone under /bank, not here. */
	fromBank: boolean;
	/** The bank transaction of such a payment, for the link to it on /bank. */
	bankTransactionId: string | null;
	/** The column of the line, both without a sign: a charge or a refund is Soll, a payment or a credit Haben. */
	debit: number;
	credit: number;
};

/** Soll and Haben of a ledger line: a negative charge is a credit, a negative payment a refund. */
function sides(line: LedgerLine): { debit: number; credit: number } {
	const owed = line.kind === 'charge' ? line.amount : -line.amount;
	return owed >= 0 ? { debit: owed, credit: 0 } : { debit: 0, credit: -owed };
}

export const load: PageServerLoad = async ({ locals, parent, url }) => {
	const accountId = requireAccount(locals);
	const { lease } = await parent();
	const range = ledgerRange(url.searchParams);
	const from = firstOfMonth(range.from);
	const to = lastOfMonth(range.to);

	// One ledger read from `from` on, without an upper bound, so the balance is the lease's real
	// one; the lines after `to` are dropped here. listLedger syncs the rent charges first, so the
	// details are read after it.
	const ledger = await listLedger(locals.db, accountId, lease.id, { from });
	const currentDate = today();
	// ?bearbeiten=<id> opens a manual payment or adjustment in the edit dialog, ?schreiben=<id> a
	// reminder in its dialog.
	const editId = url.searchParams.get('bearbeiten');
	const [details, reminderOverview, recipient, landlord, latestPayment, editLine] =
		await Promise.all([
			listLedgerLineDetails(locals.db, accountId, lease.id),
			reminderStateWithReview(locals.db, accountId, lease.id, currentDate),
			leaseRecipient(locals.db, accountId, lease),
			landlordAddress(locals.db, accountId),
			lastPayment(locals.db, accountId, lease.id),
			editId ? getEditableLine(locals.db, accountId, lease.id, editId) : undefined
		]);
	const reminders = reminderOverview.state;
	const reminderId = url.searchParams.get('schreiben');

	const shown = ledger.lines.filter((line) => line.date <= to);
	const carried = ledger.balance - ledger.charged + ledger.paid;
	const rows: LedgerRow[] = shown.map((line) => {
		const detail = details[line.id];
		const fromBank = detail?.kind === 'payment' && detail.source === 'bank';
		const deletable =
			(detail?.kind === 'payment' && detail.source === 'manual') ||
			(detail?.kind === 'charge' && detail.chargeKind === 'adjustment');
		const bankTransactionId =
			detail?.kind === 'payment' && fromBank ? detail.bankTransactionId : null;
		return { ...line, deletable, fromBank, bankTransactionId, ...sides(line) };
	});
	const debit = rows.reduce((sum, row) => sum + row.debit, 0);
	const credit = rows.reduce((sum, row) => sum + row.credit, 0);

	return {
		editing: editLine ? { id: editId!, ...editLine } : null,
		reminder: reminders.reminders.find((reminder) => reminder.id === reminderId) ?? null,
		range,
		rows,
		debit,
		credit,
		/** The balance at the end of the months shown. */
		windowBalance: carried + debit - credit,
		/** The lease's balance over everything booked. */
		balance: ledger.balance,
		today: currentDate,
		paymentDefault: ledger.balance > 0 ? ledger.balance : total(lease.currentRent),
		lastPayment: latestPayment ?? null,
		reminders,
		instalments: reminderOverview.instalments,
		bankReview: reminderOverview.bankReview,
		paymentDeadlineDefault: defaultPaymentDeadline(currentDate),
		landlordComplete: landlord.complete,
		missingBank: !recipient.iban
	};
};

const bankPaymentMessage =
	'Diese Zahlung stammt aus einem Umsatz. Hebe die Zuordnung unter Bank beim Umsatz auf (Status „Zugeordnet“), dann verschwindet sie auch hier.';
const chargeMessage =
	'Nur Korrekturen lassen sich hier löschen. Mieten folgen aus dem Vertrag, Abrechnungen und CO₂-Erstattungen werden dort zurückgenommen, wo sie gebucht wurden.';

function idOf(form: FormData): string {
	const value = form.get('id');
	return typeof value === 'string' && value.length <= 64 ? value : '';
}

function refuseAgreement(agreementError: string, agreementValues?: Record<string, string>) {
	return fail(400, { agreementError, agreementValues });
}

export const actions: Actions = {
	agreement: async ({ request, locals, params }) => {
		const { amountInput } = requireOwner(locals);
		const form = await request.formData();
		const values = stringValues(form, { trim: true });
		for (const name of form.keys()) {
			const row = /^(?:date|amount)(\d+)$/.exec(name);
			if (row && (Number(row[1]) >= MAX_INSTALMENTS || form.getAll(name).length !== 1))
				return refuseAgreement(`Gib höchstens ${MAX_INSTALMENTS} eindeutige Raten an.`);
		}
		const terms = Array.from({ length: MAX_INSTALMENTS }, (_, i) => ({
			dueDate: values[`date${i}`] ?? '',
			value: values[`amount${i}`] ?? ''
		}))
			.filter((row) => row.dueDate || row.value)
			.map(({ dueDate, value }) => ({ dueDate, amount: parseAmount(value, amountInput) ?? 0 }));
		const agreementError = await recordAgreement(locals.db, auditContext(locals), params.id, {
			chargeId: values.chargeId,
			revision: values.revision,
			confirmed: values.confirmed === 'on',
			terms
		});
		return agreementError
			? refuseAgreement(agreementError, values)
			: { agreementSaved: 'Ratenvereinbarung erfasst.' };
	},
	endAgreement: async ({ request, locals, params }) => {
		requireOwner(locals);
		const values = stringValues(await request.formData());
		const agreementError = await recordAgreement(locals.db, auditContext(locals), params.id, {
			agreementId: values.agreementId,
			revision: values.revision,
			confirmed: values.confirmed === 'on'
		});
		return agreementError
			? refuseAgreement(agreementError)
			: { agreementSaved: 'Ratenvereinbarung beendet.' };
	},
	payment: async ({ request, locals, params }) => {
		const result = parsePayment(await request.formData());
		if (!result.ok) {
			return fail(400, { form: 'payment' as const, errors: result.errors, values: result.values });
		}
		const id = await createPayment(locals.db, auditContext(locals), {
			leaseId: params.id,
			date: result.data.date,
			amount: result.data.amount,
			source: 'manual',
			note: result.data.note
		});
		if (!id) error(404, 'Diesen Mietvertrag gibt es nicht.');
		return { booked: 'payment' as const };
	},

	adjustment: async ({ request, locals, params }) => {
		const result = parseAdjustment(await request.formData());
		if (!result.ok) {
			return fail(400, {
				form: 'adjustment' as const,
				errors: result.errors,
				values: result.values
			});
		}
		const id = await postCharge(locals.db, auditContext(locals), {
			leaseId: params.id,
			kind: 'adjustment',
			period: monthOf(result.data.date),
			dueDate: result.data.date,
			amount: result.data.amount,
			note: result.data.note
		});
		if (!id) error(404, 'Diesen Mietvertrag gibt es nicht.');
		return { booked: 'adjustment' as const };
	},

	update: async ({ request, locals, params }) => {
		const context = auditContext(locals);
		const form = await request.formData();
		const id = idOf(form);
		const line = await getEditableLine(locals.db, context.accountId, params.id, id);
		if (!line) return fail(400, { message: 'Diese Buchung gibt es nicht mehr.' });
		const result = line.kind === 'payment' ? parsePayment(form) : parseAdjustment(form);
		if (!result.ok) {
			return fail(400, { form: 'edit' as const, errors: result.errors, values: result.values });
		}
		const input = { ...result.data, note: result.data.note || null };
		// The line is one that can be changed: a manual payment or a correction.
		if (line.kind === 'payment') await updatePayment(locals.db, context, id, input);
		else await updateAdjustment(locals.db, context, id, input);
		redirect(303, `/vertraege/${params.id}/mietkonto`);
	},

	delete: async ({ request, locals, params }) => {
		const context = auditContext(locals);
		const id = idOf(await request.formData());
		const detail = (await listLedgerLineDetails(locals.db, context.accountId, params.id))[id];
		if (!detail) return fail(400, { message: 'Diese Buchung gibt es nicht mehr.' });
		if (detail.kind === 'payment') {
			const outcome = await deletePayment(locals.db, context, id);
			if (outcome === 'from-bank') return fail(400, { message: bankPaymentMessage });
			if (outcome === 'from-settlement') {
				return fail(400, {
					message:
						'Diese Verrechnung gehört zur Kautionsabrechnung. Lösche die Abrechnung im Tab Kaution.'
				});
			}
			if (outcome === 'missing') return fail(400, { message: 'Diese Zahlung gibt es nicht mehr.' });
		} else if (!(await deleteCharge(locals.db, context, id))) {
			return fail(400, { message: chargeMessage });
		}
		redirect(303, `/vertraege/${params.id}/mietkonto`);
	},

	reminder: async ({ request, locals, params }) => {
		const form = await request.formData();
		const result = parseReminder(form);
		if (!result.ok) {
			return fail(400, { form: 'reminder' as const, errors: result.errors, values: result.values });
		}
		const { reviewKey = '', reviewReason = '', revision } = stringValues(form);
		const created = await createReminder(locals.db, auditContext(locals), params.id, result.data, {
			key: reviewKey,
			revision,
			reason: reviewReason
		});
		if (!created) error(404, 'Diesen Mietvertrag gibt es nicht.');
		if (!created.ok) {
			// Only the form needs the new candidates (possibly for an earlier letter date).
			// The API forwards the refusal message and omits the form values.
			return fail(400, {
				form: 'reminderRefused' as const,
				message: created.message,
				values: { ...result.data, level: String(result.data.level), bankReview: created.bankReview }
			});
		}
		return { reminderId: created.id };
	},

	deleteReminder: async ({ request, locals, params }) => {
		const id = idOf(await request.formData());
		if (!(await deleteReminder(locals.db, auditContext(locals), params.id, id))) {
			return fail(400, { message: 'Dieses Schreiben gibt es nicht mehr.' });
		}
		redirect(303, `/vertraege/${params.id}/mietkonto`);
	}
};
