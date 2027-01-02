import { error, redirect } from '@sveltejs/kit';
import type { Handle, HandleServerError } from '@sveltejs/kit/hooks';
import { DEMO, E2E } from '$app/env/private';
import { validateSession } from '#lib/server/auth.ts';
import { AMOUNT_INPUT_FIELD } from '#lib/forms/fields.ts';
import type { AmountInput } from '#lib/money.ts';
import { enforceBilling } from '#lib/server/billing.ts';
import { isCrossSiteForm } from '#lib/server/csrf.ts';
import { enforceRole } from '#lib/server/roles.ts';
import { allowFormRedirect, applySecurityHeaders } from '#lib/server/security-headers.ts';
import { deleteSessionCookie, getSessionToken, setSessionCookie } from '#lib/server/session.ts';
import { isConflictError } from '#lib/server/db/errors.ts';
import { getDatabase } from '#lib/server/db/index.ts';
import { getAuthLimiter } from '#lib/server/rate-limit/index.ts';

/** Paths that work without signing in. Everything else redirects to the sign-in page. */
const publicPaths = new Set([
	'/anmelden',
	'/registrieren',
	'/passwort-vergessen',
	// Stripe's deliveries carry a signature instead of a session.
	'/api/webhooks/stripe',
	// Inbound email deliveries authenticate with INBOUND_EMAIL_SECRET instead of a session.
	'/api/inbound-email',
	// Posted by server.js or worker.js with a token of the process instead of a session.
	'/api/jobs',
	// The central endpoint for the feedback of self-hosted instances, posted by their servers.
	'/api/feedback',
	'/health',
	'/robots.txt',
	// Fetched by the browser without the session cookie when the app is added to the home screen.
	'/manifest.webmanifest',
	// Checks the request before anything else and sends visitors to sign in with a way back.
	'/oauth/authorize'
]);
const publicPrefixes = [
	'/registrieren/',
	'/passwort-zuruecksetzen/',
	'/einladung/',
	'/e-mail-bestaetigen/',
	// Calendar apps subscribe without a session; the token in the path is the credential.
	'/api/calendar/',
	// Mietinteressenten fill in the Selbstauskunft and book viewings; the token in the path is the
	// credential.
	'/selbstauskunft/',
	'/besichtigung/',
	// Guests book general appointments (Terminvergabe) with the booking code or personal token.
	'/termin/',
	'/t/',
	// Tenants open their Mieterportal the same way.
	'/mieterportal/'
];

/**
 * Paths whose posts check a password, hash a new one, create an account or send a reset mail,
 * counted per client address: the forms above, the pages of registration, reset and invitation
 * links, and the account deletion, which asks for the password again. The Selbstauskunft and
 * booking links count too: anyone who has them may post, without an account.
 */
const authPaths = new Set([
	'/anmelden',
	'/demo',
	'/registrieren',
	'/passwort-vergessen',
	'/einstellungen/konto'
]);
const authPrefixes = [
	'/registrieren/',
	'/passwort-zuruecksetzen/',
	'/einladung/',
	'/e-mail-bestaetigen/',
	'/selbstauskunft/',
	'/besichtigung/'
];

/**
 * The bucket a post counts toward, or null for one that is not limited. Mieterportal and general
 * appointment booking posts get their own: tenants often share the landlord's connection (family,
 * one house), and reporting readings or booking slots must not lock the landlord out of signing
 * in, nor the other way round. Chat and document extraction also have separate limits per user.
 */
function limitBucket(
	pathname: string
): 'auth' | 'portal' | 'appointment' | 'assistant' | 'extract' | null {
	if (pathname === '/assistent/auslesen') return 'extract';
	if (pathname.startsWith('/mieterportal/')) return 'portal';
	if (pathname.startsWith('/termin/')) return 'appointment';
	if (pathname === '/assistent' || pathname === '/assistent/aktion') return 'assistant';
	return isAuthPath(pathname) ? 'auth' : null;
}

function isAuthPath(pathname: string): boolean {
	return authPaths.has(pathname) || authPrefixes.some((prefix) => pathname.startsWith(prefix));
}

/**
 * The API and the MCP server authenticate with an API key in the Authorization header and answer
 * in JSON, never with the session cookie or a redirect; see #lib/server/api/request.ts. So do the
 * OAuth endpoints the apps call from their servers, and the OAuth metadata.
 */
function isApiPath(pathname: string): boolean {
	return (
		pathname === '/api/v1' ||
		pathname.startsWith('/api/v1/') ||
		pathname === '/mcp' ||
		pathname === '/oauth/token' ||
		pathname === '/oauth/register' ||
		pathname.startsWith('/.well-known/')
	);
}

function isPublic(pathname: string): boolean {
	// The demo has no sign-in: visitors start a demo account instead.
	if (DEMO) {
		return (
			pathname === '/demo' ||
			pathname === '/api/jobs' ||
			pathname === '/health' ||
			pathname === '/robots.txt' ||
			pathname === '/manifest.webmanifest'
		);
	}
	if (publicPaths.has(pathname)) return true;
	if (publicPrefixes.some((prefix) => pathname.startsWith(prefix))) return true;
	// Test-only endpoints, e.g. the seed. Only enabled by the end-to-end test server.
	return E2E && pathname.startsWith('/api/e2e/');
}

/**
 * Tells every form of the request how its user types amounts (forms/fields.ts). The setting of
 * the signed-in user decides, never a field the browser sent: a post without JavaScript, or one
 * built by hand, reads its amounts like any other. The form is read when the action asks for it.
 */
function markAmountInput(request: Request, style: AmountInput): void {
	const read = request.formData.bind(request);
	request.formData = async () => {
		const form = await read();
		if (style === 'datev') form.set(AMOUNT_INPUT_FIELD, style);
		else form.delete(AMOUNT_INPUT_FIELD);
		return form;
	};
}

export const handle: Handle = async ({ event, resolve }) => {
	if (isCrossSiteForm(event.request, event.url)) {
		return new Response(`Cross-site ${event.request.method} form submissions are forbidden`, {
			status: 403
		});
	}
	event.locals.db = await getDatabase();
	event.locals.user = undefined;
	event.locals.theme = 'system';
	if (isApiPath(event.url.pathname)) {
		const response = await resolve(event);
		// Answers hold personal data like signed-in pages, so they are not cached either.
		applySecurityHeaders(response.headers, {
			https: event.url.protocol === 'https:',
			signedIn: true
		});
		return response;
	}

	const token = getSessionToken(event);
	if (token) {
		const session = await validateSession(event.locals.db, token);
		if (session) {
			event.locals.user = session.user;
			event.locals.theme = session.theme;
			if (session.expiresAt) setSessionCookie(event, token, session.expiresAt);
		} else {
			deleteSessionCookie(event);
		}
	}

	if (!event.locals.user && !isPublic(event.url.pathname)) {
		redirect(303, DEMO ? '/demo' : '/anmelden');
	}
	// Counted with or without a session: a signed-in client can post to these actions as well.
	const bucket = event.request.method === 'POST' ? limitBucket(event.url.pathname) : null;
	if (bucket) {
		const limiter = await getAuthLimiter();
		const key =
			(bucket === 'assistant' || bucket === 'extract') && event.locals.user
				? `${bucket}:${event.locals.user.accountId}:${event.locals.user.id}`
				: `${bucket}:${event.getClientAddress()}`;
		if (!(await limiter.limit(key))) {
			if (bucket === 'extract' || bucket === 'assistant') {
				return new Response(
					JSON.stringify({
						ok: false,
						error: 'Zu viele KI-Anfragen in kurzer Zeit. Bitte warte eine Minute.'
					}),
					{
						status: 429,
						headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }
					}
				);
			}
			if (event.route.id === '/termin/[code]') {
				console.info('[appointment_booking] rejected', 'rate_limit');
			}
			error(429, 'Zu viele Versuche in kurzer Zeit. Bitte warte eine Minute.');
		}
	}
	if (
		event.request.method === 'POST' &&
		event.url.pathname.replace(/\/$/, '') === '/assistent/entwurf' &&
		event.locals.user
	) {
		const limiter = await getAuthLimiter();
		if (!(await limiter.limit(`draft:${event.locals.user.accountId}:${event.locals.user.id}`))) {
			error(429, 'Zu viele KI-Anfragen in kurzer Zeit. Bitte warte eine Minute.');
		}
	}
	// With BILLING_REQUIRED, an account without subscription after the trial may only read.
	if (event.locals.user) await enforceBilling(event);
	// Viewers only read.
	enforceRole(event);
	if (event.locals.user && event.request.method === 'POST') {
		markAmountInput(event.request, event.locals.user.amountInput);
	}
	// Rendered into the page, so the chosen colours show before any script runs; see app.css.
	const response = await resolve(event, {
		transformPageChunk: ({ html }) => html.replace('%theme%', event.locals.theme)
	});
	// Count only authentication failures so legitimate relay bursts are never throttled.
	if (
		event.url.pathname === '/api/inbound-email' &&
		event.request.method === 'POST' &&
		response.status === 401
	) {
		const limiter = await getAuthLimiter();
		if (!(await limiter.limit(`inbound:${event.getClientAddress()}`))) {
			const limited = new Response(
				JSON.stringify({
					error: 'Zu viele fehlgeschlagene Versuche. Bitte warte eine Minute.'
				}),
				{ status: 429, headers: { 'content-type': 'application/json' } }
			);
			applySecurityHeaders(limited.headers, {
				https: event.url.protocol === 'https:',
				signedIn: false
			});
			limited.headers.set('X-Robots-Tag', 'noindex, nofollow');
			return limited;
		}
	}
	applySecurityHeaders(response.headers, {
		https: event.url.protocol === 'https:',
		signedIn: Boolean(event.locals.user)
	});
	if (event.locals.formRedirectOrigin) {
		allowFormRedirect(response.headers, event.locals.formRedirectOrigin);
	}
	// Only the demo's start page belongs in search engines; see routes/robots.txt.
	if (!(DEMO && event.url.pathname === '/demo')) {
		response.headers.set('X-Robots-Tag', 'noindex, nofollow');
	}
	return response;
};

/**
 * Unknown errors are logged as by SvelteKit's default hook. A foreign key or unique violation means
 * another tab or person of the account changed, deleted or created the same thing meanwhile: a
 * conflict, and reloading resolves it, so it gets a message that says so instead of the generic one.
 */
export const handleError: HandleServerError = ({ kind, error }) => {
	if (kind !== 'unknown') return undefined;
	if (isConflictError(error)) {
		return {
			status: 409,
			message:
				'Die Änderung wurde nicht gespeichert, weil derselbe Eintrag gerade an anderer Stelle angelegt, geändert oder gelöscht wurde. Lade die Seite neu und versuche es noch einmal.'
		};
	}
	console.error(error);
	return undefined;
};
