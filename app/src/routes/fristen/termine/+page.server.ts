import { fail, redirect } from '@sveltejs/kit';
import { parseAppointment } from '#lib/forms/appointments.ts';
import {
	appointmentSummary,
	createAppointment,
	listAppointments
} from '#lib/server/appointments.ts';
import { listProperties } from '#lib/server/properties.ts';
import { auditContext, requireAccount } from '#lib/server/session.ts';
import { getTask } from '#lib/server/tasks.ts';
import type { Actions, PageServerLoad } from './$types';

// Terminvergabe overview: open and closed self-service booking actions (e.g. smoke detector checks,
// maintenance, meter readings). ?neu opens the create dialog; creating opens the new detail page.

export const load: PageServerLoad = async ({ locals, url }) => {
	const accountId = requireAccount(locals);
	const taskId = url.searchParams.get('wartung');
	const [appointments, properties, task] = await Promise.all([
		listAppointments(locals.db, accountId),
		listProperties(locals.db, accountId),
		taskId ? getTask(locals.db, accountId, taskId) : undefined
	]);
	return {
		appointments: appointments.map(appointmentSummary),
		// The booking page is public. Do not copy serial numbers, notes or unit details.
		maintenancePropertyId:
			task?.equipmentId && properties.some((property) => property.id === task.propertyId)
				? task.propertyId
				: null,
		properties: properties.map((property) => ({ id: property.id, name: property.name })),
		defaultContact: locals.user?.email ?? ''
	};
};

export const actions: Actions = {
	create: async ({ request, locals }) => {
		const result = parseAppointment(await request.formData());
		if (!result.ok) return fail(400, { errors: result.errors, values: result.values });
		const created = await createAppointment(locals.db, auditContext(locals), result.data);
		if (!created.ok) {
			return fail(400, {
				errors: { propertyId: 'Dieses Objekt gibt es nicht.' },
				values: {
					title: result.data.title,
					propertyId: result.data.propertyId ?? '',
					contact: result.data.contact ?? '',
					note: result.data.note ?? ''
				}
			});
		}
		redirect(303, `/fristen/termine/${created.id}`);
	}
};
