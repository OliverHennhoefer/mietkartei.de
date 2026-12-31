import { today } from '../../dates';
import { inspectionHint } from '../../domain/maintenance';
import type { ParseResult } from '../../forms/fields';
import { parseEquipment, parsePlan, parseVisit } from '../../forms/maintenance';
import { repeatOptions } from '../../task-templates';
import { equipmentKinds } from '../db/schema';
import {
	deleteEquipment,
	getEquipment,
	getVisit,
	linkTask,
	listMaintenance,
	maintenanceTask,
	saveEquipment,
	saveVisit
} from '../maintenance';
import { getProperty } from '../properties';
import { createTask, setDone } from '../tasks';
import { ApiError } from './errors';
import { date, flag, id, integer, oneOf, text } from './fields';
import { schema, type InputObject } from './input';
import type { ApiContext, Operation } from './operations';

const property = { id: id('property') };
const device = { ...property, equipmentId: id('device from list_maintenance') };
const visit = { ...device, taskId: id('task from list_maintenance') };
const schedule = {
	dueDate: date('First due date.'),
	repeatMonths: integer(
		'Repeat every N months. Allowed values are ' +
			repeatOptions.map((option) => option.months).join(', ') +
			'.'
	)
};
const optional = {
	unitId: id('unit in this property'),
	location: text('Location within the building or unit.'),
	serialNumber: text('Serial number.', 100),
	installedOn: date('Installation date.'),
	serviceProviderId: id('maintenance contractor'),
	contractNumber: text('Contract number.', 100),
	contractReviewOn: date('When to review the contract.'),
	note: text('Internal note.', 2000)
};
const equipment = {
	kind: oneOf(equipmentKinds, 'Kind of device.'),
	name: text('Device name.', 120),
	...optional
};
const order = {
	serviceProviderId: id('contractor for this visit'),
	orderedOn: date('Actual date of the order. Requires a contractor.'),
	performedOn: date('Actual date of the inspection.'),
	report: text('Result or defects. Requires performedOn.', 2000)
};
const clear = (fields: object) =>
	text(
		'Comma-separated optional fields to remove. Choose from ' + Object.keys(fields).join(', ') + '.'
	);

function missing(): never {
	throw new ApiError(404, 'not_found', 'Property, equipment or eligible task not found.');
}
function invalid(message: string): never {
	throw new ApiError(400, 'invalid_input', message);
}
function checked<T, E>(result: ParseResult<T, E>): T {
	if (!result.ok) invalid(Object.values(result.errors).join(' '));
	return result.data;
}
function refused(status: string): never {
	if (status === 'missing') missing();
	if (status === 'unit') invalid('The unit does not belong to this property.');
	if (status === 'provider') invalid('Unknown service provider.');
	if (status === 'provider-required') invalid('Choose the contracted service provider.');
	invalid('The due date and the visit cannot precede installation.');
}

/** Reuse the page parsers, preserving omitted fields on edits. */
function fields(input: InputObject, current?: object, allowed?: object) {
	const form = new FormData();
	for (const [key, value] of Object.entries({ ...current, ...input })) {
		if (value != null) form.set(key, String(value));
	}
	if (input.clear) {
		for (const part of String(input.clear).split(',')) {
			const key = part.trim();
			if (!allowed || !Object.hasOwn(allowed, key) || input[key] !== undefined)
				invalid('Only clear optional fields that are not being set.');
			form.delete(key);
		}
	}
	return form;
}

async function writable(context: ApiContext, propertyId: string) {
	const { accountId, id: userId } = context.caller.user;
	const row = await getProperty(context.db, accountId, propertyId);
	if (!row) missing();
	if (row.archivedAt) invalid('The property is archived.');
	return { accountId, userId };
}

/** Maintenance files use the ordinary document transport, storage and retry handling.
 * A proof stays with its task, a maintenance contract with its device. */
export const maintenanceUploadFields = {
	equipmentId: id('device for a maintenance contract or proof. Requires propertyId'),
	taskId: id('maintenance visit for a proof. Requires propertyId and equipmentId')
};
export async function maintenanceUploadLinks(context: ApiContext, input: InputObject) {
	if (!input.equipmentId && !input.taskId) return {};
	if (!input.propertyId || !input.equipmentId)
		invalid('Pass propertyId and equipmentId for a maintenance file.');
	const propertyId = String(input.propertyId);
	const equipmentId = String(input.equipmentId);
	const { accountId } = await writable(context, propertyId);
	if (!(await getEquipment(context.db, accountId, propertyId, equipmentId))) missing();
	if (!input.taskId) return { equipmentId };
	const taskId = String(input.taskId);
	if (!(await getVisit(context.db, accountId, propertyId, equipmentId, taskId))) missing();
	return { taskId };
}

async function storeDevice(context: ApiContext, input: InputObject) {
	const propertyId = String(input.id);
	const actor = await writable(context, propertyId);
	const equipmentId = input.equipmentId ? String(input.equipmentId) : null;
	const current = equipmentId
		? await getEquipment(context.db, actor.accountId, propertyId, equipmentId)
		: undefined;
	if (equipmentId && !current) missing();
	if (current && !input.clear && !Object.keys(equipment).some((key) => key in input))
		invalid('Choose a device field to change.');
	const parsed = checked(parseEquipment(fields(input, current, optional), !equipmentId));
	const status = await saveEquipment(
		context.db,
		actor,
		propertyId,
		equipmentId,
		parsed.input,
		parsed.schedule
	);
	if (typeof status === 'string') refused(status);
	return { propertyId, equipmentId: status.id };
}

const path = '/properties/{id}/maintenance';
const item = path + '/{equipmentId}';
const task = item + '/tasks/{taskId}';
export const maintenanceOperations: Operation[] = [
	{
		name: 'list_maintenance',
		description:
			'Lists equipment (Geräte), inspection guidance, contracts, maintenance tasks, orders, expenses in cents, reports and proof files for one property. unassigned lists eligible open tasks for link_maintenance_task.',
		method: 'GET',
		path,
		scope: 'read',
		readOnly: true,
		input: schema(device, ['id']),
		async run({ db, caller }, input) {
			const { accountId } = caller.user;
			const id = String(input.id);
			const row = await getProperty(db, accountId, id);
			if (!row) missing();
			const result = await listMaintenance(db, accountId, id);
			const devices = result.devices.filter(
				(device) => !input.equipmentId || device.id === input.equipmentId
			);
			if (input.equipmentId && !devices.length) missing();
			const date = today();
			return {
				propertyId: id,
				archived: !!row.archivedAt,
				unassigned: result.unassigned,
				devices: devices.map((device) => ({
					...device,
					inspectionHint: inspectionHint(device.kind, row.state),
					visits: device.visits.map((visit) => ({
						...visit,
						overdue: !visit.done && !!visit.dueDate && visit.dueDate < date,
						missingProof: visit.done && !visit.report && !visit.proofs.length
					}))
				}))
			};
		}
	},
	{
		name: 'create_equipment',
		description:
			'Adds a device or installation (Gerät) to a property, optionally with its first maintenance task. A repeat interval needs dueDate.',
		method: 'POST',
		path,
		scope: 'write',
		readOnly: false,
		input: schema({ ...property, ...equipment, ...schedule }, ['id', 'kind', 'name']),
		run: storeDevice
	},
	{
		name: 'update_equipment',
		description:
			'Changes the device or contract. Omitted values and existing tasks stay unchanged. New follow-ups use the current contractor.',
		method: 'POST',
		path: item,
		scope: 'write',
		readOnly: false,
		input: schema({ ...device, ...equipment, clear: clear(optional) }, Object.keys(device)),
		run: storeDevice
	},
	{
		name: 'delete_equipment',
		description:
			'Deletes the device. Existing tasks, reports and uploaded documents stay on the property.',
		method: 'POST',
		path: item + '/delete',
		scope: 'write',
		readOnly: false,
		destructive: true,
		input: schema(device, Object.keys(device)),
		async run(context, input) {
			const id = String(input.id);
			const equipmentId = String(input.equipmentId);
			const actor = await writable(context, id);
			if (!(await deleteEquipment(context.db, actor, id, equipmentId))) missing();
			return { equipmentId, deleted: true };
		}
	},
	{
		name: 'create_maintenance_plan',
		description:
			'Plans an additional maintenance task or recurring inspection (Wartung) for the device.',
		method: 'POST',
		path: item + '/tasks',
		scope: 'write',
		readOnly: false,
		input: schema({ ...device, title: text('Task title.'), ...schedule }, [
			...Object.keys(device),
			'title',
			'dueDate'
		]),
		async run(context, input) {
			const id = String(input.id);
			const equipmentId = String(input.equipmentId);
			const actor = await writable(context, id);
			const device = await getEquipment(context.db, actor.accountId, id, equipmentId);
			if (!device) missing();
			const plan = checked(parsePlan(fields(input)));
			const created = await createTask(context.db, actor, {
				...maintenanceTask(device, id, equipmentId, plan),
				title: plan.title
			});
			if (!created.ok) {
				if (created.reason === 'before-installation') refused(created.reason);
				missing();
			}
			return { equipmentId, taskId: created.id };
		}
	},
	{
		name: 'link_maintenance_task',
		description:
			'Links an eligible open task from list_maintenance.unassigned to this device without creating another task.',
		method: 'POST',
		path: task + '/link',
		scope: 'write',
		readOnly: false,
		input: schema(visit, Object.keys(visit)),
		async run(context, input) {
			const id = String(input.id);
			const actor = await writable(context, id);
			const status = await linkTask(
				context.db,
				actor,
				id,
				String(input.equipmentId),
				String(input.taskId)
			);
			if (status !== 'linked') refused(status);
			return { equipmentId: input.equipmentId, taskId: input.taskId };
		}
	},
	{
		name: 'record_maintenance_visit',
		description:
			'Records or corrects an order, visit and inspection report (Prüfprotokoll), preserving omitted fields. Does not send an order or complete the task. Upload proof with propertyId, equipmentId and taskId.',
		method: 'POST',
		path: task + '/visit',
		scope: 'write',
		readOnly: false,
		input: schema({ ...visit, ...order, clear: clear(order) }, Object.keys(visit)),
		async run(context, input) {
			const id = String(input.id);
			const equipmentId = String(input.equipmentId);
			const taskId = String(input.taskId);
			const actor = await writable(context, id);
			const current = await getVisit(context.db, actor.accountId, id, equipmentId, taskId);
			if (!current) missing();
			if (!input.clear && !Object.keys(order).some((key) => key in input))
				invalid('Choose an order or report field to change.');
			const data = checked(parseVisit(fields(input, current, order)));
			const status = await saveVisit(context.db, actor, id, equipmentId, taskId, data);
			if (status !== 'saved') refused(status);
			return { equipmentId, taskId, ...data };
		}
	},
	{
		name: 'set_maintenance_done',
		description:
			'Completes or reopens the inspection. Completion schedules a repeating task’s next visit. Reopening removes an unused follow-up.',
		method: 'POST',
		path: task + '/done',
		scope: 'write',
		readOnly: false,
		destructive: true,
		input: schema({ ...visit, done: flag('True to complete, false to reopen.') }, [
			...Object.keys(visit),
			'done'
		]),
		async run(context, input) {
			const id = String(input.id);
			const actor = await writable(context, id);
			const taskId = String(input.taskId);
			const done = input.done === true;
			if (!(await getVisit(context.db, actor.accountId, id, String(input.equipmentId), taskId)))
				missing();
			if (!(await setDone(context.db, actor, taskId, done))) missing();
			return { taskId, done };
		}
	}
];
