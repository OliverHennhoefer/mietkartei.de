import { fail } from '@sveltejs/kit';
import { today } from '#lib/dates.ts';
import { deadlineRange, saveReminder } from '#lib/server/deadline-reminders.ts';
import { listBankSyncDeadlines, listDeadlines, occurrence } from '#lib/server/deadlines.ts';
import { auditContext, requireUser } from '#lib/server/session.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, cookies, url }) => {
	const user = requireUser(locals);
	const { accountId } = user;
	const date = today();
	const { months, to } = deadlineRange(url, cookies, date);
	const hidden = url.searchParams.has('ausgeblendet');
	const [rows, bankAlerts] = await Promise.all([
		listDeadlines(locals.db, accountId, { today: date, reminders: 'all' }),
		user.role === 'owner' && !hidden ? listBankSyncDeadlines(locals.db, accountId, date) : []
	]);
	return {
		today: date,
		months,
		hidden,
		hiddenCount: rows.filter((row) => row.hidden).length,
		bankAlerts,
		deadlines: rows
			.filter((row) => (hidden ? row.hidden : !row.hidden && (!to || row.date <= to)))
			.map((row) => ({ ...row, occurrence: occurrence(row) }))
	};
};

export const actions: Actions = {
	save: async ({ locals, request }) => {
		const message = await saveReminder(
			locals.db,
			auditContext(locals),
			await request.formData(),
			today()
		);
		if (message) return fail(400, { message });
		return { saved: true };
	}
};
