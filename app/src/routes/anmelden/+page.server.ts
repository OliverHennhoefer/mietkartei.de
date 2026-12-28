import { fail, redirect } from '@sveltejs/kit';
import { returnPath } from '#lib/return-path.ts';
import { createSession, hasUsers, signIn, sessionCookieName } from '#lib/server/auth.ts';
import { registrationOffered, registrationRule } from '#lib/server/registration.ts';
import {
	startChallenge,
	finishChallenge,
	hasActiveChallenge,
	CHALLENGE_SECONDS
} from '#lib/server/second-factor.ts';
import { setSessionCookie } from '#lib/server/session.ts';
import type { Actions, PageServerLoad } from './$types';

/**
 * Where to go after signing in: ?weiter=<path>, e.g. back to the consent page of an app. Only paths
 * of this app, so a link cannot send someone elsewhere.
 */
function nextPath(url: URL): string {
	return returnPath(url.searchParams.get('weiter')) ?? '/';
}

export const load: PageServerLoad = async ({ locals, url, cookies }) => {
	if (locals.user) redirect(303, nextPath(url));
	// A new instance has no users yet; the first one has to register.
	if (!(await hasUsers(locals.db))) redirect(303, '/registrieren');
	const challengeCookie = sessionCookieName(url) + '-factor';
	const cookie = { path: '/', secure: url.protocol === 'https:' };
	if (url.searchParams.has('neu')) {
		cookies.delete(challengeCookie, cookie);
		const clean = new URLSearchParams(url.searchParams);
		clean.delete('neu');
		const query = clean.toString();
		redirect(303, query ? `/anmelden?${query}` : '/anmelden');
	}
	const token = cookies.get(challengeCookie);
	const factor = token ? await hasActiveChallenge(locals.db, token) : false;
	if (token && !factor) cookies.delete(challengeCookie, cookie);
	return { registration: registrationOffered(await registrationRule(locals.db)), factor };
};

export const actions: Actions = {
	default: async (event) => {
		const form = await event.request.formData();
		const challengeCookie = sessionCookieName(event.url) + '-factor';
		const cookie = { path: '/', secure: event.url.protocol === 'https:' };
		if (form.has('code')) {
			const token = event.cookies.get(challengeCookie);
			const code = form.get('code');
			const result =
				token && typeof code === 'string' && code.length <= 40
					? await finishChallenge(event.locals.db, token, code)
					: { status: 'expired' as const };
			if (result.status === 'invalid') return fail(400, { factor: true, wrongCode: true });
			event.cookies.delete(challengeCookie, cookie);
			if (result.status === 'locked') return fail(429, { locked: true });
			if (result.status !== 'ok') return fail(400, { expired: true });
			const session = await createSession(event.locals.db, result.userId);
			setSessionCookie(event, session.token, session.expiresAt);
			redirect(303, nextPath(event.url));
		}
		const email = form.get('email');
		const password = form.get('password');
		if (typeof email !== 'string' || typeof password !== 'string' || !email || !password) {
			return fail(400, { email: typeof email === 'string' ? email : '', invalid: true });
		}

		// No account has a longer address or password; refused before they are counted or hashed.
		if (email.length > 254 || password.length > 200) {
			return fail(400, { email: '', invalid: true });
		}

		// Five wrong passwords within fifteen minutes lock the address for fifteen minutes.
		const result = await signIn(event.locals.db, email, password);
		if (!result.ok) {
			if (result.reason === 'locked') return fail(429, { email, invalid: false, locked: true });
			return fail(400, { email, invalid: true });
		}

		const challenge = await startChallenge(event.locals.db, result.userId);
		if (challenge) {
			event.cookies.set(challengeCookie, challenge, {
				...cookie,
				httpOnly: true,
				sameSite: 'strict',
				maxAge: CHALLENGE_SECONDS
			});
			return { factor: true };
		}
		const session = await createSession(event.locals.db, result.userId);
		setSessionCookie(event, session.token, session.expiresAt);
		redirect(303, nextPath(event.url));
	}
};
