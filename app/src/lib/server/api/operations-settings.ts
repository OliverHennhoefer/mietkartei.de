import { parseLandlord } from '../../forms/auth';
import { getLandlord, updateLandlord } from '../accounts';
import type { AuditContext } from '../audit';
import { calendarPath, createCalendarFeed, deleteCalendarFeed, getCalendarFeed } from '../calendar';
import { memberRoles, type MemberRole } from '../db/schema';
import {
	changeRole,
	listAccountUsers,
	listPendingInvitations,
	revokeInvitation
} from '../invitations';
import {
	getNotificationSettings,
	NOTIFICATION_HOURS,
	setNotificationTiming
} from '../notifications';
import { ApiError } from './errors';
import { flag, id, integer, oneOf, text } from './fields';
import { schema, type InputObject } from './input';
import type { ApiContext, Operation } from './operations';
import { ownershipOperations } from './operations-ownership';
import { senderOperations } from './operations-senders';

function audit({ caller }: ApiContext): AuditContext {
	return { accountId: caller.user.accountId, userId: caller.user.id };
}

const confirm = flag('Set true only after the account owner has confirmed the change.');
function confirmed(input: InputObject) {
	if (input.confirm !== true)
		throw new ApiError(400, 'confirmation_required', 'Confirm the change with the owner first.');
}

// Owner access here requires its own opt-in. Keys, credentials, login and billing changes
// deliberately stay in the app. A response never exposes a saved webhook URL or push endpoint.
export const settingsOperations: Operation[] = [
	{
		name: 'get_account_settings',
		description:
			'Returns the landlord sender block, your notification timing and channel types, and the calendar link status. Requires owner management access.',
		method: 'GET',
		path: '/settings',
		scope: 'manage',
		readOnly: true,
		input: schema(),
		async run({ db, caller }) {
			const { accountId, id: userId } = caller.user;
			const [landlord, settings, calendar] = await Promise.all([
				getLandlord(db, accountId),
				getNotificationSettings(db, userId),
				getCalendarFeed(db, accountId, userId)
			]);
			return {
				landlord,
				notifications: {
					hour: settings.hour,
					weekends: settings.weekends,
					channels: settings.channels
						.filter((row) => row.accountId === accountId)
						.map(({ kind, urgentOnly, details }) => ({ kind, urgentOnly, details }))
				},
				calendar
			};
		}
	},
	{
		name: 'update_landlord',
		description:
			'Changes the sender block for letters and statements. Omitted fields keep their values.',
		method: 'POST',
		path: '/settings/landlord',
		scope: 'manage',
		readOnly: false,
		input: schema({
			landlordName: text('Name on correspondence.'),
			street: text('Street and number.'),
			postalCode: text('Five digit postal code.', 10),
			city: text('City.')
		}),
		async run(context, input) {
			if (!Object.keys(input).length)
				throw new ApiError(400, 'invalid_input', 'Provide at least one sender field.');
			const current = await getLandlord(context.db, context.caller.user.accountId);
			const form = new FormData();
			for (const [key, value] of Object.entries({ ...current, ...input }))
				if (value !== null) form.set(key, String(value));
			const result = parseLandlord(form);
			if (!result.ok)
				throw new ApiError(400, 'invalid_input', Object.values(result.errors).join(' '));
			await updateLandlord(context.db, audit(context), result.data);
			return result.data;
		}
	},
	{
		name: 'set_notification_timing',
		description:
			'Changes your reminder delivery hour in Europe/Berlin and whether reminders also go out on weekends.',
		method: 'POST',
		path: '/settings/notifications/timing',
		scope: 'manage',
		readOnly: false,
		input: schema(
			{
				hour: integer('Hour in Germany.', NOTIFICATION_HOURS.min, NOTIFICATION_HOURS.max),
				weekends: flag('Deliver on Saturday and Sunday too.')
			},
			['hour', 'weekends']
		),
		async run(context, input) {
			await setNotificationTiming(
				context.db,
				context.caller.user.id,
				Number(input.hour),
				input.weekends === true,
				audit(context)
			);
			return { ok: true };
		}
	},
	{
		name: 'create_calendar_link',
		description:
			'Replaces your calendar subscription link. The previous URL stops working. Treat the new URL as secret.',
		method: 'POST',
		path: '/settings/calendar',
		scope: 'manage',
		readOnly: false,
		destructive: true,
		input: schema({ confirm }, ['confirm']),
		async run(context, input) {
			confirmed(input);
			const token = await createCalendarFeed(context.db, audit(context));
			return { linkUrl: context.origin + calendarPath(token) };
		}
	},
	{
		name: 'revoke_calendar_link',
		description: 'Disables your calendar subscription link.',
		method: 'POST',
		path: '/settings/calendar/revoke',
		scope: 'manage',
		readOnly: false,
		destructive: true,
		input: schema({ confirm }, ['confirm']),
		async run(context, input) {
			confirmed(input);
			if (!(await deleteCalendarFeed(context.db, audit(context))))
				throw new ApiError(404, 'not_found', 'There is no active calendar link.');
			return { ok: true };
		}
	},
	{
		name: 'list_account_access',
		description:
			'Lists users, roles and invitations in this account. Requires owner management access.',
		method: 'GET',
		path: '/settings/access',
		scope: 'manage',
		readOnly: true,
		input: schema(),
		async run({ db, caller }) {
			const [users, invitations] = await Promise.all([
				listAccountUsers(db, caller.user.accountId),
				listPendingInvitations(db, caller.user.accountId)
			]);
			return { users, invitations };
		}
	},
	{
		name: 'change_member_role',
		description:
			'Changes an existing member to manager (may write) or viewer (read only). Cannot change the owner. Ask the owner before changing access.',
		method: 'POST',
		path: '/settings/members/{id}/role',
		scope: 'manage',
		readOnly: false,
		destructive: true,
		input: schema({ id: id('member'), role: oneOf(memberRoles, 'New role.'), confirm }, [
			'id',
			'role',
			'confirm'
		]),
		async run(context, input) {
			confirmed(input);
			const result = await changeRole(
				context.db,
				audit(context),
				String(input.id),
				input.role as MemberRole
			);
			if (result === 'missing') throw new ApiError(404, 'not_found', 'Member not found.');
			if (result === 'owner' || result === 'self')
				throw new ApiError(400, 'refused', 'The owner cannot be changed here.');
			return { ok: true, id: input.id, changed: result === 'changed' };
		}
	},
	{
		name: 'revoke_invitation',
		description: 'Revokes an open invitation. The invitation link stops working.',
		method: 'POST',
		path: '/settings/invitations/{id}/revoke',
		scope: 'manage',
		readOnly: false,
		destructive: true,
		input: schema({ id: id('invitation'), confirm }, ['id', 'confirm']),
		async run(context, input) {
			confirmed(input);
			if (!(await revokeInvitation(context.db, audit(context), String(input.id))))
				throw new ApiError(404, 'not_found', 'Invitation not found.');
			return { ok: true, id: input.id };
		}
	},
	...ownershipOperations,
	...senderOperations,
	{
		name: 'download_account_export',
		description:
			'Streams a full ZIP backup containing the account data and documents. Requires a separate owner export key.',
		method: 'GET',
		path: '/exports/account',
		scope: 'export',
		readOnly: true,
		restOnly: true,
		input: schema(),
		async run(context) {
			const { accountExportResponse } = await import('../export-response');
			return accountExportResponse(context.db, audit(context));
		}
	}
];
