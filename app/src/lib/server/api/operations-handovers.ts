import { today } from '../../dates';
import { EXACT_READING_DAYS } from '../../domain/consumption';
import { MAX_KEYS, MAX_ROOMS, protocolDefaults } from '../../domain/handover';
import { handoverKinds, roomConditions, type HandoverKind, type RoomCondition } from '../db/schema';
import {
	deleteHandover,
	handoverConflicts,
	handoverMeters,
	handoverPhotos,
	handoverReadings,
	handoverReport,
	handoverSignatures,
	listHandovers,
	saveHandover,
	type HandoverInput,
	type HandoverRow
} from '../handovers';
import { getLease } from '../leases';
import { meterLabel } from '../operating-costs/meters';
import { pdfResponse, renderReport } from '../pdf';
import { auditContextOf } from './audit';
import { ApiError } from './errors';
import { date, flag, id, integer, number, oneOf, text } from './fields';
import { schema, type InputObject } from './input';
import type { Operation } from './operations';
import { optionalText } from './optional-text';

const route = '/leases/{id}/handovers/{kind}';
const protocol = {
	id: id('lease from list_leases'),
	kind: oneOf(handoverKinds, 'Move-in (Einzug) or move-out (Auszug).')
};
const required = ['id', 'kind'];

/** Adjust only the requested parts. A different day needs fresh readings, even on a partial edit. */
function handoverInput(input: InputObject, stored?: HandoverRow): HandoverInput {
	const day = (input.date as string | undefined) ?? stored?.date;
	const rooms =
		(input.rooms as InputObject[] | undefined)?.map((room) => ({
			name: String(room.name),
			condition: room.condition as RoomCondition,
			note: (room.note as string | undefined) ?? null
		})) ?? stored?.rooms;
	if (!day || !rooms)
		throw new ApiError(400, 'invalid_input', 'A new handover requires "date" and "rooms".');
	if (stored?.readings.length && day !== stored.date && input.readings === undefined) {
		throw new ApiError(
			400,
			'invalid_input',
			'Pass readings for the new handover date, or [] if none were taken.'
		);
	}
	const keys =
		(input.keys as InputObject[] | undefined)?.map((key) => ({
			label: String(key.label),
			count: Number(key.count)
		})) ??
		stored?.keys ??
		[];
	const readings = (input.readings as InputObject[] | undefined) ?? [];
	const byMeter = Object.fromEntries(
		readings.map((row) => [String(row.meterId), Number(row.value)])
	);
	if (Object.keys(byMeter).length !== readings.length) {
		throw new ApiError(400, 'invalid_input', 'Pass each meter only once in "readings".');
	}
	return {
		date: day,
		attendees: optionalText(input, 'attendees', 'clearAttendees', stored?.attendees ?? null),
		rooms,
		keys,
		readings: input.readings === undefined ? undefined : byMeter,
		notes: optionalText(input, 'notes', 'clearNotes', stored?.notes ?? null)
	};
}

export const handoverOperations: Operation[] = [
	{
		name: 'get_handover',
		description: `Returns one Übergabeprotokoll of a lease, or protocol=null before creation. Includes photo document ids, room and key suggestions, conflicts with recorded meter readings, and meters in use on date with the nearest reading within ${EXACT_READING_DAYS} days. Suggestions and nearby readings are not observations. Confirm them before save_handover.`,
		method: 'GET',
		path: route,
		scope: 'read',
		readOnly: true,
		input: schema(
			{
				...protocol,
				date: date(
					'Check meters on this day. Defaults to the protocol date or proposed handover day.'
				)
			},
			required
		),
		async run({ db, caller }, input) {
			const { accountId } = caller.user;
			const lease = await getLease(db, accountId, String(input.id));
			if (!lease) throw new ApiError(404, 'not_found', 'Diesen Mietvertrag gibt es nicht.');
			const kind = input.kind as HandoverKind;
			const protocols = await listHandovers(db, accountId, lease.id);
			const stored = protocols[kind];
			const proposed = kind === 'move_in' ? lease.startDate : lease.endDate;
			const day = today();
			const date = String(
				input.date ?? stored?.date ?? (proposed && proposed <= day ? proposed : day)
			);
			const meters = await handoverMeters(
				db,
				accountId,
				[lease.unitId, ...lease.extraUnits.map((unit) => unit.id)],
				date
			);
			const [nearby, conflicts, photos, signatures] = await Promise.all([
				handoverReadings(
					db,
					accountId,
					meters.map((meter) => meter.id),
					date
				),
				handoverConflicts(db, accountId, stored),
				handoverPhotos(db, accountId, lease.id),
				handoverSignatures(db, accountId, lease.id)
			]);
			return {
				leaseId: lease.id,
				kind,
				date,
				protocol: stored ?? null,
				moveInDate: protocols.move_in?.date ?? null,
				moveOutDate: protocols.move_out?.date ?? null,
				suggestions: protocolDefaults(stored, protocols.move_in, lease.unit.rooms),
				meters: meters.map((meter) => ({
					id: meter.id,
					unitId: meter.unitId,
					label: meterLabel(meter),
					unit: meter.unit,
					nearby: nearby.get(meter.id) ?? null
				})),
				conflicts,
				photos: photos.filter((photo) => photo.handoverId === stored?.id),
				signatures: signatures
					.filter((signature) => signature.handoverId === stored?.id)
					.map(({ id, role, name, createdAt }) => ({ id, role, name, createdAt }))
			};
		}
	},
	{
		name: 'save_handover',
		description:
			'Creates or edits the move-in or move-out Übergabeprotokoll. Read get_handover first. Creation needs date and rooms. Omitted fields stay unchanged on edits. Each supplied list fully replaces that part of the protocol. New meter readings are also saved to the meters. Changing the date requires resubmitting any readings. Editing a signed protocol removes existing digital signatures so they must be captured again. Does not send or sign anything.',
		method: 'POST',
		path: route,
		scope: 'write',
		readOnly: false,
		destructive: true,
		input: schema(
			{
				...protocol,
				date: date('Actual handover day, no later than today.'),
				attendees: text('People present at the handover.', 300),
				clearAttendees: flag('Remove the saved attendee list.'),
				rooms: {
					type: 'array',
					description:
						'All inspected rooms with their actual condition. Match the move-in names for comparison.',
					minItems: 1,
					maxItems: MAX_ROOMS,
					items: schema(
						{
							name: text('Room, e.g. Küche.', 100),
							condition: oneOf(roomConditions, 'Observed condition.'),
							note: text('Damage or other observations.', 500)
						},
						['name', 'condition']
					)
				},
				keys: {
					type: 'array',
					description: 'All types of keys handed over. [] clears the list.',
					maxItems: MAX_KEYS,
					items: schema(
						{ label: text('What the key opens.', 100), count: integer('How many.', 0, 99) },
						['label', 'count']
					)
				},
				readings: {
					type: 'array',
					description:
						'Actual meter readings on date. [] removes them from the protocol only. Readings on the meters remain.',
					items: schema(
						{
							meterId: id('meter from get_handover'),
							value: number('Reading in the meter’s own unit.', 0, 1_000_000_000)
						},
						['meterId', 'value']
					)
				},
				notes: text('Other agreements or observations.', 4000),
				clearNotes: flag('Remove the saved notes.')
			},
			required
		),
		async run({ db, caller }, input) {
			const context = auditContextOf(caller);
			const leaseId = String(input.id);
			const kind = input.kind as HandoverKind;
			const stored = (await listHandovers(db, context.accountId, leaseId))[kind];
			const saved = await saveHandover(db, context, leaseId, kind, handoverInput(input, stored));
			if (!saved) throw new ApiError(404, 'not_found', 'Diesen Mietvertrag gibt es nicht.');
			if (!saved.ok) throw new ApiError(400, 'refused', saved.message);
			return { ok: true, handoverId: saved.id, leaseId, kind };
		}
	},
	{
		name: 'delete_handover',
		description:
			'Deletes the move-in or move-out Übergabeprotokoll of this lease. Meter readings remain on the meters and photographs remain as lease documents.',
		method: 'POST',
		path: route + '/delete',
		scope: 'write',
		readOnly: false,
		destructive: true,
		input: schema(protocol, required),
		async run({ db, caller }, input) {
			const deleted = await deleteHandover(
				db,
				auditContextOf(caller),
				String(input.id),
				input.kind as HandoverKind
			);
			if (!deleted) throw new ApiError(404, 'not_found', 'Dieses Protokoll gibt es nicht.');
			return { ok: true };
		}
	},
	{
		name: 'download_handover_pdf',
		description: 'Downloads the Übergabeprotokoll as a PDF to print and sign. REST only.',
		method: 'GET',
		path: route + '/pdf',
		scope: 'read',
		readOnly: true,
		restOnly: true,
		input: schema(protocol, required),
		async run({ db, caller }, input) {
			const result = await handoverReport(
				db,
				caller.user.accountId,
				String(input.id),
				input.kind as HandoverKind
			);
			if (!result) throw new ApiError(404, 'not_found', 'Dieses Protokoll gibt es nicht.');
			return pdfResponse(await renderReport(result.report), result.filename);
		}
	}
];
