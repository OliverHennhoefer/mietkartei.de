import { error, json } from '@sveltejs/kit';
import { DEMO } from '$app/env/private';
import { redeleteAccounts } from '#lib/server/accounts.ts';
import { refreshIndexForReminders } from '#lib/server/consumer-price-index.ts';
import { sendDueDeadlineMails } from '#lib/server/deadline-mails.ts';
import { purgeFeedbackSends } from '#lib/server/feedback.ts';
import { isJobRequest } from '#lib/server/jobs.ts';
import { deleteExpired } from '#lib/server/lettings.ts';
import { sendDueNotifications } from '#lib/server/notifications.ts';
import { purgeDiscarded, backUpDocuments } from '#lib/server/document-safety.ts';
import { backfillDocumentTexts } from '#lib/server/document-text.ts';
import { checkForUpdates } from '#lib/server/updates.ts';
import type { RequestHandler } from './$types';

// The scheduled jobs (the weekly Fristenübersicht, the day's Hinweise, deleting Mietinteressenten
// whose retention period is over, deleting again accounts a restore brought back, emptying the
// trash of documents, purging old feedback rate-limit rows, indexing older documents for search,
// copying documents to the backup bucket, checking for newer self-hosted releases and, on the node
// target, the daily copy of the database and the documents), posted every hour by server.js or
// worker.js; see #lib/server/jobs.ts. Any other request gets 404, like a page that does not exist.
// The demo sends nothing, and its accounts are deleted after a day anyway.
export const POST: RequestHandler = async ({ locals, request }) => {
	if (!isJobRequest(request)) error(404, 'Not found');
	if (DEMO) {
		return json({
			indexFetches: 0,
			deadlineMails: 0,
			notifications: 0,
			deletedApplicants: 0,
			redeletedAccounts: 0,
			purgedDocuments: 0,
			purgedFeedbackSends: 0,
			indexedDocuments: 0,
			backedUpDocuments: 0,
			backedUpDatabase: 0,
			checkedUpdates: 0
		});
	}
	// Each job on its own: one that fails is logged and reported, and the others still run, so a
	// failing deletion does not hold back the mails and a failing mail keeps no data past its
	// deletion date. The deletions come first.
	const failed: string[] = [];
	const run = async (name: string, job: () => Promise<number>): Promise<number> => {
		try {
			return await job();
		} catch (cause) {
			console.error(`[jobs] ${name} failed:`, cause);
			failed.push(name);
			return 0;
		}
	};
	const deletedApplicants = await run('deletedApplicants', () => deleteExpired(locals.db));
	const redeletedAccounts = await run('redeletedAccounts', () => redeleteAccounts(locals.db));
	const purgedDocuments = await run('purgedDocuments', () => purgeDiscarded(locals.db));
	const purgedFeedbackSends = await run('purgedFeedbackSends', () => purgeFeedbackSends(locals.db));
	const indexedDocuments = await run('indexedDocuments', () => backfillDocumentTexts(locals.db));
	const indexFetches = await run('indexFetches', () => refreshIndexForReminders(locals.db));
	const deadlineMails = await run('deadlineMails', () => sendDueDeadlineMails(locals.db));
	const notifications = await run('notifications', () => sendDueNotifications(locals.db));
	const backedUpDocuments = await run('backedUpDocuments', () => backUpDocuments(locals.db));
	// After the deletions, so a copy holds nothing past its deletion date.
	const backedUpDatabase =
		__DEPLOY_TARGET__ === 'node'
			? await run('backedUpDatabase', async () => {
					const { backUpDatabase } = await import('#lib/server/db/daily-backup.ts');
					return backUpDatabase(locals.db);
				})
			: 0;
	const checkedUpdates = await run('checkedUpdates', () => checkForUpdates(locals.db));
	return json(
		{
			indexFetches,
			deadlineMails,
			notifications,
			deletedApplicants,
			redeletedAccounts,
			purgedDocuments,
			purgedFeedbackSends,
			indexedDocuments,
			backedUpDocuments,
			backedUpDatabase,
			checkedUpdates,
			...(failed.length > 0 ? { failed } : {})
		},
		// The caller logs any answer that is not 2xx.
		{ status: failed.length > 0 ? 500 : 200 }
	);
};
