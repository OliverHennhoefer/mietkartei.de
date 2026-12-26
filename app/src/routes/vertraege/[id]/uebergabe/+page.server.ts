import { error, fail, redirect } from '@sveltejs/kit';
import { formId, stringValues } from '#lib/forms/fields.ts';
import { storedMimeType } from '#lib/domain/documents.ts';
import { documentErrorMessage, parseDocumentUpload } from '#lib/forms/documents.ts';
import { storeDocument } from '#lib/server/documents.ts';
import { getLease } from '#lib/server/leases.ts';
import { today } from '#lib/dates.ts';
import { MAX_KEYS, MAX_ROOMS, protocolDefaults } from '#lib/domain/handover.ts';
import { parseHandover } from '#lib/forms/handover.ts';
import type { HandoverKind } from '#lib/server/db/schema.ts';
import {
	deleteHandover,
	handoverConflicts,
	handoverMeters,
	handoverPhotos,
	handoverReadings,
	listHandovers,
	saveHandover
} from '#lib/server/handovers.ts';
import { meterLabel } from '#lib/server/operating-costs/meters.ts';
import { auditContext, requireAccount } from '#lib/server/session.ts';
import type { Actions, PageServerLoad } from './$types';

// The "Übergabe" tab: the Übergabeprotokolle for moving in and out. ?protokoll=einzug or
// ?protokoll=auszug opens the form of one, prefilled from what is stored, else for the move-out
// from the move-in. The lease comes from the layout.

function kindOf(value: FormDataEntryValue | null): HandoverKind | null {
	return value === 'einzug' ? 'move_in' : value === 'auszug' ? 'move_out' : null;
}

export const load: PageServerLoad = async ({ locals, parent, url }) => {
	const accountId = requireAccount(locals);
	const { lease } = await parent();
	const [protocols, photos] = await Promise.all([
		listHandovers(locals.db, accountId, lease.id),
		handoverPhotos(locals.db, accountId, lease.id)
	]);
	const editing = kindOf(url.searchParams.get('protokoll'));
	const day = today();
	// The form proposes the lease's start or end, or today while that is still ahead.
	const proposed = editing === 'move_out' ? lease.endDate : lease.startDate;
	const date =
		(editing && protocols[editing]?.date) ?? (proposed && proposed <= day ? proposed : day);
	const unitIds = [lease.unitId, ...lease.extraUnits.map((unit) => unit.id)];
	// All meters of the units: the page shows those in use on the date as it is typed.
	const meters = editing ? await handoverMeters(locals.db, accountId, unitIds) : [];
	const [nearby, moveIn, moveOut] = await Promise.all([
		handoverReadings(
			locals.db,
			accountId,
			meters.map((meter) => meter.id),
			date
		),
		handoverConflicts(locals.db, accountId, editing === 'move_in' ? undefined : protocols.move_in),
		handoverConflicts(locals.db, accountId, editing === 'move_out' ? undefined : protocols.move_out)
	]);
	return {
		protocols,
		conflicts: { move_in: moveIn, move_out: moveOut },
		photos,
		nearby: Object.fromEntries(nearby),
		editing,
		form: editing
			? {
					date,
					...protocolDefaults(protocols[editing], protocols.move_in, lease.unit.rooms),
					attendees: protocols[editing]?.attendees ?? '',
					notes: protocols[editing]?.notes ?? '',
					readings: Object.fromEntries(
						(protocols[editing]?.readings ?? []).map((reading) => [reading.meterId, reading.value])
					)
				}
			: null,
		meters: meters.map((meter) => ({
			id: meter.id,
			label: meterLabel(meter),
			unit: meter.unit,
			installedAt: meter.installedAt,
			removedAt: meter.removedAt
		})),
		maxRooms: MAX_ROOMS,
		maxKeys: MAX_KEYS,
		today: day
	};
};

export const actions: Actions = {
	photo: async ({ request, locals, params }) => {
		const context = auditContext(locals);
		const lease = await getLease(locals.db, context.accountId, params.id);
		if (!lease) error(404, 'Diesen Mietvertrag gibt es nicht.');
		const form = await request.formData();
		const handoverId = formId(form, 'handoverId');
		if (!handoverId) error(400, 'Bitte wähle ein Übergabeprotokoll.');
		const parsed = parseDocumentUpload(form);
		if (!parsed.ok) return fail(400, { photoError: Object.values(parsed.errors)[0] });
		const { file, name } = parsed.data;
		const bytes = new Uint8Array(await file.arrayBuffer());
		const mimeType = storedMimeType(file.type, bytes);
		if (!['image/jpeg', 'image/png', 'image/webp'].includes(mimeType)) {
			return fail(400, { photoError: 'Bitte wähle ein Foto im Format JPEG, PNG oder WebP.' });
		}
		const result = await storeDocument(locals.db, context, {
			name,
			mimeType,
			bytes,
			handoverId,
			links: { leaseId: lease.id, propertyId: lease.property.id }
		});
		if (!result.ok) return fail(400, { photoError: documentErrorMessage(result.reason) });
		redirect(303, `/vertraege/${lease.id}/uebergabe`);
	},

	save: async ({ request, locals, params }) => {
		const form = await request.formData();
		const kind = kindOf(form.get('art'));
		if (!kind) return fail(400, { message: 'Unbekanntes Protokoll.' });
		const meterIds = [...form.keys()]
			.filter((name) => name.startsWith('reading-'))
			.map((name) => name.slice('reading-'.length));
		const result = parseHandover(form, meterIds);
		if (!result.ok) return fail(400, { errors: result.errors, values: result.values });
		const saved = await saveHandover(locals.db, auditContext(locals), params.id, kind, result.data);
		if (!saved) error(404, 'Diesen Mietvertrag gibt es nicht.');
		if (!saved.ok) {
			// The form keeps what was typed.
			const values = stringValues(form);
			return fail(400, { message: saved.message, values });
		}
		redirect(303, `/vertraege/${params.id}/uebergabe`);
	},

	delete: async ({ request, locals, params }) => {
		const kind = kindOf((await request.formData()).get('art'));
		if (!kind || !(await deleteHandover(locals.db, auditContext(locals), params.id, kind))) {
			return fail(404, { message: 'Dieses Protokoll gibt es nicht.' });
		}
		redirect(303, `/vertraege/${params.id}/uebergabe`);
	}
};
