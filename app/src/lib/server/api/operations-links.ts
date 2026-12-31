import { today } from '../../dates';
import { parseCostItemPayment } from '../../forms/operating-costs';
import { isConflictError } from '../db/errors';
import { saveReminder } from '../deadline-reminders';
import { listDeadlines, occurrence } from '../deadlines';
import { deleteDocument, getDocument } from '../documents';
import {
	getCostItem,
	costItemPayments,
	paymentCandidates,
	recordPayment,
	unlinkPayment
} from '../operating-costs';
import { taskOverview } from '../task-reminders';
import { getTask, setTaskExpenses, taskExpenses } from '../tasks';
import { auditContextOf } from './audit';
import { ApiError } from './errors';
import { date, flag, id, integer, MAX_CENTS, text } from './fields';
import { centsText } from './page-operation';
import { schema, type InputObject } from './input';
import type { Operation } from './operations';

const AMOUNTS = 'Amounts are integer euro cents; dates are YYYY-MM-DD.';

function notFound(what: string): never {
	throw new ApiError(404, 'not_found', `${what} not found.`);
}

export const linkOperations: Operation[] = [
	{
		name: 'list_deadline_reminders',
		description:
			'Lists deadline reminders (Fristerinnerungen) including hidden and postponed occurrences. originalDate is the unchanged source date. Use the exact occurrence with save_deadline_reminder. For underlying deadlines use list_deadlines.',
		path: '/deadline-reminders',
		method: 'GET',
		scope: 'read',
		readOnly: true,
		input: schema({ hidden: flag('Filter by visibility. Omit for all reminders.') }),
		async run({ db, caller }, input) {
			const rows = await listDeadlines(db, caller.user.accountId, { reminders: 'all' });
			return rows
				.filter((row) => input.hidden === undefined || Boolean(row.hidden) === input.hidden)
				.map((row) => ({
					occurrence: occurrence(row),
					kind: row.kind,
					title: row.title,
					detail: row.detail,
					leaseId: row.leaseId,
					propertyId: row.propertyId,
					originalDate: row.originalDate ?? row.date,
					remindOn: row.originalDate ? row.date : null,
					hidden: Boolean(row.hidden),
					note: row.note ?? null
				}));
		}
	},
	{
		name: 'save_deadline_reminder',
		description:
			'Replaces the reminder (Fristerinnerung) for one occurrence from list_deadline_reminders. Omitted note and remindOn are cleared. To reset, pass hidden=false without either. The underlying deadline remains unchanged.',
		path: '/deadline-reminders',
		method: 'POST',
		scope: 'write',
		readOnly: false,
		destructive: true,
		input: schema(
			{
				occurrence: text('Exact occurrence from list_deadline_reminders.', 2048),
				hidden: flag('Hide this reminder.'),
				remindOn: date('New reminder day after originalDate.'),
				note: text('Reminder note.', 500)
			},
			['occurrence', 'hidden']
		),
		async run({ db, caller }, input) {
			const form = new FormData();
			form.set('occurrence', String(input.occurrence));
			if (input.hidden) form.set('hidden', 'on');
			if (input.remindOn) form.set('remindOn', String(input.remindOn));
			if (input.note) form.set('note', String(input.note));
			const message = await saveReminder(db, auditContextOf(caller), form, today());
			if (message) throw new ApiError(400, 'invalid_input', message);
			return { ok: true };
		}
	},
	{
		name: 'record_cost_item_payment',
		description:
			'Records a new manual payment for a cost item (Beleg) as a linked expense. First check get_cost_item_payments. Link existing expenses and bank payments instead. Use a fresh requestId for each payment and repeat the same requestId on retries. Returns expenseId, payments and open amount in cents.',
		path: '/cost-items/{id}/payments/record',
		method: 'POST',
		scope: 'write',
		readOnly: false,
		input: schema(
			{
				id: id('cost item'),
				date: date('Day of payment.'),
				amount: integer('Paid amount in euro cents.', 1, MAX_CENTS),
				requestId: {
					type: 'string',
					format: 'uuid',
					description: 'Unique UUID for this payment. Reuse unchanged on retries.'
				},
				confirmDuplicate: flag(
					'Only after checking that another payment of this amount on this date is intentional.'
				)
			},
			['id', 'date', 'amount', 'requestId']
		),
		async run({ db, caller }, input) {
			const { accountId } = caller.user;
			const item = await getCostItem(db, accountId, String(input.id));
			if (!item) notFound('Cost item');
			const form = new FormData();
			form.set('paidOn', String(input.date));
			form.set('paidAmount', centsText(Number(input.amount)));
			const result = parseCostItemPayment(form);
			if (!result.ok)
				throw new ApiError(400, 'invalid_input', Object.values(result.errors).join(' '));
			const expenseId = String(input.requestId);
			const current = await costItemPayments(db, accountId, item);
			const prior = current.payments.find((p) => p.id === expenseId);
			const matches = (p: { date: string; amount: number }) =>
				p.date === result.data.date && p.amount === result.data.amount;
			if (prior) {
				if (!matches(prior) || prior.fromBank)
					throw new ApiError(409, 'conflict', 'The requestId already identifies another payment.');
				return { expenseId, ...current };
			}
			if (!input.confirmDuplicate && current.payments.some(matches))
				throw new ApiError(
					409,
					'possible_duplicate',
					'Check get_cost_item_payments first. Set confirmDuplicate only for a separate payment.'
				);
			try {
				const recorded = await recordPayment(
					db,
					auditContextOf(caller),
					item.id,
					{ ...result.data, rejectDuplicate: !input.confirmDuplicate },
					expenseId
				);
				if (!recorded.ok) notFound('Cost item');
			} catch (error) {
				if (!isConflictError(error)) throw error;
				const latest = await getCostItem(db, accountId, item.id);
				if (!latest) notFound('Cost item');
				const after = await costItemPayments(db, accountId, latest);
				const retry = after.payments.find((p) => p.id === expenseId);
				if (retry) {
					if (!matches(retry) || retry.fromBank)
						throw new ApiError(
							409,
							'conflict',
							'The requestId already identifies another payment.'
						);
					return { expenseId, ...after };
				}
				if (!input.confirmDuplicate && after.payments.some(matches))
					throw new ApiError(
						409,
						'possible_duplicate',
						'Check get_cost_item_payments first. Set confirmDuplicate only for a separate payment.'
					);
				throw error;
			}
			return { expenseId, ...(await costItemPayments(db, accountId, item)) };
		}
	},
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
			'Deletes a document and all of its shares and links across every linked cost item, tenant portal share and association statement, as on the Documents page. The linked lease, expense or cost items remain. Pass onlyCostItemId to delete only when the document belongs exclusively to that cost item; to keep the file for other cost items or change links, use assign_document.',
		method: 'POST',
		path: '/documents/{id}/delete',
		scope: 'write',
		readOnly: false,
		destructive: true,
		input: schema(
			{
				id: id('document'),
				onlyCostItemId: id(
					'cost item; refuse deletion if the document is also linked to another cost item or not linked to this one'
				)
			},
			['id']
		),
		async run({ db, caller }, input) {
			const documentId = String(input.id);
			const onlyItem = input.onlyCostItemId ? String(input.onlyCostItemId) : undefined;
			const deleted = await deleteDocument(
				db,
				auditContextOf(caller),
				documentId,
				onlyItem ? { onlyItem } : undefined
			);
			if (!deleted) {
				if (onlyItem && (await getDocument(db, caller.user.accountId, documentId))) {
					throw new ApiError(
						409,
						'document_shared',
						'The document is not linked exclusively to that cost item. Use assign_document to remove a single link, or omit onlyCostItemId to delete the file everywhere.'
					);
				}
				notFound('Document');
			}
			return { ok: true, id: input.id };
		}
	}
];
