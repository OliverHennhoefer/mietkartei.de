import { and, eq } from 'drizzle-orm';
import type { Cookies } from '@sveltejs/kit';
import { addMonths, isIsoDate, type IsoDate } from '../dates';
import { auditEntry, type AuditContext } from './audit';
import type { Database } from './db';
import { runBatch } from './db/batch';
import { deadlineReminders } from './db/schema';
import { listDeadlines, occurrence } from './deadlines';

const cookie = 'deadline-range';

/** Only the two screen views share this preference. Mail and calendar keep their horizons. */
export function deadlineRange(url: URL, cookies: Cookies, today: IsoDate) {
	const requested = url.searchParams.get('zeitraum');
	const value = requested ?? cookies.get(cookie);
	const months = value && ['1', '3', '12', 'alle'].includes(value) ? value : '12';
	if (requested === months)
		cookies.set(cookie, months, {
			path: '/',
			sameSite: 'lax',
			httpOnly: true,
			secure: url.protocol === 'https:',
			maxAge: 365 * 86400
		});
	return { months, to: months === 'alle' ? undefined : addMonths(today, Number(months)) };
}

/** Resolve the submitted occurrence anew within this account. Never trust ids or a source date from the form. */
export async function saveReminder(
	db: Database,
	context: AuditContext,
	form: FormData,
	today: IsoDate
) {
	const key = String(form.get('occurrence') ?? '');
	const entries = await listDeadlines(db, context.accountId, { today, reminders: 'all' });
	const deadline = entries.find((row) => occurrence(row) === key);
	if (!deadline) return 'Diese Frist hat sich geändert. Bitte lade die Seite neu.';
	const original = deadline.originalDate ?? deadline.date;
	const remindOn = String(form.get('remindOn') ?? '').trim() || null;
	const note = String(form.get('note') ?? '').trim() || null;
	const hidden = form.has('hidden');
	if (remindOn && (!isIsoDate(remindOn) || remindOn <= original))
		return 'Wähle einen Termin nach der ursprünglichen Frist oder lass das Datum leer.';
	if (note && note.length > 500) return 'Die Notiz darf höchstens 500 Zeichen haben.';
	const { accountId } = context;
	const values = { remindOn, note, hidden };
	const clear = !remindOn && !note && !hidden;
	await runBatch(db, [
		clear
			? db
					.delete(deadlineReminders)
					.where(
						and(eq(deadlineReminders.accountId, accountId), eq(deadlineReminders.occurrence, key))
					)
			: db
					.insert(deadlineReminders)
					.values({
						accountId,
						propertyId: deadline.propertyId,
						leaseId: deadline.leaseId,
						occurrence: key,
						...values
					})
					.onConflictDoUpdate({
						target: [deadlineReminders.accountId, deadlineReminders.occurrence],
						set: values
					}),
		auditEntry(
			db,
			context,
			'deadline',
			key,
			'update',
			`${deadline.title} · Erinnerung ${hidden ? 'ausgeblendet' : clear ? 'zurückgesetzt' : 'geändert'}`
		)
	]);
	return undefined;
}
