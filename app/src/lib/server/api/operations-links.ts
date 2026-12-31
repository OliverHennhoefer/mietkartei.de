import { deleteDocument } from '../documents';
import {
	getCostItem,
	costItemPayments,
	paymentCandidates,
	unlinkPayment
} from '../operating-costs';
import { taskOverview } from '../task-reminders';
import { getTask, setTaskExpenses, taskExpenses } from '../tasks';
import { auditContextOf } from './audit';
import { ApiError } from './errors';
import { id } from './fields';
import { schema, type InputObject } from './input';
import type { Operation } from './operations';

const AMOUNTS = 'Amounts are integer euro cents; dates are YYYY-MM-DD.';

function notFound(what: string): never {
	throw new ApiError(404, 'not_found', `${what} not found.`);
}

export const linkOperations: Operation[] = [
	{
		name: 'get_task',
		description: `Returns one task (Aufgabe) with its Dienstleister, costs and linked expenses. Include candidates for up to 100 unassigned maintenance expenses suggested on the task page. Use set_task_expenses to replace links. ${AMOUNTS}`,
		method: 'GET',
		path: '/tasks/{id}',
		scope: 'read',
		readOnly: true,
		input: schema(
			{
				id: id('task'),
				includeCandidates: {
					type: 'boolean',
					description: 'Include suggestions for new expense links.'
				}
			},
			['id']
		),
		async run({ db, caller }, input) {
			const { accountId } = caller.user;
			const task = await getTask(db, accountId, String(input.id));
			if (!task) notFound('Task');
			const { linked, candidates } = await taskExpenses(db, accountId, task);
			return { ...task, expenses: linked, ...(input.includeCandidates ? { candidates } : {}) };
		}
	},
	{
		name: 'list_task_reminders',
		description: `Lists automatic reminders (Erinnerungen auf der Aufgabenseite) for receipts, arrears, open bank transactions, vacancy, lettings, the tenant portal and appointments. Bank import reminders are owner-only. These go away when the issue is resolved and cannot be ticked off with complete_task. See also list_tasks and list_deadlines. ${AMOUNTS}`,
		method: 'GET',
		path: '/task-reminders',
		scope: 'read',
		readOnly: true,
		input: schema(),
		async run({ db, caller }) {
			const { reminders } = await taskOverview(db, caller.user);
			// Match list_bank_accounts: only the owner sees account names and IDs through the API.
			return reminders.filter((row) => row.kind !== 'bank_import' || caller.user.role === 'owner');
		}
	},
	{
		name: 'set_task_expenses',
		description: `Replaces all expense links of a task (Aufgabe). First read get_task and include every expense to keep. Pass [] to remove all links. An expense without its own Dienstleister takes the task's. No expense is deleted. ${AMOUNTS}`,
		method: 'POST',
		path: '/tasks/{id}/expenses',
		scope: 'write',
		readOnly: false,
		destructive: true,
		input: schema(
			{
				id: id('task'),
				expenses: {
					type: 'array',
					description: 'All expenses to link. Each must be free or already linked to this task.',
					items: schema({ id: id('expense') }, ['id'])
				}
			},
			['id', 'expenses']
		),
		async run({ db, caller }, input) {
			const ids = (input.expenses as InputObject[]).map((row) => String(row.id));
			const outcome = await setTaskExpenses(db, auditContextOf(caller), String(input.id), ids);
			if (outcome === 'missing') notFound('Task');
			if (outcome === 'unknown-expense')
				throw new ApiError(
					400,
					'invalid_input',
					'Each expense must exist and must not belong to another task.'
				);
			return { id: input.id, expenses: outcome };
		}
	},
	{
		name: 'get_cost_item_payments',
		description: `Shows which expenses (Ausgaben) paid a cost item (Beleg) and how much is still open. Optionally suggests candidates. Use link_expenses_to_cost_item to add payments or unlink_expense_from_cost_item to remove one link. ${AMOUNTS}`,
		method: 'GET',
		path: '/cost-items/{id}/payments',
		scope: 'read',
		readOnly: true,
		input: schema(
			{
				id: id('cost item'),
				includeCandidates: {
					type: 'boolean',
					description: 'Include unlinked payment candidates of the property, likely matches first.'
				}
			},
			['id']
		),
		async run({ db, caller }, input) {
			const { accountId } = caller.user;
			const item = await getCostItem(db, accountId, String(input.id));
			if (!item) notFound('Cost item');
			const paid = await costItemPayments(db, accountId, item);
			return input.includeCandidates
				? { ...paid, candidates: await paymentCandidates(db, accountId, item) }
				: paid;
		}
	},
	{
		name: 'unlink_expense_from_cost_item',
		description: `Removes one expense from the payments of a cost item (Beleg). Keeps the expense, the cost item and their documents. Returns the remaining payments and open amount. ${AMOUNTS}`,
		method: 'POST',
		path: '/cost-items/{id}/payments/{expenseId}/unlink',
		scope: 'write',
		readOnly: false,
		destructive: true,
		input: schema({ id: id('cost item'), expenseId: id('linked expense') }, ['id', 'expenseId']),
		async run({ db, caller }, input) {
			const { accountId } = caller.user;
			const item = await getCostItem(db, accountId, String(input.id));
			if (!item) notFound('Cost item');
			if (
				(await unlinkPayment(db, auditContextOf(caller), item.id, String(input.expenseId))) !==
				'unlinked'
			)
				notFound('Linked expense');
			return costItemPayments(db, accountId, item);
		}
	},
	{
		name: 'delete_document',
		description:
			'Deletes a document and its shares and links as on the Documents page. The linked lease, expense or cost item itself remains. For changing links use assign_document.',
		method: 'POST',
		path: '/documents/{id}/delete',
		scope: 'write',
		readOnly: false,
		destructive: true,
		input: schema({ id: id('document') }, ['id']),
		async run({ db, caller }, input) {
			if (!(await deleteDocument(db, auditContextOf(caller), String(input.id))))
				notFound('Document');
			return { ok: true, id: input.id };
		}
	}
];
