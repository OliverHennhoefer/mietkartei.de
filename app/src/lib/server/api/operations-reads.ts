import { appointmentLinkStatus, appointmentShareLink } from '../appointment-links';
import {
	appointmentNoticeParagraphs,
	appointmentSummary,
	getAppointment,
	listAppointments,
	listAppointmentSlots
} from '../appointments';
import { listAuditLog } from '../audit';
import { listBankAccounts } from '../bank/accounts';
import { listRules } from '../bank/rules';
import { listPolicies } from '../insurance';
import { getLetting, listApplicants, listLettings } from '../lettings';
import { listCircles } from '../operating-costs';
import { getMeter, listReadings } from '../operating-costs/meters';
import { getProperty } from '../properties';
import { listViewingSlots } from '../viewings';
import { ApiError } from './errors';
import { schema } from './input';
import type { Operation } from './operations';

// Reading what the writes of operations-records.ts and operations-workflows.ts need ids of and
// the other reads do not show: insurance, billing circles, bank accounts and rules, meter reading
// history, general appointments, the Neuvermietung and the audit log.

const id = (what: string) => ({ type: 'string' as const, description: `The id of the ${what}.` });

function notFound(what: string): never {
	throw new ApiError(404, 'not_found', `${what} not found.`);
}

/** A record without the hashes of its secret links, which say nothing to a reader. */
function withoutTokens<T extends object>(record: T): Partial<T> {
	return Object.fromEntries(
		Object.entries(record).filter(([key]) => !key.endsWith('TokenHash'))
	) as Partial<T>;
}

export const readOperations: Operation[] = [
	{
		name: 'list_insurance_policies',
		description:
			'Lists the insurance policies of a property with kind, insurer, premium and renewal. Amounts are integer euro cents.',
		method: 'GET',
		path: '/properties/{id}/insurance',
		scope: 'read',
		readOnly: true,
		input: schema({ id: id('property') }, ['id']),
		async run({ db, caller }, input) {
			const { accountId } = caller.user;
			if (!(await getProperty(db, accountId, String(input.id)))) notFound('Property');
			return listPolicies(db, accountId, String(input.id));
		}
	},
	{
		name: 'list_billing_circles',
		description:
			'Lists the billing circles (Abrechnungskreise) with their units, of one property or of all.',
		method: 'GET',
		path: '/billing-circles',
		scope: 'read',
		readOnly: true,
		input: schema({ propertyId: { type: 'string', description: 'Only of this property.' } }),
		run: ({ db, caller }, input) =>
			listCircles(db, caller.user.accountId, input.propertyId as string | undefined)
	},
	{
		name: 'list_bank_accounts',
		ownerOnly: true,
		description:
			'Lists the bank accounts (Bankkonten) of the landlord with name, IBAN, BIC, last import date and newest booking date. Only for the owner of the account.',
		method: 'GET',
		path: '/bank-accounts',
		scope: 'read',
		readOnly: true,
		input: schema(),
		run({ db, caller }) {
			// Bankverbindungen are the owner's business, as on /bank/konten: a Mitverwalter does not
			// see them there, so not through a key or the assistant either.
			if (caller.user.role !== 'owner')
				throw new ApiError(
					403,
					'forbidden',
					'Only the owner of the account sees its bank accounts.'
				);
			return listBankAccounts(db, caller.user.accountId);
		}
	},
	{
		name: 'list_bank_rules',
		description:
			'Lists the rules that assign bank transactions to a lease or a contra account by a pattern.',
		method: 'GET',
		path: '/bank-rules',
		scope: 'read',
		readOnly: true,
		input: schema(),
		run: ({ db, caller }) => listRules(db, caller.user.accountId)
	},
	{
		name: 'list_meter_readings',
		description:
			'Lists the reading history (Zählerstände) of one meter, newest first, with reading id, date, value, estimated flag and note. Use list_meters first to get the meter id.',
		method: 'GET',
		path: '/meters/{id}/readings',
		scope: 'read',
		readOnly: true,
		input: schema({ id: id('meter') }, ['id']),
		async run({ db, caller }, input) {
			const { accountId } = caller.user;
			const meter = await getMeter(db, accountId, String(input.id));
			if (!meter) notFound('Meter');
			return { meter, readings: await listReadings(db, accountId, meter.id) };
		}
	},
	{
		name: 'list_audit_log',
		description:
			'Lists activity log entries (Protokoll), newest first, showing who changed what and when. Only the owner sees bank account, statement import, API key, invitation and co-owner entries. For older entries, pass the last id as beforeId with the same filters until a page is shorter than the limit.',
		method: 'GET',
		path: '/audit-log',
		scope: 'read',
		readOnly: true,
		input: schema({
			entity: {
				type: 'string',
				description: 'Only entries of this entity type (e.g. "lease", "payment", "property").'
			},
			entityId: { type: 'string', description: 'Only entries about this record.' },
			beforeId: {
				type: 'string',
				description:
					'Continue after this audit entry. Unknown or filtered-out ids return an empty page.'
			},
			limit: {
				type: 'integer',
				minimum: 1,
				maximum: 100,
				description: 'Maximum entries to return (default 30).'
			}
		}),
		run: ({ db, caller }, input) =>
			listAuditLog(db, caller.user.accountId, {
				hideOwnerEntries: caller.user.role !== 'owner',
				entity: input.entity as string | undefined,
				entityId: input.entityId as string | undefined,
				beforeId: input.beforeId as string | undefined,
				limit: (input.limit as number | undefined) ?? 30
			})
	},
	{
		name: 'list_appointments',
		description:
			'Lists self-service appointment schedules (Terminvergaben) for maintenance, meter readings etc., with property, slot and booking counts, remaining places in upcoming slots and link status. Use get_appointment for times and bookings.',
		method: 'GET',
		path: '/appointments',
		scope: 'read',
		readOnly: true,
		input: schema({
			propertyId: { type: 'string', description: 'Only schedules for this property.' }
		}),
		async run({ db, caller }, input) {
			const rows = await listAppointments(db, caller.user.accountId);
			return rows
				.filter((row) => !input.propertyId || row.propertyId === input.propertyId)
				.map(appointmentSummary);
		}
	},
	{
		name: 'get_appointment',
		description:
			'Returns a Terminvergabe with its time slots (Zeitfenster, Europe/Berlin), limits and occupancy. Only slots with an active link, past=false and free>0 are bookable. Use list_appointments to find the id.',
		method: 'GET',
		path: '/appointments/{id}',
		scope: 'read',
		readOnly: true,
		input: schema(
			{
				id: id('appointment schedule'),
				date: { type: 'string', format: 'date', description: 'Only slots on this day.' },
				includeBookings: {
					type: 'boolean',
					description:
						'Include guest names, contact details and notes per slot only when needed. Defaults to false.'
				},
				includeNoticeText: {
					type: 'boolean',
					description: 'Include the printable notice text without the QR code or booking URL.'
				},
				includeBookingUrl: {
					type: 'boolean',
					description:
						'Include the public bookingUrl for sharing, null if inactive. Defaults to false.'
				}
			},
			['id']
		),
		async run({ db, caller, origin }, input) {
			const { accountId } = caller.user;
			const appointment = await getAppointment(db, accountId, String(input.id));
			if (!appointment) notFound('Appointment');
			const now = new Date();
			const slots = await listAppointmentSlots(db, accountId, appointment.id, now);
			// A date filter narrows the result, never the lifetime of the public link.
			const { linkActive, linkExpired } = appointmentLinkStatus(appointment, slots, now);
			const bookingUrl = input.includeBookingUrl
				? (await appointmentShareLink(db, appointment, slots, origin, now)).bookingUrl
				: undefined;
			return {
				id: appointment.id,
				title: appointment.title,
				property: appointment.property,
				contact: appointment.contact,
				note: appointment.note,
				closedAt: appointment.closedAt,
				linkActive,
				linkExpired,
				bookingUrl,
				hasCustomNotice: appointment.noticeText !== null,
				noticeText: input.includeNoticeText
					? appointmentNoticeParagraphs(appointment, slots, linkActive).join('\n\n')
					: undefined,
				slots: slots
					.filter((slot) => !input.date || slot.startsAt.slice(0, 10) === input.date)
					.map((slot) => ({
						id: slot.id,
						startsAt: slot.startsAt,
						minutes: slot.minutes,
						capacity: slot.capacity,
						free: slot.free,
						past: slot.past,
						bookingCount: slot.booked.length,
						booked: input.includeBookings ? slot.booked : undefined
					}))
			};
		}
	},
	{
		name: 'list_lettings',
		description:
			'Lists the Neuvermietungen: the unit, the terms offered and how many applicants are at which status. closedAt is set once it ended.',
		method: 'GET',
		path: '/lettings',
		scope: 'read',
		readOnly: true,
		input: schema(),
		run: async ({ db, caller }) =>
			(await listLettings(db, caller.user.accountId)).map(withoutTokens)
	},
	{
		name: 'get_letting',
		description:
			'Returns a Neuvermietung with its applicants (with their self-disclosure, status and proofs) and its viewing slots with the bookings. Amounts are integer euro cents.',
		method: 'GET',
		path: '/lettings/{id}',
		scope: 'read',
		readOnly: true,
		input: schema({ id: id('letting') }, ['id']),
		async run({ db, caller }, input) {
			const { accountId } = caller.user;
			const letting = await getLetting(db, accountId, String(input.id));
			if (!letting) notFound('Letting');
			const [applicants, slots] = await Promise.all([
				listApplicants(db, accountId, letting.id),
				listViewingSlots(db, accountId, letting.id)
			]);
			return {
				...withoutTokens(letting),
				applicants: applicants.map(withoutTokens),
				slots
			};
		}
	}
];
