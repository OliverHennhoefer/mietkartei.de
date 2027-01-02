// The worker of the cloudflare target: the app as built by adapter-cloudflare, plus a handler for
// the cron trigger of wrangler.jsonc. vite.config.ts renames the adapter's worker/index.js and puts
// this file in its place, so the import below is relative to .svelte-kit/cloudflare/worker/.
// The trigger starts the scheduled jobs (the weekly Fristenübersicht, the Hinweise) every hour
// through the app's own /api/jobs, with a token only this isolate knows; see
// src/lib/server/jobs.ts.
import app from './app-worker.js';

const MAX_INBOUND_EMAIL_BYTES = 20 * 1024 * 1024;

export default {
	fetch: app.fetch,
	async scheduled(controller, env, ctx) {
		const token = [...crypto.getRandomValues(new Uint8Array(32))]
			.map((byte) => byte.toString(16).padStart(2, '0'))
			.join('');
		globalThis.__mietkartei_job_token = token;
		// The app takes its origin from the first request of an isolate and only uses it to read
		// its own files, which it does not; the host here is never asked.
		const request = new Request('https://jobs.invalid/api/jobs', {
			method: 'POST',
			// Not a form post, so the CSRF check of the hook lets it through.
			headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
			body: '{}'
		});
		ctx.waitUntil(
			(async () => {
				try {
					const response = await app.fetch(request, env, ctx);
					if (!response.ok) {
						const body = await response.text().catch(() => '');
						console.error(`[jobs] /api/jobs answered ${response.status}${body ? `: ${body}` : ''}`);
						throw new Error(`/api/jobs answered ${response.status}`);
					}
				} finally {
					if (globalThis.__mietkartei_job_token === token) delete globalThis.__mietkartei_job_token;
				}
			})()
		);
	},
	async email(message, env, ctx) {
		const secret =
			typeof env.INBOUND_EMAIL_SECRET === 'string' ? env.INBOUND_EMAIL_SECRET.trim() : '';
		if (secret.length < 32) {
			message.setReject('Inbound email is not configured.');
			return;
		}
		if (typeof message.rawSize === 'number' && message.rawSize > MAX_INBOUND_EMAIL_BYTES) {
			message.setReject('Email exceeds the maximum size.');
			return;
		}
		const request = new Request('https://inbound.invalid/api/inbound-email', {
			method: 'POST',
			headers: {
				authorization: `Bearer ${secret}`,
				'content-type': 'message/rfc822',
				'x-inbound-email-to': message.to
			},
			body: message.raw,
			duplex: 'half'
		});
		const response = await app.fetch(request, env, ctx);
		if (!response.ok) {
			const body = await response.text().catch(() => '');
			console.error(
				`[inbound-email] /api/inbound-email answered ${response.status}${body ? `: ${body}` : ''}`
			);
			if (response.status === 404) {
				message.setReject('Unknown recipient address.');
			} else if (response.status === 403 || response.status === 413) {
				message.setReject('Email rejected.');
			} else if (response.status === 507) {
				message.setReject('Account storage quota exceeded.');
			} else {
				throw new Error(`/api/inbound-email answered ${response.status}`);
			}
		}
	}
};
