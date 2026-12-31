import { and, asc, eq, isNotNull, isNull, lt, or } from 'drizzle-orm';
import { beforeInstallation, maintenanceTemplate } from '../domain/maintenance';
import { auditEntry, type AuditContext } from './audit';
import type { Database } from './db';
import { runBatch } from './db/batch';
import { deleteWithDependents } from './db/dependents';
import { documents, equipment, tasks } from './db/schema';
import { getProperty, getUnit } from './properties';
import { assertQuota } from './quotas';
import { getServiceProvider } from './service-providers';
import { listTasks, providerOfExpenses, taskStatements, type TaskInput } from './tasks';

export type Equipment = typeof equipment.$inferSelect;
export type EquipmentInput = Omit<Equipment, 'id' | 'accountId' | 'propertyId' | 'createdAt'>;
export type VisitInput = Pick<
	typeof tasks.$inferSelect,
	'orderedOn' | 'performedOn' | 'report' | 'serviceProviderId'
>;
type Schedule = Pick<TaskInput, 'dueDate' | 'repeatMonths'>;

function deviceIn(accountId: string, propertyId: string, id: string) {
	return and(
		eq(equipment.accountId, accountId),
		eq(equipment.propertyId, propertyId),
		eq(equipment.id, id)
	);
}

export async function getEquipment(
	db: Database,
	accountId: string,
	propertyId: string,
	id: string
) {
	const [device] = await db
		.select()
		.from(equipment)
		.where(deviceIn(accountId, propertyId, id));
	return device;
}

/** All visits of one property, including their costs and files, in a fixed number of queries. */
export async function listMaintenance(db: Database, accountId: string, propertyId: string) {
	const [devices, { open, done }, files] = await Promise.all([
		db
			.select()
			.from(equipment)
			.where(and(eq(equipment.accountId, accountId), eq(equipment.propertyId, propertyId)))
			.orderBy(asc(equipment.name), asc(equipment.createdAt)),
		listTasks(db, accountId, propertyId),
		db
			.select({
				id: documents.id,
				name: documents.name,
				equipmentId: documents.equipmentId,
				taskId: documents.taskId
			})
			.from(documents)
			.where(
				and(
					eq(documents.accountId, accountId),
					eq(documents.propertyId, propertyId),
					or(isNotNull(documents.equipmentId), isNotNull(documents.taskId))
				)
			)
			.orderBy(asc(documents.name))
	]);
	const contracts = Map.groupBy(files, (file) => file.equipmentId);
	const proofs = Map.groupBy(files, (file) => file.taskId);
	const visits = Map.groupBy([...open, ...done], (task) => task.equipmentId);
	return {
		devices: devices.map((device) => ({
			...device,
			contracts: contracts.get(device.id) ?? [],
			visits: (visits.get(device.id) ?? []).map((task) => ({
				...task,
				proofs: proofs.get(task.id) ?? []
			}))
		})),
		unassigned: open
			.filter((task) => !task.equipmentId && !task.leaseId && !task.reportedByTenant)
			.map(({ id, title, dueDate }) => ({ id, title, dueDate }))
	};
}

export function maintenanceTask(
	device: EquipmentInput,
	propertyId: string,
	equipmentId: string,
	schedule: Schedule
): TaskInput {
	const template = maintenanceTemplate(device.kind);
	return {
		title: (template?.title ?? 'Wartung') + ' · ' + device.name,
		category: template?.category ?? 'maintenance',
		dueDate: schedule.dueDate,
		repeatMonths: schedule.repeatMonths,
		propertyId,
		equipmentId,
		serviceProviderId: device.serviceProviderId,
		leaseId: null,
		note: null
	};
}

/** The optional first task and the device are saved together. Editing never starts another series. */
export async function saveEquipment(
	db: Database,
	context: AuditContext,
	propertyId: string,
	id: string | null,
	input: EquipmentInput,
	schedule: Schedule | null
) {
	const { accountId } = context;
	const existing = id ? await getEquipment(db, accountId, propertyId, id) : undefined;
	if (id ? !existing : !(await getProperty(db, accountId, propertyId))) return 'missing';
	if (input.unitId && (await getUnit(db, accountId, input.unitId))?.propertyId !== propertyId)
		return 'unit';
	if (
		input.serviceProviderId &&
		!(await getServiceProvider(db, accountId, input.serviceProviderId))
	)
		return 'provider';
	const deviceId = id ?? crypto.randomUUID();
	if (id) {
		const { installedOn } = input;
		if (installedOn && installedOn !== existing?.installedOn) {
			const [earlier] = await db
				.select({ id: tasks.id })
				.from(tasks)
				.where(
					and(
						eq(tasks.accountId, accountId),
						eq(tasks.equipmentId, id),
						or(lt(tasks.dueDate, installedOn), lt(tasks.performedOn, installedOn))
					)
				)
				.limit(1);
			if (earlier) return 'before-installation';
		}
		await runBatch(db, [
			db
				.update(equipment)
				.set(input)
				.where(deviceIn(accountId, propertyId, id)),
			auditEntry(db, context, 'equipment', id, 'update', 'Gerät „' + input.name + '“ geändert')
		]);
	} else {
		await assertQuota(db, accountId, 'equipment');
		if (schedule?.dueDate) await assertQuota(db, accountId, 'tasks');
		await runBatch(db, [
			db.insert(equipment).values({ ...input, id: deviceId, accountId, propertyId }),
			auditEntry(
				db,
				context,
				'equipment',
				deviceId,
				'create',
				'Gerät „' + input.name + '“ angelegt'
			),
			...(schedule?.dueDate
				? taskStatements(
						db,
						context,
						maintenanceTask(input, propertyId, deviceId, schedule),
						crypto.randomUUID()
					)
				: [])
		]);
	}
	return { id: deviceId };
}

export async function deleteEquipment(
	db: Database,
	context: AuditContext,
	propertyId: string,
	id: string
) {
	const { accountId } = context;
	const device = await getEquipment(db, accountId, propertyId, id);
	if (!device) return false;
	await runBatch(db, [
		...deleteWithDependents(db, equipment, deviceIn(accountId, propertyId, id)),
		auditEntry(db, context, 'equipment', id, 'delete', 'Gerät „' + device.name + '“ gelöscht')
	]);
	return true;
}

function visitIn(accountId: string, propertyId: string, equipmentId: string, taskId: string) {
	return and(
		eq(tasks.accountId, accountId),
		eq(tasks.propertyId, propertyId),
		eq(tasks.equipmentId, equipmentId),
		eq(tasks.id, taskId)
	);
}

export async function getVisit(
	db: Database,
	accountId: string,
	propertyId: string,
	equipmentId: string,
	taskId: string
) {
	const [visit] = await db
		.select()
		.from(tasks)
		.where(visitIn(accountId, propertyId, equipmentId, taskId));
	return visit;
}

export async function saveVisit(
	db: Database,
	context: AuditContext,
	propertyId: string,
	equipmentId: string,
	taskId: string,
	input: VisitInput
) {
	const { accountId } = context;
	const visit = await getVisit(db, accountId, propertyId, equipmentId, taskId);
	if (!visit) return 'missing';
	// A deleted contractor must not prevent recording the result of an existing order.
	if (
		input.orderedOn &&
		!input.serviceProviderId &&
		(visit.serviceProviderId || input.orderedOn !== visit.orderedOn)
	)
		return 'provider-required';
	if (input.performedOn) {
		const device = await getEquipment(db, accountId, propertyId, equipmentId);
		if (!device) return 'missing';
		if (beforeInstallation(device.installedOn, input.performedOn)) return 'before-installation';
	}
	if (
		input.serviceProviderId &&
		!(await getServiceProvider(db, accountId, input.serviceProviderId))
	)
		return 'provider';
	await runBatch(db, [
		db
			.update(tasks)
			.set(input)
			.where(visitIn(accountId, propertyId, equipmentId, taskId)),
		...providerOfExpenses(db, accountId, taskId, input.serviceProviderId),
		auditEntry(
			db,
			context,
			'task',
			taskId,
			'update',
			'Auftrag und Prüfprotokoll für „' + visit.title + '“ gespeichert'
		)
	]);
	return 'saved';
}

/** Reuse an existing property task instead of creating a duplicate reminder. */
export async function linkTask(
	db: Database,
	context: AuditContext,
	propertyId: string,
	equipmentId: string,
	taskId: string
) {
	const { accountId } = context;
	const device = await getEquipment(db, accountId, propertyId, equipmentId);
	if (!device) return 'missing';
	const available = and(
		eq(tasks.accountId, accountId),
		eq(tasks.propertyId, propertyId),
		eq(tasks.id, taskId),
		isNull(tasks.equipmentId),
		isNull(tasks.leaseId),
		eq(tasks.done, false),
		eq(tasks.reportedByTenant, false)
	);
	const [task] = await db.select().from(tasks).where(available);
	if (!task) return 'missing';
	if (beforeInstallation(device.installedOn, task.dueDate, task.performedOn))
		return 'before-installation';
	await runBatch(db, [
		db.update(tasks).set({ equipmentId }).where(available),
		auditEntry(
			db,
			context,
			'task',
			taskId,
			'update',
			'Aufgabe „' + task.title + '“ dem Gerät „' + device.name + '“ zugeordnet'
		)
	]);
	return 'linked';
}
