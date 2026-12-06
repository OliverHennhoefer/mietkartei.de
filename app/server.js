// Starts the node build (self-hosting). SvelteKit 3 derives the public origin from the request
// headers and assumes https, which would fail its CSRF check for form posts to this plain http
// server. So the origin is http plus the Host header by default, and ORIGIN states the public
// URL when the app runs behind a reverse proxy, e.g. one that terminates https.
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import process from 'node:process';

const origin = process.env.ORIGIN ? new URL(process.env.ORIGIN) : undefined;

// Read by build/handler.js when it is imported, so set them first.
process.env.PROTOCOL_HEADER = 'x-mietkartei-protocol';
if (origin) process.env.HOST_HEADER = 'x-mietkartei-host';
// Documents up to 10 MB are uploaded (and the bank import re-posts CSV files of up to 2 MB
// base64-encoded); the adapter's default limit of 512K would refuse them with 413.
process.env.BODY_SIZE_LIMIT ??= '12M';

const { handler } = await import('./build/handler.js');

const server = http.createServer((req, res) => {
	req.headers['x-mietkartei-protocol'] = origin ? origin.protocol.slice(0, -1) : 'http';
	if (origin) req.headers['x-mietkartei-host'] = origin.host;
	handler(req, res, () => {
		res.statusCode = 404;
		res.end('Not found');
	});
});

const host = process.env.HOST || '0.0.0.0';
const port = Number(process.env.PORT || 3000);

// The scheduled jobs (the weekly Fristenübersicht, the Hinweise), started once an hour through the app's own
// /api/jobs with a token only this process knows; see src/lib/server/jobs.ts.
const JOB_INTERVAL_MS = 60 * 60 * 1000;
globalThis.__mietkartei_job_token = randomBytes(32).toString('hex');
const jobHost = host === '0.0.0.0' ? '127.0.0.1' : host === '::' ? '::1' : host;

let jobsRunning = false;

async function runJobs() {
	if (jobsRunning) return;
	jobsRunning = true;
	try {
		const response = await fetch(
			`http://${jobHost.includes(':') ? `[${jobHost}]` : jobHost}:${port}/api/jobs`,
			{
				method: 'POST',
				// Not a form post, so the CSRF check of the hook lets it through.
				headers: {
					authorization: `Bearer ${globalThis.__mietkartei_job_token}`,
					'content-type': 'application/json'
				},
				body: '{}',
				signal: AbortSignal.timeout(5 * 60_000)
			}
		);
		if (!response.ok) console.error(`[jobs] /api/jobs answered ${response.status}`);
	} catch (error) {
		console.error('[jobs] /api/jobs failed:', error);
	} finally {
		jobsRunning = false;
	}
}

let jobStartTimer;
let jobIntervalTimer;

server.listen(port, host, () => {
	console.log(
		`Listening on http://${host}:${port}${origin ? ` (public origin ${origin.origin})` : ''}`
	);
	// Without ORIGIN the Host header of each request names the app, and anyone can send any Host,
	// so password reset mails only go out for requests to localhost.
	if (!origin) console.warn('ORIGIN is not set: password reset mails only work at localhost.');
	jobStartTimer = setTimeout(runJobs, 60_000).unref();
	jobIntervalTimer = setInterval(runJobs, JOB_INTERVAL_MS).unref();
});

function closeDatabase() {
	try {
		globalThis.__mietkartei_close_db?.();
	} catch (error) {
		console.error('Closing database failed:', error);
	}
}

let shuttingDown = false;
for (const signal of ['SIGINT', 'SIGTERM']) {
	process.on(signal, () => {
		if (shuttingDown) return;
		shuttingDown = true;
		clearTimeout(jobStartTimer);
		clearInterval(jobIntervalTimer);
		server.close(() => {
			closeDatabase();
			process.exit(0);
		});
		server.closeIdleConnections();
		setTimeout(() => {
			closeDatabase();
			process.exit(1);
		}, 10_000).unref();
	});
}
