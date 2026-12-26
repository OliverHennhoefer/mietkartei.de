import { error, fail, redirect } from '@sveltejs/kit';
import { today } from '#lib/dates.ts';
import { documentErrorMessage, parseDocumentUpload } from '#lib/forms/documents.ts';
import { formId } from '#lib/forms/fields.ts';
import { parseEquipment, parsePlan, parseVisit } from '#lib/forms/maintenance.ts';
import { storeDocument } from '#lib/server/documents.ts';
import {
	deleteEquipment,
	getEquipment,
	getVisit,
	linkTask,
	listMaintenance,
	maintenanceTask,
	saveEquipment,
	saveVisit
} from '#lib/server/maintenance.ts';
import { listUnits } from '#lib/server/properties.ts';
import { serviceProviderOptions } from '#lib/server/service-providers.ts';
import { auditContext, requireAccount } from '#lib/server/session.ts';
import { createTask, setDone } from '#lib/server/tasks.ts';
import type { Actions, PageServerLoad, RequestEvent } from './$types';

export const load: PageServerLoad = async ({ locals, parent }) => {
	const accountId = requireAccount(locals);
	const { property } = await parent();
	const [maintenance, units, providers] = await Promise.all([
		listMaintenance(locals.db, accountId, property.id),
		listUnits(locals.db, accountId, property.id),
		serviceProviderOptions(locals.db, accountId)
	]);
	return {
		...maintenance,
		units: units.map(({ id, name }) => ({ id, name })),
		providers,
		today: today()
	};
};

function missing(): never {
	error(404, 'Das Gerät oder die Aufgabe gehört nicht zu diesem Objekt.');
}

function saved(propertyId: string): never {
	redirect(303, '/objekte/' + propertyId + '/wartung');
}

const providerError = 'Diesen Dienstleister gibt es nicht.';
async function save({ request, locals, params }: RequestEvent, creating: boolean) {
	const form = await request.formData();
	const id = creating ? null : (formId(form) ?? missing());
	const result = parseEquipment(form, creating);
	if (!result.ok) return fail(400, { errors: result.errors, values: result.values });
	const status = await saveEquipment(
		locals.db,
		auditContext(locals),
		params.id,
		id,
		result.data.input,
		result.data.schedule
	);
	if (status === 'missing') missing();
	if (status === 'before-installation')
		return fail(400, {
			errors: {
				installedOn: 'Der Einbau liegt nach einer Fälligkeit oder einer ausgeführten Wartung.'
			},
			values: result.values
		});
	if (status === 'unit')
		return fail(400, {
			errors: { unitId: 'Diese Einheit gehört nicht zum Objekt.' },
			values: result.values
		});
	if (status === 'provider')
		return fail(400, { errors: { serviceProviderId: providerError }, values: result.values });
	saved(params.id);
}

export const actions: Actions = {
	create: (event) => save(event, true),
	update: (event) => save(event, false),
	delete: async ({ request, locals, params }) => {
		const id = formId(await request.formData()) ?? missing();
		if (!(await deleteEquipment(locals.db, auditContext(locals), params.id, id))) missing();
		saved(params.id);
	},
	plan: async ({ request, locals, params }) => {
		const form = await request.formData();
		const id = formId(form) ?? missing();
		const context = auditContext(locals);
		const device = await getEquipment(locals.db, context.accountId, params.id, id);
		if (!device) missing();
		const result = parsePlan(form);
		if (!result.ok) return fail(400, { errors: result.errors, values: result.values });
		const task = maintenanceTask(device, params.id, id, result.data);
		const created = await createTask(locals.db, context, { ...task, title: result.data.title });
		if (!created.ok && created.reason === 'before-installation') {
			return fail(400, {
				errors: { dueDate: 'Die Wartung kann nicht vor dem Einbau liegen.' },
				values: result.values
			});
		}
		if (!created.ok) missing();
		saved(params.id);
	},
	link: async ({ request, locals, params }) => {
		const form = await request.formData();
		const id = formId(form) ?? missing();
		const taskId = formId(form, 'taskId') ?? missing();
		const status = await linkTask(locals.db, auditContext(locals), params.id, id, taskId);
		if (status === 'missing') missing();
		if (status === 'before-installation')
			return fail(400, {
				errors: { taskId: 'Diese Aufgabe liegt vor dem Einbau des Geräts.' },
				values: { taskId }
			});
		saved(params.id);
	},
	visit: async ({ request, locals, params }) => {
		const form = await request.formData();
		const id = formId(form) ?? missing();
		const taskId = formId(form, 'taskId') ?? missing();
		const result = parseVisit(form);
		if (!result.ok) return fail(400, { errors: result.errors, values: result.values });
		const status = await saveVisit(
			locals.db,
			auditContext(locals),
			params.id,
			id,
			taskId,
			result.data
		);
		if (status === 'missing') missing();
		if (status === 'before-installation')
			return fail(400, {
				errors: { performedOn: 'Die Ausführung liegt vor dem Einbau.' },
				values: result.values
			});
		if (status === 'provider-required')
			return fail(400, {
				errors: { serviceProviderId: 'Wähle den beauftragten Betrieb.' },
				values: result.values
			});
		if (status === 'provider')
			return fail(400, { errors: { serviceProviderId: providerError }, values: result.values });
		saved(params.id);
	},
	done: async ({ request, locals, params }) => {
		const form = await request.formData();
		const id = formId(form) ?? missing();
		const taskId = formId(form, 'taskId') ?? missing();
		const context = auditContext(locals);
		if (!(await getVisit(locals.db, context.accountId, params.id, id, taskId))) missing();
		if (!(await setDone(locals.db, context, taskId, form.get('done') === 'true'))) missing();
		saved(params.id);
	},
	upload: async ({ request, locals, params }) => {
		const form = await request.formData();
		const id = formId(form) ?? missing();
		const taskId = form.has('taskId') ? (formId(form, 'taskId') ?? missing()) : null;
		const context = auditContext(locals);
		const device = await getEquipment(locals.db, context.accountId, params.id, id);
		if (
			!device ||
			(taskId && !(await getVisit(locals.db, context.accountId, params.id, id, taskId)))
		)
			missing();
		const result = parseDocumentUpload(form);
		if (!result.ok) return fail(400, { errors: result.errors, values: result.values });
		const { file, name } = result.data;
		const stored = await storeDocument(locals.db, context, {
			name,
			mimeType: file.type,
			bytes: new Uint8Array(await file.arrayBuffer()),
			links: { propertyId: params.id, taskId, equipmentId: taskId ? null : id }
		});
		if (!stored.ok)
			return fail(400, { errors: { file: documentErrorMessage(stored.reason) }, values: { name } });
		saved(params.id);
	}
};
