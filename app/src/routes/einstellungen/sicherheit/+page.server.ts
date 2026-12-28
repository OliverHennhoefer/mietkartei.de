import { fail, error } from '@sveltejs/kit';
import { confirmPassword } from '#lib/server/auth.ts';
import {
	disableFactor,
	enableFactor,
	factorEnabled,
	factorStatus,
	regenerateRecoveryCodes,
	setupAvailable,
	startSetup
} from '#lib/server/second-factor.ts';
import { getSessionToken, requireUser } from '#lib/server/session.ts';
import type { Actions, PageServerLoad } from './$types';

const LOCKED = 'Zu viele Fehlversuche. Bitte warte 15 Minuten.';
const EXPIRED = 'Die Einrichtung ist abgelaufen. Beginne von vorn.';
const WRONG = 'Der Code ist ungültig oder schon verwendet. Probiere einen neuen Code.';

export const load: PageServerLoad = async ({ locals, setHeaders }) => {
	const { id, email } = requireUser(locals);
	setHeaders({ 'cache-control': 'private, no-store' });
	const status = await factorStatus(locals.db, id);
	return {
		email,
		enabled: status.enabled,
		readable: status.enabled ? status.readable : true,
		recoveryCount: status.enabled ? status.recoveryCount : 0,
		available: setupAvailable()
	};
};

export const actions: Actions = {
	setup: async (event) => {
		const { id: userId, accountId } = requireUser(event.locals);
		const session = getSessionToken(event);
		if (!session || !setupAvailable() || (await factorEnabled(event.locals.db, userId)))
			error(400, EXPIRED);
		const form = await event.request.formData();
		const check = await confirmPassword(
			event.locals.db,
			{ userId, accountId },
			String(form.get('password') ?? '').slice(0, 201)
		);
		if (check !== 'ok')
			return fail(400, { message: check === 'locked' ? LOCKED : 'Das Passwort stimmt nicht.' });
		return { setup: await startSetup(session, userId) };
	},
	enable: async (event) => {
		const { id: userId, accountId } = requireUser(event.locals);
		const session = getSessionToken(event);
		if (!session || !setupAvailable()) error(400, EXPIRED);
		const form = await event.request.formData();
		const result = await enableFactor(
			event.locals.db,
			{ userId, accountId },
			session,
			String(form.get('proof') ?? '').slice(0, 256),
			String(form.get('code') ?? '').slice(0, 41)
		);
		if (result.status === 'expired') return fail(400, { message: EXPIRED });
		if (result.status === 'invalid') return fail(400, { message: WRONG, setup: result.setup });
		return { codes: result.codes };
	},
	regenerate: async (event) => {
		const { id: userId, accountId } = requireUser(event.locals);
		const session = getSessionToken(event);
		if (!session) error(400, EXPIRED);
		const form = await event.request.formData();
		const check = await confirmPassword(
			event.locals.db,
			{ userId, accountId },
			String(form.get('password') ?? '').slice(0, 201)
		);
		if (check !== 'ok')
			return fail(400, { message: check === 'locked' ? LOCKED : 'Das Passwort stimmt nicht.' });
		const result = await regenerateRecoveryCodes(
			event.locals.db,
			{ userId, accountId },
			String(form.get('code') ?? '').slice(0, 41)
		);
		if (result.status !== 'ok')
			return fail(400, { message: result.status === 'locked' ? LOCKED : WRONG });
		return { codes: result.codes, regenerated: true };
	},
	disable: async (event) => {
		const { id: userId, accountId } = requireUser(event.locals);
		const session = getSessionToken(event);
		if (!session) error(400, EXPIRED);
		const form = await event.request.formData();
		const check = await confirmPassword(
			event.locals.db,
			{ userId, accountId },
			String(form.get('password') ?? '').slice(0, 201)
		);
		if (check !== 'ok')
			return fail(400, { message: check === 'locked' ? LOCKED : 'Das Passwort stimmt nicht.' });
		const result = await disableFactor(
			event.locals.db,
			{ userId, accountId },
			session,
			String(form.get('code') ?? '').slice(0, 41)
		);
		if (result !== 'ok') return fail(400, { message: result === 'locked' ? LOCKED : WRONG });
		return { disabled: true };
	}
};
