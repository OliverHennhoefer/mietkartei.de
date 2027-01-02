import { error, fail } from '@sveltejs/kit';
import { ORIGIN } from '$app/env/private';
import {
	parseLandlord,
	parsePasswordChange,
	parseProfile,
	parseSenderProfile,
	type PasswordChangeInput,
	type ProfileInput
} from '#lib/forms/auth.ts';
import type { FieldErrors } from '#lib/forms/fields.ts';
import { getLandlord, updateLandlord } from '#lib/server/accounts.ts';
import { changePassword, updateName } from '#lib/server/auth.ts';
import {
	deliverEmailChange,
	emailChangeMail,
	emailChangeNoticeMail,
	requestEmailChange
} from '#lib/server/email-changes.ts';
import { sendMail } from '#lib/server/mail.ts';
import { MAIL_LINKS_UNAVAILABLE, mailLinkOrigin } from '#lib/server/mail-links.ts';
import {
	createSenderProfile,
	deleteSenderProfile,
	listSenderProfiles,
	setDefaultSenderProfile,
	updateSenderProfile
} from '#lib/server/sender-profiles.ts';
import { auditContext, getSessionToken, requireUser } from '#lib/server/session.ts';
import type { Actions, PageServerLoad } from './$types';

// Forms on one page: name and address, password, default landlord sender block, and additional
// reusable sender profiles. Every answer names the form it belongs to, so the page shows errors
// and confirmations in place. A new address takes effect only through the link mailed to it (see
// email-changes.ts).

const LOCKED = 'Zu viele Fehlversuche. Bitte warte 15 Minuten.';
const MAIL_NOT_SENT =
	'Die Bestätigung konnte nicht verschickt werden. Deine Adresse bleibt unverändert; bitte versuche es später noch einmal.';

export const load: PageServerLoad = async ({ locals }) => {
	const user = requireUser(locals);
	const [landlord, senderProfiles] = await Promise.all([
		getLandlord(locals.db, user.accountId),
		listSenderProfiles(locals.db, user.accountId)
	]);
	return {
		user: { name: user.name, email: user.email },
		landlord,
		senderProfiles
	};
};

export const actions: Actions = {
	profile: async ({ request, locals, url }) => {
		const user = requireUser(locals);
		const result = parseProfile(await request.formData(), user.email);
		if (!result.ok) {
			return fail(400, { form: 'profile' as const, errors: result.errors, values: result.values });
		}
		const values = { name: result.data.name ?? '', email: result.data.email };
		let pendingEmail: string | undefined;
		if (result.data.email !== user.email) {
			const origin = mailLinkOrigin(url, ORIGIN, __DEPLOY_TARGET__);
			if (!origin) {
				console.warn('Email change refused: set ORIGIN to the public URL of mietkartei.');
				const errors: FieldErrors<ProfileInput> = { email: MAIL_LINKS_UNAVAILABLE };
				return fail(503, { form: 'profile' as const, errors, values });
			}
			const requested = await requestEmailChange(locals.db, auditContext(locals), result.data);
			if (!requested.ok) {
				const errors: FieldErrors<ProfileInput> =
					requested.reason === 'wrong-password'
						? { currentPassword: 'Das Passwort stimmt nicht.' }
						: requested.reason === 'locked'
							? { currentPassword: LOCKED }
							: requested.reason === 'email-taken'
								? { email: 'Für diese E-Mail-Adresse gibt es schon ein Zugangskonto.' }
								: requested.reason === 'too-many'
									? {
											email:
												'Du hast heute schon oft eine neue Adresse beantragt. Bitte versuche es morgen wieder.'
										}
									: { email: 'Dein Zugang wurde nicht gefunden. Bitte melde dich neu an.' };
				return fail(400, { form: 'profile' as const, errors, values });
			}
			// The token is in the mail only; the database holds its hash.
			const link = `${origin}/e-mail-bestaetigen/${requested.token}`;
			const sent = await deliverEmailChange(
				locals.db,
				requested.token,
				[
					emailChangeMail(requested.email, link),
					emailChangeNoticeMail(requested.previousEmail, requested.email)
				],
				(mail) => sendMail(locals.db, mail)
			);
			if (!sent) {
				const errors: FieldErrors<ProfileInput> = { email: MAIL_NOT_SENT };
				return fail(502, { form: 'profile' as const, errors, values });
			}
			pendingEmail = requested.email;
		}
		if (result.data.name !== user.name) {
			await updateName(locals.db, auditContext(locals), result.data.name);
		}
		return { form: 'profile' as const, saved: true, pendingEmail };
	},

	password: async (event) => {
		const { request, locals } = event;
		requireUser(locals);
		const result = parsePasswordChange(await request.formData());
		if (!result.ok) return fail(400, { form: 'password' as const, errors: result.errors });
		// The session of this browser stays; every other one is ended.
		const changed = await changePassword(locals.db, auditContext(locals), {
			currentPassword: result.data.currentPassword,
			password: result.data.password,
			keepToken: getSessionToken(event)
		});
		if (!changed.ok) {
			const errors: FieldErrors<PasswordChangeInput> = {
				currentPassword:
					changed.reason === 'wrong-password'
						? 'Das aktuelle Passwort stimmt nicht.'
						: changed.reason === 'locked'
							? LOCKED
							: 'Dein Zugang wurde nicht gefunden. Bitte melde dich neu an.'
			};
			return fail(400, { form: 'password' as const, errors });
		}
		return { form: 'password' as const, saved: true };
	},

	landlord: async ({ request, locals }) => {
		const result = parseLandlord(await request.formData());
		if (!result.ok) {
			return fail(400, { form: 'landlord' as const, errors: result.errors, values: result.values });
		}
		await updateLandlord(locals.db, auditContext(locals), result.data);
		return { form: 'landlord' as const, saved: true };
	},

	createSender: async ({ request, locals }) => {
		const result = parseSenderProfile(await request.formData());
		if (!result.ok) {
			return fail(400, {
				form: 'createSender' as const,
				errors: result.errors,
				values: result.values
			});
		}
		const created = await createSenderProfile(locals.db, auditContext(locals), result.data);
		return { form: 'createSender' as const, saved: true, id: created.id };
	},

	updateSender: async ({ request, locals }) => {
		const formData = await request.formData();
		const id = formData.get('id');
		if (typeof id !== 'string' || !id) {
			return fail(400, { form: 'updateSender' as const, error: 'Dieser Absender fehlt.' });
		}
		const result = parseSenderProfile(formData);
		if (!result.ok) {
			return fail(400, {
				form: 'updateSender' as const,
				id,
				errors: result.errors,
				values: result.values
			});
		}
		const updated = await updateSenderProfile(locals.db, auditContext(locals), id, result.data);
		if (updated === 'missing') error(404, 'Diesen Absender gibt es nicht.');
		return { form: 'updateSender' as const, id, saved: true };
	},

	defaultSender: async ({ request, locals }) => {
		const id = (await request.formData()).get('id');
		if (typeof id !== 'string' || !id) {
			return fail(400, { form: 'defaultSender' as const, error: 'Dieser Absender fehlt.' });
		}
		if (!(await setDefaultSenderProfile(locals.db, auditContext(locals), id))) {
			error(404, 'Diesen Absender gibt es nicht.');
		}
		return { form: 'defaultSender' as const, id, saved: true };
	},

	deleteSender: async ({ request, locals }) => {
		const id = (await request.formData()).get('id');
		if (typeof id !== 'string' || !id) {
			return fail(400, { form: 'deleteSender' as const, error: 'Dieser Absender fehlt.' });
		}
		const result = await deleteSenderProfile(locals.db, auditContext(locals), id);
		if (!result.ok) {
			if (result.reason === 'missing') error(404, 'Diesen Absender gibt es nicht.');
			return fail(409, {
				form: 'deleteSender' as const,
				id,
				error:
					result.reason === 'default'
						? 'Der Standard-Absender kann nicht gelöscht werden.'
						: 'Dieser Absender ist noch mindestens einem Objekt zugeordnet. Hebe die Zuordnung zuerst beim Objekt auf.'
			});
		}
		return { form: 'deleteSender' as const, deleted: true };
	}
};
