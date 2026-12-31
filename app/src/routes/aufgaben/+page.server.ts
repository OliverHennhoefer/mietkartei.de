import { fail, redirect } from '@sveltejs/kit';
import { daysBetween, localMinute } from '#lib/dates.ts';
import { parseTask, type TaskFormErrors } from '#lib/forms/tasks.ts';
import { serviceProviderOptions } from '#lib/server/service-providers.ts';
import { deadlineRange } from '#lib/server/deadline-reminders.ts';
import { listDeadlines } from '#lib/server/deadlines.ts';
import { leaseLabel } from '#lib/server/leases.ts';
import { taskOverview } from '#lib/server/task-reminders.ts';
import { auditContext, requireUser } from '#lib/server/session.ts';
import {
	createTask,
	deleteTask,
	getTask,
	listTasks,
	setDone,
	taskExpenses,
	updateTask,
	type TaskError
} from '#lib/server/tasks.ts';
import { statementTasks } from '#lib/server/statement-review.ts';
import { taskTemplates } from '#lib/task-templates.ts';
import type { Actions, PageServerLoad } from './$types';

export type { FirstRun, Reminder } from '#lib/server/task-reminders.ts';

const linkErrors = {
	'unknown-property': 'Dieses Objekt gibt es nicht.',
	'unknown-lease': 'Diesen Mietvertrag gibt es nicht.',
	'unknown-service-provider': 'Diesen Dienstleister gibt es nicht.',
	'provider-required': 'Wähle für den erteilten Auftrag einen Dienstleister.',
	'unknown-equipment': 'Diese Aufgabe gehört zu einem Gerät. Behalte das zugehörige Objekt bei.',
	'before-installation': 'Die Wartung kann nicht vor dem Einbau liegen.',
	'unknown-expense':
		'Eine der Ausgaben gibt es nicht mehr, oder sie gehört inzwischen zu einer anderen Aufgabe.',
	missing: 'Diese Aufgabe gibt es nicht.'
};

/** The field a refusal of the server module belongs to. */
function refusal(reason: TaskError): TaskFormErrors {
	if (reason === 'before-installation') return { dueDate: linkErrors[reason] };
	if (reason === 'unknown-service-provider' || reason === 'provider-required')
		return { serviceProviderId: linkErrors[reason] };
	return { link: linkErrors[reason] };
}

export const load: PageServerLoad = async ({ locals, url, cookies }) => {
	const user = requireUser(locals);
	const { accountId } = user;
	// ?vorlage=<key> fills the create form from a template.
	const template = taskTemplates.find((entry) => entry.key === url.searchParams.get('vorlage'));
	// ?bearbeiten=<id> opens the task in the edit dialog.
	const editId = url.searchParams.get('bearbeiten');
	const editing = editId ? ((await getTask(locals.db, accountId, editId)) ?? null) : null;
	const minute = localMinute();
	const date = minute.slice(0, 10);
	const { months, to } = deadlineRange(url, cookies, date);
	const [
		deadlines,
		tasks,
		{ reminders, firstRun, properties, leases },
		serviceProviders,
		editingExpenses
	] = await Promise.all([
		listDeadlines(locals.db, accountId, { today: date, to, reminders: 'visible' }),
		listTasks(locals.db, accountId),
		taskOverview(locals.db, user, minute),
		serviceProviderOptions(locals.db, accountId),
		editing ? taskExpenses(locals.db, accountId, editing, date) : null
	]);

	return {
		today: date,
		months,
		reminders,
		firstRun,
		template: template
			? {
					key: template.key,
					title: template.title,
					category: template.category,
					repeatMonths: String(template.repeatMonths),
					note: template.note
				}
			: null,
		editing,
		// Keep all urgent dates, or the next date including ties. Even deliveries for the
		// same statement are distinct reminders, each with its own link and reminder date.
		upcoming: deadlines
			.filter(({ date: due }) => due === deadlines[0].date || daysBetween(date, due) <= 14)
			.map((deadline) =>
				deadline.kind === 'statement' && deadline.leaseId
					? { ...deadline, href: `${deadline.href}#zustellung-${deadline.leaseId}` }
					: deadline
			),
		editingExpenses,
		statementTasks: await statementTasks(
			locals.db,
			locals.user,
			url.searchParams.get('abrechnung')
		),
		open: tasks.open,
		done: tasks.done,
		// Archived properties only for the task in the edit dialog that is linked to one.
		properties: properties
			.filter((property) => !property.archivedAt || property.id === editing?.propertyId)
			.map((property) => ({ id: property.id, name: property.name })),
		leases: leases.map((lease) => ({
			id: lease.id,
			label: leaseLabel(lease),
			active: lease.active
		})),
		serviceProviders
	};
};

export const actions: Actions = {
	create: async ({ request, locals }) => {
		const result = parseTask(await request.formData());
		if (!result.ok) return fail(400, { errors: result.errors, values: result.values });
		const created = await createTask(locals.db, auditContext(locals), result.data);
		if (!created.ok) {
			return fail(400, { errors: refusal(created.reason), values: result.values });
		}
		return { created: result.data.title };
	},
	done: async ({ request, locals }) => {
		const form = await request.formData();
		const id = String(form.get('id') ?? '');
		const done = form.get('done') === 'true';
		if (!(await setDone(locals.db, auditContext(locals), id, done))) {
			return fail(404, { message: 'Diese Aufgabe gibt es nicht.' });
		}
		return { toggled: id };
	},
	update: async ({ request, locals }) => {
		const form = await request.formData();
		const id = String(form.get('id') ?? '');
		const result = parseTask(form);
		if (!result.ok) {
			return fail(400, { edit: true, errors: result.errors, values: result.values });
		}
		// The edit dialog lists the expenses that can be linked; the checked ones are linked.
		const expenseIds = form.has('expenses')
			? form.getAll('expenseId').map((value) => String(value))
			: undefined;
		const updated = await updateTask(locals.db, auditContext(locals), id, result.data, expenseIds);
		if (!updated.ok) {
			if (updated.reason === 'missing') return fail(404, { message: linkErrors.missing });
			if (updated.reason === 'unknown-expense') {
				return fail(400, {
					edit: true,
					message: linkErrors[updated.reason],
					values: result.values
				});
			}
			return fail(400, {
				edit: true,
				errors: refusal(updated.reason),
				values: result.values
			});
		}
		redirect(303, '/aufgaben');
	},
	delete: async ({ request, locals }) => {
		const form = await request.formData();
		const id = String(form.get('id') ?? '');
		if (!(await deleteTask(locals.db, auditContext(locals), id))) {
			return fail(404, { message: 'Diese Aufgabe gibt es nicht.' });
		}
		redirect(303, '/aufgaben');
	}
};
