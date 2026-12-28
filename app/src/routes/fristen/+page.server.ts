import { fail } from '@sveltejs/kit';
import { today } from '#lib/dates.ts';
import { deadlineRange, saveReminder } from '#lib/server/deadline-reminders.ts';
import { listDeadlines, occurrence } from '#lib/server/deadlines.ts';
import { auditContext, requireAccount } from '#lib/server/session.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, cookies, url }) => {
	const accountId = requireAccount(locals);
	const date = today();
	const { months, to } = deadlineRange(url, cookies, date);
	const rows = await listDeadlines(locals.db, accountId, { today: date, reminders: 'all' });
	const hidden = url.searchParams.has('ausgeblendet');
	return {
		today: date,
		months,
		hidden,
		hiddenCount: rows.filter((row) => row.hidden).length,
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
