import {
	and,
	asc,
	desc,
	eq,
	exists,
	gte,
	inArray,
	isNotNull,
	isNull,
	ne,
	notExists,
	or,
	sql,
	sum
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import { addMonths, formatDate, today as todayInBerlin, type IsoDate } from '../dates';
import { beforeInstallation } from '../domain/maintenance';
import { scopeLabels } from './expenses';
import { actorName, auditEntry, type AuditContext } from './audit';
import type { Database } from './db';
import { chunkIds, runBatch, selectInChunks } from './db/batch';
import { deleteWithDependents } from './db/dependents';
import {
	auditLog,
	documents,
	equipment,
	serviceProviders,
	expenses,
	leases,
	properties,
	tasks,
	units,
	type TaskCategory
} from './db/schema';
import { assertQuota } from './quotas';

// Aufgaben: what the landlord writes down to do, optionally dated and linked to a property or a
// lease. The deadlines that follow from the data are computed in deadlines.ts, not stored here.
// A repeating task (maintenance, inspections, insurance) stays a single row per occurrence: done,
// it leaves an open copy due one interval later, so the done list keeps the history.
// A task may name the Dienstleister who does it, and the expenses that paid for it are linked to
// it, manual ones as well as those assigned from a bank transaction. A linked expense without a
// Dienstleister of its own takes the task's.

export type TaskInput = {
	title: string;
	category: TaskCategory;
	dueDate: string | null;
	repeatMonths: number | null;
	propertyId: string | null;
	leaseId: string | null;
	equipmentId?: string | null;
	/** Left out (the API), a change keeps the Dienstleister. */
	serviceProviderId?: string | null;
	note: string | null;
};

export type TaskRow = typeof tasks.$inferSelect;

export type Task = TaskRow & {
	/** The linked property, when the link still exists. */
	property: { id: string; name: string } | null;
	/** The linked lease with its label ("EG links · Haus"), when the link still exists. */
	lease: { id: string; label: string } | null;
	/** The Dienstleister, when one is named. */
	serviceProvider: { id: string; name: string; phone: string | null } | null;
	/** The sum and number of the linked expenses. */
	costs: { total: number; count: number };
};

export type TaskError =
	| 'unknown-property'
	| 'unknown-lease'
	| 'unknown-service-provider'
	| 'provider-required'
	| 'unknown-equipment'
	| 'before-installation'
	| 'unknown-expense'
	| 'missing';

/** The task's label for audit summaries. */
function describe(task: { title: string; dueDate: string | null }): string {
	return task.dueDate ? `„${task.title}“ (bis ${formatDate(task.dueDate)})` : `„${task.title}“`;
}

async function decorate(db: Database, accountId: string, rows: TaskRow[]): Promise<Task[]> {
	if (rows.length === 0) return [];
	// Four queries for the labels and costs, however many tasks there are.
	const [propertyRows, leaseRows, serviceProviderRows, costRows] = await Promise.all([
		db
			.select({ id: properties.id, name: properties.name })
			.from(properties)
			.where(eq(properties.accountId, accountId)),
		db
			.select({ id: leases.id, unitName: units.name, propertyName: properties.name })
			.from(leases)
			.innerJoin(units, eq(leases.unitId, units.id))
			.innerJoin(properties, eq(units.propertyId, properties.id))
			.where(eq(leases.accountId, accountId)),
		db
			.select({
				id: serviceProviders.id,
				name: serviceProviders.name,
				phone: serviceProviders.phone
			})
			.from(serviceProviders)
			.where(eq(serviceProviders.accountId, accountId)),
		db
			.select({
				taskId: expenses.taskId,
				total: sum(expenses.amount),
				count: sql<number>`count(*)`
			})
			.from(expenses)
			.where(and(eq(expenses.accountId, accountId), isNotNull(expenses.taskId)))
			.groupBy(expenses.taskId)
	]);
	const serviceProviderById = new Map(serviceProviderRows.map((row) => [row.id, row]));
	const costsByTask = new Map(
		costRows.map((row) => [row.taskId, { total: Number(row.total ?? 0), count: row.count }])
	);
	const propertyById = new Map(propertyRows.map((row) => [row.id, row]));
	const leaseById = new Map(
		leaseRows.map((row) => [row.id, { id: row.id, label: `${row.unitName} · ${row.propertyName}` }])
	);
	return rows.map((row) => ({
		...row,
		property: (row.propertyId && propertyById.get(row.propertyId)) || null,
		lease: (row.leaseId && leaseById.get(row.leaseId)) || null,
		serviceProvider:
			(row.serviceProviderId && serviceProviderById.get(row.serviceProviderId)) || null,
		costs: costsByTask.get(row.id) ?? { total: 0, count: 0 }
	}));
}

/** Open tasks by due date (undated last), done tasks by completion, newest first. */
export async function listTasks(
	db: Database,
	accountId: string,
	propertyId?: string
): Promise<{ open: Task[]; done: Task[] }> {
	const rows = await db
		.select()
		.from(tasks)
		.where(
			and(eq(tasks.accountId, accountId), propertyId ? eq(tasks.propertyId, propertyId) : undefined)
		)
		.orderBy(asc(tasks.createdAt));
	const all = await decorate(db, accountId, rows);
	const open = all
		.filter((task) => !task.done)
		.sort((a, b) => {
			if (a.dueDate === b.dueDate) return a.createdAt.getTime() - b.createdAt.getTime();
			if (a.dueDate === null) return 1;
			if (b.dueDate === null) return -1;
			return a.dueDate.localeCompare(b.dueDate);
		});
	const done = all
		.filter((task) => task.done)
		.sort((a, b) => (b.doneAt?.getTime() ?? 0) - (a.doneAt?.getTime() ?? 0));
	return { open, done };
}

export async function getTask(
	db: Database,
	accountId: string,
	taskId: string
): Promise<Task | undefined> {
	const rows = await db
		.select()
		.from(tasks)
		.where(and(eq(tasks.accountId, accountId), eq(tasks.id, taskId)));
	const [task] = await decorate(db, accountId, rows);
	return task;
}

/** Links come from a select; whether they belong to the account is checked here, never trusted. */
async function checkLinks(
	db: Database,
	accountId: string,
	input: TaskInput
): Promise<TaskError | undefined> {
	if (input.equipmentId) {
		if (!input.propertyId || input.leaseId) return 'unknown-equipment';
		const [device] = await db
			.select({ installedOn: equipment.installedOn })
			.from(equipment)
			.where(
				and(
					eq(equipment.accountId, accountId),
					eq(equipment.propertyId, input.propertyId),
					eq(equipment.id, input.equipmentId)
				)
			);
		if (!device) return 'unknown-equipment';
		if (beforeInstallation(device.installedOn, input.dueDate)) return 'before-installation';
	}
	if (input.propertyId) {
		const [property] = await db
			.select({ id: properties.id })
			.from(properties)
			.where(and(eq(properties.accountId, accountId), eq(properties.id, input.propertyId)));
		if (!property) return 'unknown-property';
	}
	if (input.leaseId) {
		const [lease] = await db
			.select({ id: leases.id })
			.from(leases)
			.where(and(eq(leases.accountId, accountId), eq(leases.id, input.leaseId)));
		if (!lease) return 'unknown-lease';
	}
	if (input.serviceProviderId) {
		const [serviceProvider] = await db
			.select({ id: serviceProviders.id })
			.from(serviceProviders)
			.where(
				and(
					eq(serviceProviders.accountId, accountId),
					eq(serviceProviders.id, input.serviceProviderId)
				)
			);
		if (!serviceProvider) return 'unknown-service-provider';
	}
	return undefined;
}

export type TaskExpense = {
	id: string;
	date: IsoDate;
	amount: number;
	description: string;
	scopeLabel: string;
	fromBank: boolean;
};

/** How far back the expenses go that can still be linked to a task. */
const LINKABLE_YEARS = 3;

/**
 * The expenses linked to the task, and those that could be: Instandhaltung of the last three
 * years not linked to another task, of the task's property (the lease's, for a task of a lease)
 * when it has one. Newest first, at most 100 candidates.
 */
export async function taskExpenses(
	db: Database,
	accountId: string,
	task: Pick<TaskRow, 'id' | 'propertyId' | 'leaseId'>,
	today: IsoDate = todayInBerlin()
): Promise<{ linked: TaskExpense[]; candidates: TaskExpense[] }> {
	let propertyId = task.propertyId;
	if (!propertyId && task.leaseId) {
		const [lease] = await db
			.select({ propertyId: units.propertyId })
			.from(leases)
			.innerJoin(units, eq(leases.unitId, units.id))
			.where(and(eq(leases.accountId, accountId), eq(leases.id, task.leaseId)));
		propertyId = lease?.propertyId ?? null;
	}
	const columns = {
		id: expenses.id,
		date: expenses.date,
		amount: expenses.amount,
		description: expenses.description,
		propertyId: expenses.propertyId,
		unitId: expenses.unitId,
		bankTransactionId: expenses.bankTransactionId
	};
	const [linked, candidates, label] = await Promise.all([
		db
			.select(columns)
			.from(expenses)
			.where(and(eq(expenses.accountId, accountId), eq(expenses.taskId, task.id)))
			.orderBy(desc(expenses.date)),
		db
			.select(columns)
			.from(expenses)
			.where(
				and(
					eq(expenses.accountId, accountId),
					isNull(expenses.taskId),
					eq(expenses.category, 'maintenance'),
					gte(expenses.date, addMonths(today, -12 * LINKABLE_YEARS)),
					propertyId ? eq(expenses.propertyId, propertyId) : undefined
				)
			)
			.orderBy(desc(expenses.date), desc(expenses.createdAt))
			.limit(100),
		scopeLabels(db, accountId)
	]);
	const shape = (row: (typeof linked)[number]): TaskExpense => ({
		id: row.id,
		date: row.date,
		amount: row.amount,
		description: row.description,
		scopeLabel: label(row),
		fromBank: row.bankTransactionId !== null
	});
	return { linked: linked.map(shape), candidates: candidates.map(shape) };
}

/**
 * The statements that link exactly `expenseIds` to the task: each must be an expense of the
 * account not linked to another task. Undefined when one is not.
 */
async function expenseLinks(db: Database, accountId: string, taskId: string, expenseIds: string[]) {
	const ids = [...new Set(expenseIds)];
	// In groups, as D1 binds at most 100 parameters to a statement.
	const free = (group: string[]) =>
		and(
			eq(expenses.accountId, accountId),
			inArray(expenses.id, group),
			or(isNull(expenses.taskId), eq(expenses.taskId, taskId))
		);
	const found = await selectInChunks(ids, (group) =>
		db.select({ id: expenses.id }).from(expenses).where(free(group))
	);
	if (found.length !== ids.length) return undefined;
	const ofTask = and(eq(expenses.accountId, accountId), eq(expenses.taskId, taskId));
	return [
		db.update(expenses).set({ taskId: null }).where(ofTask),
		...chunkIds(ids).map((group) => db.update(expenses).set({ taskId }).where(free(group)))
	];
}

/** Names the task's Dienstleister on its linked expenses that name none; nothing without one. */
export function providerOfExpenses(
	db: Database,
	accountId: string,
	taskId: string,
	serviceProviderId: string | null
) {
	if (!serviceProviderId) return [];
	return [
		db
			.update(expenses)
			.set({ serviceProviderId })
			.where(
				and(
					eq(expenses.accountId, accountId),
					eq(expenses.taskId, taskId),
					isNull(expenses.serviceProviderId)
				)
			)
	];
}

/** Replace just the expense links, without resubmitting any other fields of the task. */
export async function setTaskExpenses(
	db: Database,
	context: AuditContext,
	taskId: string,
	expenseIds: string[]
): Promise<TaskExpense[] | 'missing' | 'unknown-expense'> {
	const [task] = await db
		.select()
		.from(tasks)
		.where(and(eq(tasks.accountId, context.accountId), eq(tasks.id, taskId)));
	if (!task) return 'missing';
	const links = await expenseLinks(db, context.accountId, task.id, expenseIds);
	if (!links) return 'unknown-expense';
	// If another writer claimed an expense after the initial check, fail the batch
	// on the task's own primary key so its old links are restored as well.
	const linked = db
		.select({ count: sql<number>`count(*)` })
		.from(expenses)
		.where(and(eq(expenses.accountId, context.accountId), eq(expenses.taskId, task.id)));
	const guard = db.insert(tasks).select(
		db
			.select()
			.from(tasks)
			.where(
				and(
					eq(tasks.id, task.id),
					eq(tasks.accountId, context.accountId),
					ne(sql`(${linked})`, new Set(expenseIds).size)
				)
			)
	);
	const currentProvider = sql<
		string | null
	>`(select ${tasks.serviceProviderId} from ${tasks} where ${tasks.accountId} = ${context.accountId} and ${tasks.id} = ${task.id})`;
	const auditId = crypto.randomUUID();
	const summary = `Ausgaben der Aufgabe ${describe(task)} neu zugeordnet`;
	await runBatch(db, [
		...links,
		guard,
		db
			.update(expenses)
			.set({ serviceProviderId: currentProvider })
			.where(
				and(
					eq(expenses.accountId, context.accountId),
					eq(expenses.taskId, task.id),
					isNull(expenses.serviceProviderId),
					sql`${currentProvider} is not null`
				)
			),
		// Audit only if the task still exists when the batch runs (catches concurrent deletion on []).
		db.insert(auditLog).select(
			db
				.select({
					id: sql<string>`${auditId}`.as('id'),
					accountId: tasks.accountId,
					userId: sql<string | null>`${context.userId}`.as('user_id'),
					actorName: (actorName(context.userId) ?? sql<null>`null`).as('actor_name'),
					at: sql<Date>`(unixepoch('subsec') * 1000)`.as('created_at'),
					entity: sql<string>`'task'`.as('entity'),
					entityId: tasks.id,
					action: sql<string>`'update'`.as('action'),
					summary: sql<string>`${summary}`.as('summary')
				})
				.from(tasks)
				.where(and(eq(tasks.accountId, context.accountId), eq(tasks.id, task.id)))
		)
	]);
	const [updated] = await db
		.select({ id: auditLog.id })
		.from(auditLog)
		.where(eq(auditLog.id, auditId));
	if (!updated) return 'missing';
	return (await taskExpenses(db, context.accountId, task)).linked;
}

/** A new task can be part of the batch that also creates its equipment. */
export function taskStatements(db: Database, context: AuditContext, input: TaskInput, id: string) {
	return [
		db.insert(tasks).values({
			id,
			accountId: context.accountId,
			...input,
			repeatAnchor: input.repeatMonths ? input.dueDate : null
		}),
		auditEntry(db, context, 'task', id, 'create', `Aufgabe ${describe(input)} angelegt`)
	];
}

export async function createTask(
	db: Database,
	context: AuditContext,
	input: TaskInput,
	id: string = crypto.randomUUID()
): Promise<{ ok: true; id: string } | { ok: false; reason: TaskError }> {
	const { accountId } = context;
	await assertQuota(db, accountId, 'tasks');
	const reason = await checkLinks(db, accountId, input);
	if (reason) return { ok: false, reason };
	await runBatch(db, taskStatements(db, context, input, id));
	return { ok: true, id };
}

/** Changes the task and, with `expenseIds`, links exactly these expenses to it. */
export async function updateTask(
	db: Database,
	context: AuditContext,
	taskId: string,
	input: TaskInput,
	expenseIds?: string[]
): Promise<{ ok: true } | { ok: false; reason: TaskError }> {
	const { accountId } = context;
	const existing = await getTask(db, accountId, taskId);
	if (!existing) return { ok: false, reason: 'missing' };
	if (existing.orderedOn && existing.serviceProviderId && input.serviceProviderId === null)
		return { ok: false, reason: 'provider-required' };
	// Equipment and its records belong to one property, even in the general task editor.
	const reason = await checkLinks(db, accountId, { ...input, equipmentId: existing.equipmentId });
	if (reason) return { ok: false, reason };
	const links = expenseIds ? await expenseLinks(db, accountId, taskId, expenseIds) : [];
	if (!links) return { ok: false, reason: 'unknown-expense' };
	const serviceProviderId =
		input.serviceProviderId === undefined ? existing.serviceProviderId : input.serviceProviderId;
	// The series keeps its anchor while date and interval stay; a new date starts a new series.
	const sameSeries =
		existing.dueDate === input.dueDate && existing.repeatMonths === input.repeatMonths;
	const repeatAnchor = input.repeatMonths
		? (sameSeries && existing.repeatAnchor) || input.dueDate
		: null;
	await runBatch(db, [
		db
			.update(tasks)
			.set({ ...input, equipmentId: existing.equipmentId, repeatAnchor })
			.where(and(eq(tasks.accountId, accountId), eq(tasks.id, taskId))),
		...links,
		...providerOfExpenses(db, accountId, taskId, serviceProviderId),
		auditEntry(db, context, 'task', taskId, 'update', `Aufgabe ${describe(input)} geändert`)
	]);
	return { ok: true };
}

/**
 * The due date of the next occurrence: the first date of the series after the current due date,
 * and after today, so a task done late does not come back overdue. Dates are counted from the
 * series' anchor, so the 31st does not drift to the 28th.
 */
export function nextDueDate(
	anchor: IsoDate,
	dueDate: IsoDate,
	repeatMonths: number,
	today: IsoDate
): IsoDate {
	let steps = 1;
	let next = addMonths(anchor, repeatMonths);
	while (next <= dueDate || next <= today) {
		steps += 1;
		next = addMonths(anchor, repeatMonths * steps);
	}
	return next;
}

/**
 * Marks the task done (with the time) or open again. A repeating task done gets an open copy due
 * at the next date. Reopening removes an open copy without an order, inspection record or later
 * occurrence. False when the task is not in the account.
 */
export async function setDone(
	db: Database,
	context: AuditContext,
	taskId: string,
	done: boolean,
	today: IsoDate = todayInBerlin()
): Promise<boolean> {
	const { accountId } = context;
	const existing = await getTask(db, accountId, taskId);
	if (!existing) return false;
	if (existing.done === done) return true;
	// Guarded by the state read above, so a second request racing this one changes nothing.
	const where = and(eq(tasks.accountId, accountId), eq(tasks.id, taskId), eq(tasks.done, !done));

	if (done) {
		const { dueDate: due, repeatMonths } = existing;
		// When reopening kept a later visit, the series continues from that visit.
		const [continued] = existing.followUpId
			? await db
					.select({ id: tasks.id })
					.from(tasks)
					.where(and(eq(tasks.accountId, accountId), eq(tasks.id, existing.followUpId)))
			: [];
		if (!due || !repeatMonths || continued) {
			await runBatch(db, [
				db.update(tasks).set({ done, doneAt: new Date() }).where(where),
				auditEntry(db, context, 'task', taskId, 'update', `Aufgabe ${describe(existing)} erledigt`)
			]);
			return true;
		}
		await assertQuota(db, accountId, 'tasks');
		const followUpId = crypto.randomUUID();
		const repeatAnchor = existing.repeatAnchor ?? due;
		const dueDate = nextDueDate(repeatAnchor, due, repeatMonths, today);
		const next = {
			title: existing.title,
			category: existing.category,
			dueDate,
			repeatMonths,
			repeatAnchor,
			propertyId: existing.propertyId,
			equipmentId: existing.equipmentId,
			leaseId: existing.leaseId,
			// The contractor of a past visit may differ from the current maintenance contract.
			serviceProviderId: existing.equipmentId
				? sql`(select ${equipment.serviceProviderId} from ${equipment}
					where ${equipment.accountId} = ${accountId} and ${equipment.id} = ${existing.equipmentId})`
				: existing.serviceProviderId,
			note: existing.note
		};
		// The copy goes in first and out again unless this request's update was the one that
		// marked the task done, so two overlapping requests leave a single copy behind.
		const original = alias(tasks, 'original');
		await runBatch(db, [
			db.insert(tasks).values({ id: followUpId, accountId, ...next }),
			db.update(tasks).set({ done, doneAt: new Date(), followUpId }).where(where),
			db.delete(tasks).where(
				and(
					eq(tasks.id, followUpId),
					notExists(
						db
							.select({ one: sql`1` })
							.from(original)
							.where(and(eq(original.id, taskId), eq(original.followUpId, followUpId)))
					)
				)
			),
			auditEntry(
				db,
				context,
				'task',
				taskId,
				'update',
				`Aufgabe ${describe(existing)} erledigt; wieder fällig am ${formatDate(dueDate)}`
			)
		]);
		return true;
	}

	// Only discard an untouched occurrence. A work order or proof attached to the next visit
	// must stay on that visit. Check inside the batch in case someone just added a record.
	const followUpId = existing.followUpId;
	const removable =
		followUpId &&
		and(
			eq(tasks.accountId, accountId),
			eq(tasks.id, followUpId),
			eq(tasks.done, false),
			isNull(tasks.followUpId),
			isNull(tasks.orderedOn),
			isNull(tasks.performedOn),
			isNull(tasks.report),
			// Keep a later visit linked to a device in its own right, or with a bill of its own.
			existing.equipmentId
				? and(
						eq(tasks.equipmentId, existing.equipmentId),
						notExists(
							db
								.select({ one: sql`1` })
								.from(expenses)
								.where(eq(expenses.taskId, followUpId))
						)
					)
				: isNull(tasks.equipmentId),
			notExists(
				db
					.select({ one: sql`1` })
					.from(documents)
					.where(eq(documents.taskId, followUpId))
			)
		);
	const [removeFollowUp] = removable
		? await db.select({ id: tasks.id }).from(tasks).where(removable)
		: [];
	await runBatch(db, [
		// Keep the link unless the copy is actually deleted, so completing again cannot duplicate it.
		db.update(tasks).set({ done, doneAt: null }).where(where),
		...(removeFollowUp && removable && followUpId
			? [
					// Still open when the batch runs: a copy done in the meantime keeps its history.
					// The bills linked to the copy go back to the task.
					db
						.update(expenses)
						.set({ taskId })
						.where(
							and(
								eq(expenses.accountId, accountId),
								eq(expenses.taskId, followUpId),
								exists(
									db
										.select({ one: sql`1` })
										.from(tasks)
										.where(removable)
								)
							)
						),
					...deleteWithDependents(db, tasks, removable)
				]
			: []),
		auditEntry(
			db,
			context,
			'task',
			taskId,
			'update',
			removeFollowUp
				? `Aufgabe ${describe(existing)} wieder geöffnet; die nächste Fälligkeit entfällt`
				: `Aufgabe ${describe(existing)} wieder geöffnet`
		)
	]);
	return true;
}

export async function deleteTask(
	db: Database,
	context: AuditContext,
	taskId: string
): Promise<boolean> {
	const { accountId } = context;
	const existing = await getTask(db, accountId, taskId);
	if (!existing) return false;
	await runBatch(db, [
		// The expenses stay, only no longer linked.
		db
			.update(expenses)
			.set({ taskId: null })
			.where(and(eq(expenses.accountId, accountId), eq(expenses.taskId, taskId))),
		// Damage photos stay with the lease and inspection records with the property.
		db
			.update(documents)
			.set({ taskId: null })
			.where(and(eq(documents.accountId, accountId), eq(documents.taskId, taskId))),
		// A copy left by a repeating task: the task it came from no longer links to it.
		...deleteWithDependents(db, tasks, and(eq(tasks.accountId, accountId), eq(tasks.id, taskId))),
		auditEntry(db, context, 'task', taskId, 'delete', `Aufgabe ${describe(existing)} gelöscht`)
	]);
	return true;
}
