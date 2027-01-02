import { error, redirect } from '@sveltejs/kit';
import { EnableBankingError } from '#lib/server/bank/enable-banking.ts';
import {
	bankSyncOffered,
	finishConnection,
	interactivePsuHeaders,
	listConnections,
	syncConnection,
	type PendingBankAuth
} from '#lib/server/bank/sync.ts';
import { auditContext, requireOwner } from '#lib/server/session.ts';
import type { PageServerLoad } from './$types';

const PENDING_COOKIE = 'bank_sync_pending';

function readPendingAuth(raw: string | undefined, state: string): PendingBankAuth | undefined {
	if (!raw) return undefined;
	try {
		const parsed = JSON.parse(raw) as {
			state?: string;
			aspspName?: string;
			aspspCountry?: string;
			validUntil?: string;
		};
		if (parsed.state !== state) return undefined;
		const fallback = parsed.validUntil ? new Date(parsed.validUntil) : undefined;
		return {
			aspspName: parsed.aspspName,
			aspspCountry: parsed.aspspCountry,
			fallbackValidUntil: fallback && !Number.isNaN(fallback.getTime()) ? fallback : undefined
		};
	} catch {
		return undefined;
	}
}

// Where the bank sends the landlord back after the authorization, with `code` and `state`, or
// with `error` when it was refused or cancelled. A working one stores the session and fetches
// the first transactions at once.

export const load: PageServerLoad = async ({ locals, url, request, getClientAddress, cookies }) => {
	const user = requireOwner(locals);
	if (!(await bankSyncOffered(locals.db, user.accountId))) {
		error(404, 'Für dieses Konto gibt es keinen Bankabruf.');
	}
	const state = url.searchParams.get('state') ?? '';
	const code = url.searchParams.get('code') ?? '';
	const pendingRaw = cookies.get(PENDING_COOKIE);
	cookies.delete(PENDING_COOKIE, { path: '/bank/abruf', secure: url.protocol === 'https:' });
	if (url.searchParams.get('error') || !state || !code) {
		return {
			message: 'Die Bank hat den Zugriff nicht freigegeben. Du kannst es erneut versuchen.'
		};
	}
	let outcome;
	try {
		outcome = await finishConnection(
			locals.db,
			auditContext(locals),
			state,
			code,
			new Date(),
			readPendingAuth(pendingRaw, state)
		);
	} catch (cause) {
		if (!(cause instanceof EnableBankingError)) throw cause;
		console.error(cause.message);
		return { message: 'Die Freigabe konnte nicht abgeschlossen werden. Bitte versuche es erneut.' };
	}
	if (!outcome.ok) {
		return {
			message:
				outcome.reason === 'iban'
					? `Die Freigabe enthält das Konto ${outcome.iban} nicht. Wähle bei der Bank genau dieses Konto aus.`
					: 'Dieser Link ist nicht mehr gültig. Richte den Bankabruf unter Bank → Konten neu ein.'
		};
	}
	const connections = await listConnections(locals.db, user.accountId);
	const linked = new Set(outcome.linkedBankAccountIds);
	const targets = connections.filter((connection) => linked.has(connection.bankAccountId));
	const psuHeaders = interactivePsuHeaders({ getClientAddress, request });
	const results = await Promise.allSettled(
		targets.map((connection) =>
			syncConnection(locals.db, auditContext(locals), connection, {
				force: true,
				psuHeaders
			})
		)
	);
	const primaryIndex = targets.findIndex((c) => c.bankAccountId === outcome.bankAccountId);
	const primaryFailed = primaryIndex >= 0 && results[primaryIndex].status === 'rejected';
	const anyFailed = results.some((result) => result.status === 'rejected');
	const params = new URLSearchParams();
	params.set('abruf', primaryFailed ? 'fehler' : anyFailed ? 'teilweise' : 'ok');
	if (outcome.linkedCount > 1) params.set('verknuepft', String(outcome.linkedCount));
	redirect(303, `/bank/konten?${params}`);
};
