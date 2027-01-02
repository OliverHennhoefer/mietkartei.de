import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBankAccount } from '#lib/server/bank/accounts.ts';
import { listConnections } from '#lib/server/bank/sync.ts';
import type { Database } from '#lib/server/db/index.ts';
import { contextA, managerA, outcome, routeEvent, testDatabase } from '#lib/server/testing.ts';
import { load as loadBank } from './+page.server';
import { load as loadCallback } from './abruf/+page.server';
import { actions as accountActions, load as loadAccounts } from './konten/+page.server';
import { actions as startActions, load as loadStart } from './konten/[id]/abruf/+page.server';

// The Bankabruf pages: picking the bank, coming back from it, and the column on the Konten tab.
// Enable Banking is a stubbed fetch that answers by "METHOD path".

const env = vi.hoisted(() => ({
	ENABLE_BANKING_APP_ID: 'app-unit',
	ENABLE_BANKING_PRIVATE_KEY: '',
	ENABLE_BANKING_API_BASE: 'http://enablebanking.test',
	BANK_SYNC_EMAILS: ''
}));
vi.mock('$app/env/private', async (original) => ({
	...(await original<Record<string, unknown>>()),
	get ENABLE_BANKING_APP_ID() {
		return env.ENABLE_BANKING_APP_ID;
	},
	get ENABLE_BANKING_PRIVATE_KEY() {
		return env.ENABLE_BANKING_PRIVATE_KEY;
	},
	get ENABLE_BANKING_API_BASE() {
		return env.ENABLE_BANKING_API_BASE;
	},
	get BANK_SYNC_EMAILS() {
		return env.BANK_SYNC_EMAILS;
	}
}));

const IBAN = 'DE02120300000000202051';

let db: Database;
let bankAccountId: string;
let answers: Record<string, (body: unknown, url: URL) => { status?: number; body: unknown }>;
let calls: string[];

beforeAll(async () => {
	const pair = await crypto.subtle.generateKey(
		{
			name: 'RSASSA-PKCS1-v1_5',
			modulusLength: 2048,
			publicExponent: new Uint8Array([1, 0, 1]),
			hash: 'SHA-256'
		},
		true,
		['sign', 'verify']
	);
	const der = await crypto.subtle.exportKey('pkcs8', pair.privateKey);
	env.ENABLE_BANKING_PRIVATE_KEY = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...new Uint8Array(der)))}\n-----END PRIVATE KEY-----`;
});

beforeEach(async () => {
	db = await testDatabase();
	const created = await createBankAccount(db, contextA, {
		name: 'Mietkonto',
		iban: IBAN,
		bic: null,
		holder: 'Oliver'
	});
	if (!created.ok) throw new Error('setup failed');
	bankAccountId = created.id;
	calls = [];
	answers = {
		'GET /aspsps': () => ({
			body: {
				aspsps: [
					{ name: 'Testbank', country: 'DE', bic: 'TESTDEFF' },
					{ name: 'Deutsche Kreditbank', country: 'DE', bic: 'BYLADEM1001' }
				]
			}
		}),
		'POST /auth': () => ({ body: { url: 'https://tilisy.enablebanking.com/auth?x=1' } }),
		'POST /sessions': () => ({
			body: {
				session_id: 'session-1',
				accounts: [{ uid: 'acc-1', account_id: { iban: IBAN } }],
				access: { valid_until: '2099-01-01T00:00:00Z' }
			}
		}),
		'DELETE /sessions/session-1': () => ({ body: {} }),
		'GET /accounts/acc-1/transactions': () => ({
			body: {
				transactions: [
					{
						entry_reference: 'ref-1',
						transaction_amount: { amount: '850.00', currency: 'EUR' },
						credit_debit_indicator: 'CRDT',
						booking_date: '2026-10-01',
						debtor: { name: 'Max Müller' },
						remittance_information: ['Miete Oktober']
					}
				]
			}
		})
	};
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string, init: RequestInit) => {
			const parsed = new URL(url);
			const call = `${init.method} ${parsed.pathname}`;
			calls.push(call);
			const body = init.body ? JSON.parse(String(init.body)) : undefined;
			const answer = answers[call]?.(body, parsed) ?? { status: 500, body: {} };
			return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200 });
		})
	);
	vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	env.ENABLE_BANKING_APP_ID = 'app-unit';
	env.BANK_SYNC_EMAILS = '';
});

function run(handler: (event: never) => unknown, options: Parameters<typeof routeEvent>[1] = {}) {
	return outcome(() => handler(routeEvent(db, options)));
}

/** Picks the Testbank and comes back from it with a code. */
async function connect() {
	expect(
		await run(startActions.start, { params: { id: bankAccountId }, form: { bank: 'Testbank' } })
	).toEqual({ redirect: 'https://tilisy.enablebanking.com/auth?x=1' });
	const [row] = await listConnections(db, 'a');
	return run(loadCallback, { url: `/bank/abruf?state=${row.state}&code=code-1` });
}

describe('bank/konten/[id]/abruf', () => {
	it('lists the banks sorted and preselects the bank by BIC', async () => {
		const page = await run(loadStart, { params: { id: bankAccountId } });
		expect(page).toMatchObject({
			data: {
				bankAccount: { id: bankAccountId, iban: 'DE02 1203 0000 0000 2020 51' },
				banks: ['Deutsche Kreditbank', 'Testbank'],
				unavailable: false
			}
		});
		expect(await run(loadStart, { params: { id: 'missing' } })).toMatchObject({ error: 404 });
	});

	it('says when the list of banks is not available', async () => {
		answers['GET /aspsps'] = () => ({ status: 503, body: { message: 'Down' } });
		expect(await run(loadStart, { params: { id: bankAccountId } })).toMatchObject({
			data: { banks: [], selected: null, unavailable: true }
		});
		expect(
			await run(startActions.start, { params: { id: bankAccountId }, form: { bank: 'Testbank' } })
		).toMatchObject({ fail: 502 });
	});

	it('refuses a bank that is not in the list and an authorization outside https', async () => {
		expect(
			await run(startActions.start, { params: { id: bankAccountId }, form: { bank: 'Nobank' } })
		).toMatchObject({ fail: 400 });
		answers['POST /auth'] = () => ({ body: { url: 'http://tilisy.enablebanking.com/auth' } });
		expect(
			await run(startActions.start, { params: { id: bankAccountId }, form: { bank: 'Testbank' } })
		).toMatchObject({ fail: 502 });
		answers['POST /auth'] = () => ({ body: { url: 'not a url' } });
		expect(
			await run(startActions.start, { params: { id: bankAccountId }, form: { bank: 'Testbank' } })
		).toMatchObject({ fail: 502 });
	});

	it('needs ORIGIN behind a public address', async () => {
		expect(
			await run(startActions.start, {
				url: 'https://mietkartei.example.org/bank/konten/x/abruf',
				params: { id: bankAccountId },
				form: { bank: 'Testbank' }
			})
		).toMatchObject({ fail: 503 });
	});

	it('is not there while the instance has no application', async () => {
		env.ENABLE_BANKING_APP_ID = '';
		expect(await run(loadStart, { params: { id: bankAccountId } })).toMatchObject({ error: 404 });
		expect(await run(loadCallback, { url: '/bank/abruf?state=x&code=y' })).toMatchObject({
			error: 404
		});
	});
});

describe('bank/abruf', () => {
	it('stores the session, fetches at once and goes back to the Konten tab', async () => {
		expect(await connect()).toEqual({ redirect: '/bank/konten?abruf=ok' });
		expect(calls).toContain('GET /accounts/acc-1/transactions');
		const page = (await run(loadAccounts, { url: '/bank/konten?abruf=ok' })) as {
			data: { sync: Record<string, { bank: string; active: boolean; lastSyncedAt: string }> };
		};
		expect(page.data.sync[bankAccountId]).toMatchObject({ bank: 'Testbank', active: true });
		expect(page.data.sync[bankAccountId].lastSyncedAt).toEqual(expect.any(String));
	});

	it('explains a refusal, a stale link, a missing IBAN and a failed session', async () => {
		expect(await run(loadCallback, { url: '/bank/abruf?error=access_denied' })).toMatchObject({
			data: { message: expect.stringContaining('nicht freigegeben') }
		});
		expect(await run(loadCallback, { url: '/bank/abruf?state=x&code=y' })).toMatchObject({
			data: { message: expect.stringContaining('nicht mehr gültig') }
		});

		answers['POST /sessions'] = () => ({ status: 400, body: { message: 'Bad code' } });
		await run(startActions.start, { params: { id: bankAccountId }, form: { bank: 'Testbank' } });
		const [row] = await listConnections(db, 'a');
		expect(await run(loadCallback, { url: `/bank/abruf?state=${row.state}&code=c` })).toMatchObject(
			{ data: { message: expect.stringContaining('nicht abgeschlossen') } }
		);

		answers['POST /sessions'] = () => ({
			body: { session_id: 'session-1', accounts: [{ uid: 'x', account_id: { iban: 'DE89' } }] }
		});
		expect(await run(loadCallback, { url: `/bank/abruf?state=${row.state}&code=c` })).toMatchObject(
			{ data: { message: expect.stringContaining('DE02 1203') } }
		);
	});
});

describe('bank/konten Bankabruf', () => {
	it('fetches now, and says when the bank does not deliver', async () => {
		expect(await run(accountActions.sync, { form: { id: bankAccountId } })).toMatchObject({
			fail: 400
		});
		await connect();
		expect(await run(accountActions.sync, { form: { id: bankAccountId } })).toEqual({
			data: { synced: { imported: 0, assigned: 0, invalid: 0 } }
		});
		answers['GET /accounts/acc-1/transactions'] = () => ({ status: 503, body: {} });
		expect(await run(accountActions.sync, { form: { id: bankAccountId } })).toMatchObject({
			fail: 502
		});
	});

	it('ends the Bankabruf and keeps it while the bank does not', async () => {
		await connect();
		answers['DELETE /sessions/session-1'] = () => ({ status: 503, body: {} });
		expect(await run(accountActions.end, { form: { id: bankAccountId } })).toMatchObject({
			fail: 502
		});
		answers['DELETE /sessions/session-1'] = () => ({ body: {} });
		expect(await run(accountActions.end, { form: { id: bankAccountId } })).toEqual({
			data: { ended: true }
		});
		expect(await run(accountActions.end, { form: { id: bankAccountId } })).toMatchObject({
			error: 404
		});
	});

	it('shows a Bankabruf that waits for the bank and knows no form without an id', async () => {
		await run(startActions.start, { params: { id: bankAccountId }, form: { bank: 'Testbank' } });
		const page = (await run(loadAccounts)) as { data: { sync: Record<string, unknown> } };
		expect(page.data.sync[bankAccountId]).toMatchObject({
			pending: true,
			active: false,
			validUntil: null,
			lastSyncedAt: null
		});
		expect(await run(accountActions.sync, { form: {} })).toMatchObject({ fail: 400 });
		expect(await run(accountActions.end, { form: {} })).toMatchObject({ error: 404 });
		expect(await run(accountActions.delete, { form: {} })).toMatchObject({ error: 404 });
	});

	it('ends the session at the bank with the bank account', async () => {
		await connect();
		calls = [];
		expect(await run(accountActions.delete, { form: { id: bankAccountId } })).toEqual({
			redirect: '/bank/konten'
		});
		expect(calls).toContain('DELETE /sessions/session-1');
	});

	it('has no Bankabruf for an account BANK_SYNC_EMAILS leaves out', async () => {
		env.BANK_SYNC_EMAILS = 'familie@example.org';
		expect(await run(loadAccounts)).toMatchObject({ data: { sync: null } });
		expect(await run(loadStart, { params: { id: bankAccountId } })).toMatchObject({ error: 404 });
		expect(await run(loadCallback, { url: '/bank/abruf?state=x&code=y' })).toMatchObject({
			error: 404
		});
		expect(await run(accountActions.sync, { form: { id: bankAccountId } })).toMatchObject({
			error: 404
		});
		env.BANK_SYNC_EMAILS = 'familie@example.org, a@example.org';
		expect(await run(loadAccounts)).toMatchObject({ data: { sync: {} } });
		expect(await run(loadStart, { params: { id: bankAccountId } })).toMatchObject({
			data: { banks: expect.any(Array) }
		});
	});

	it('shows managers no Bankabruf and has none without an application', async () => {
		expect(await run(loadAccounts, { user: managerA })).toMatchObject({
			data: { ownerOnly: true, sync: null }
		});
		env.ENABLE_BANKING_APP_ID = '';
		expect(await run(loadAccounts)).toMatchObject({ data: { sync: null } });
		expect(await run(accountActions.sync, { form: { id: bankAccountId } })).toMatchObject({
			error: 404
		});
		expect(await run(accountActions.end, { form: { id: bankAccountId } })).toMatchObject({
			error: 404
		});
	});

	it('defaults country from IBAN, switches EEA country and business PSU type, and validates inputs', async () => {
		const austrian = await createBankAccount(db, contextA, {
			name: 'Österreich',
			iban: 'AT611904300234573201',
			bic: null,
			holder: 'Oliver'
		});
		if (!austrian.ok) throw new Error('setup failed');
		const queries: string[] = [];
		const authBodies: unknown[] = [];
		answers['GET /aspsps'] = (_, url) => {
			queries.push(url.search);
			return {
				body: {
					aspsps: [{ name: 'Business Bank', country: url.searchParams.get('country') ?? 'DE' }]
				}
			};
		};
		answers['POST /auth'] = (body) => {
			authBodies.push(body);
			return { body: { url: 'https://tilisy.enablebanking.com/auth?biz=1' } };
		};
		expect(await run(loadStart, { params: { id: austrian.id } })).toMatchObject({
			data: { country: 'AT', psuType: 'personal', banks: ['Business Bank'] }
		});
		expect(queries[0]).toBe('?country=AT&psu_type=personal&service=AIS');

		expect(
			await run(loadStart, {
				params: { id: austrian.id },
				url: `/bank/konten/${austrian.id}/abruf?land=NL&kontotyp=business`
			})
		).toMatchObject({
			data: { country: 'NL', psuType: 'business' }
		});
		expect(queries[1]).toBe('?country=NL&psu_type=business&service=AIS');

		expect(
			await run(startActions.start, {
				params: { id: austrian.id },
				form: { bank: 'Business Bank', country: 'ZZ' }
			})
		).toMatchObject({ fail: 400 });
		expect(
			await run(startActions.start, {
				params: { id: austrian.id },
				form: { bank: 'Business Bank', psuType: 'invalid' }
			})
		).toMatchObject({ fail: 400 });
		expect(
			await run(startActions.start, {
				params: { id: austrian.id },
				form: { bank: 'Business Bank', country: 'NL', psuType: 'business' }
			})
		).toEqual({ redirect: 'https://tilisy.enablebanking.com/auth?biz=1' });
		expect(authBodies[0]).toMatchObject({
			aspsp: { name: 'Business Bank', country: 'NL' },
			psu_type: 'business'
		});
	});

	it('syncs all opted-in linked accounts on callback, passes verknuepft, forwards client IP and preserves shared sessions on delete', async () => {
		const second = await createBankAccount(db, contextA, {
			name: 'Rücklagen',
			iban: 'DE89370400440532013000',
			bic: null,
			holder: 'Oliver'
		});
		if (!second.ok) throw new Error('setup failed');
		answers['POST /sessions'] = () => ({
			body: {
				session_id: 'shared-1',
				accounts: [
					{ uid: 'acc-1', account_id: { iban: IBAN } },
					{ uid: 'acc-2', account_id: { iban: 'DE89370400440532013000' } }
				],
				access: { valid_until: '2099-01-01T00:00:00Z' }
			}
		});
		answers['GET /accounts/acc-2/transactions'] = () => ({ body: { transactions: [] } });
		answers['DELETE /sessions/shared-1'] = () => ({ body: {} });
		const seenHeaders: Record<string, string>[] = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init: RequestInit) => {
				const parsed = new URL(url);
				const call = `${init.method} ${parsed.pathname}`;
				calls.push(call);
				seenHeaders.push(init.headers as Record<string, string>);
				const body = init.body ? JSON.parse(String(init.body)) : undefined;
				const answer = answers[call]?.(body, parsed) ?? { status: 500, body: {} };
				return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200 });
			})
		);

		const jar = new Map<string, string>();
		await run(startActions.start, {
			params: { id: bankAccountId },
			form: { bank: 'Testbank', linkMultiple: 'on' },
			cookies: jar
		});
		expect(jar.get('bank_sync_pending')).toEqual(expect.any(String));
		const [pending] = await listConnections(db, 'a');
		expect(pending.state).toMatch(/^multi:/);
		expect(
			await run(loadCallback, {
				url: `/bank/abruf?state=${pending.state}&code=code-1`,
				clientAddress: '203.0.113.42',
				cookies: jar
			})
		).toEqual({ redirect: '/bank/konten?abruf=ok&verknuepft=2' });
		expect(jar.has('bank_sync_pending')).toBe(false);
		expect(calls).toContain('GET /accounts/acc-1/transactions');
		expect(calls).toContain('GET /accounts/acc-2/transactions');
		expect(seenHeaders.some((h) => h['psu-ip-address'] === '203.0.113.42')).toBe(true);

		expect(await run(loadAccounts, { url: '/bank/konten?abruf=ok&verknuepft=2' })).toMatchObject({
			data: { query: { abruf: 'ok', verknuepft: 2 } }
		});
		expect(await run(loadAccounts, { url: '/bank/konten?abruf=ok&verknuepft=1' })).toMatchObject({
			data: { query: { abruf: 'ok', verknuepft: null } }
		});

		// Deleting one account sharing the session keeps the remote session alive.
		calls = [];
		expect(await run(accountActions.delete, { form: { id: second.id } })).toEqual({
			redirect: '/bank/konten'
		});
		expect(calls).not.toContain('DELETE /sessions/shared-1');
		// Deleting the last account ends the remote session.
		expect(await run(accountActions.delete, { form: { id: bankAccountId } })).toEqual({
			redirect: '/bank/konten'
		});
		expect(calls).toContain('DELETE /sessions/shared-1');
	});

	it('handles partial and primary sync failures on callback and ignores malformed pending cookies', async () => {
		const second = await createBankAccount(db, contextA, {
			name: 'Rücklagen',
			iban: 'DE89370400440532013000',
			bic: null,
			holder: 'Oliver'
		});
		if (!second.ok) throw new Error('setup failed');
		answers['POST /sessions'] = () => ({
			body: {
				session_id: 'shared-2',
				accounts: [
					{ uid: 'acc-1', account_id: { iban: IBAN } },
					{ uid: 'acc-2', account_id: { iban: 'DE89370400440532013000' } }
				]
			}
		});
		answers['GET /accounts/acc-2/transactions'] = () => ({ status: 503, body: {} });
		const jar = new Map<string, string>();
		await run(startActions.start, {
			params: { id: bankAccountId },
			form: { bank: 'Testbank', linkMultiple: 'true' },
			cookies: jar
		});
		const [pending] = await listConnections(db, 'a');
		jar.set('bank_sync_pending', '{not-json');
		expect(
			await run(loadCallback, {
				url: `/bank/abruf?state=${pending.state}&code=code-1`,
				cookies: jar
			})
		).toEqual({ redirect: '/bank/konten?abruf=teilweise&verknuepft=2' });
		expect(jar.has('bank_sync_pending')).toBe(false);

		// Primary failure returns abruf=fehler and mismatched/invalid pending cookie fields fall back cleanly.
		answers['GET /accounts/acc-1/transactions'] = () => ({ status: 503, body: {} });
		await run(startActions.start, {
			params: { id: bankAccountId },
			form: { bank: 'Testbank' }
		});
		const [primaryPending] = (await listConnections(db, 'a')).filter(
			(row) => row.bankAccountId === bankAccountId
		);
		jar.set(
			'bank_sync_pending',
			JSON.stringify({ state: 'other', aspspName: 'Wrong', validUntil: 'bad' })
		);
		expect(
			await run(loadCallback, {
				url: `/bank/abruf?state=${primaryPending.state}&code=code-2`,
				cookies: jar
			})
		).toEqual({ redirect: '/bank/konten?abruf=fehler' });

		// Pending cookie matching state with invalid/missing validUntil still works cleanly.
		await run(startActions.start, {
			params: { id: bankAccountId },
			form: { bank: 'Testbank' }
		});
		const [thirdPending] = (await listConnections(db, 'a')).filter(
			(row) => row.bankAccountId === bankAccountId
		);
		jar.set(
			'bank_sync_pending',
			JSON.stringify({ state: thirdPending.state, aspspName: 'Testbank', validUntil: 'invalid' })
		);
		answers['GET /accounts/acc-1/transactions'] = () => ({ body: { transactions: [] } });
		expect(
			await run(loadCallback, {
				url: `/bank/abruf?state=${thirdPending.state}&code=code-3`,
				cookies: jar
			})
		).toEqual({ redirect: '/bank/konten?abruf=ok' });
	});

	it('prefills country and bank on renewal and exposes expiringSoon and formatted errors on Konten', async () => {
		const { bankConnections } = await import('#lib/server/db/schema.ts');
		const soon = new Date(Date.now() + 5 * 86_400_000);
		await db.insert(bankConnections).values({
			accountId: 'a',
			bankAccountId,
			aspspName: 'NL Bank',
			aspspCountry: 'NL',
			sessionId: 's-renew',
			accountUid: 'u-renew',
			validUntil: soon,
			lastError: '429 quota exceeded'
		});
		answers['GET /aspsps'] = () => ({
			body: { aspsps: [{ name: 'NL Bank', country: 'NL' }] }
		});
		expect(await run(loadStart, { params: { id: bankAccountId } })).toMatchObject({
			data: { country: 'NL', selected: 'NL Bank', banks: ['NL Bank'] }
		});

		answers['GET /aspsps'] = () => ({
			body: { aspsps: [{ name: 'Other NL Bank', country: 'NL' }] }
		});
		expect(await run(loadStart, { params: { id: bankAccountId } })).toMatchObject({
			data: { country: 'NL', selected: null, banks: ['Other NL Bank'] }
		});

		const page = (await run(loadAccounts)) as {
			data: { sync: Record<string, { expiringSoon: boolean; lastError: string | null }> };
		};
		expect(page.data.sync[bankAccountId].expiringSoon).toBe(true);
		expect(page.data.sync[bankAccountId].lastError).toContain('tägliche Abruflimit');
	});

	it('sends PSU headers from /bank load only for owners, not managers', async () => {
		const { bankConnections } = await import('#lib/server/db/schema.ts');
		await db.insert(bankConnections).values({
			accountId: 'a',
			bankAccountId,
			aspspName: 'Testbank',
			aspspCountry: 'DE',
			sessionId: 's-1',
			accountUid: 'acc-1',
			validUntil: new Date('2099-01-01T00:00:00Z')
		});
		const seenHeaders: Record<string, string>[] = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init: RequestInit) => {
				const parsed = new URL(url);
				const call = `${init.method} ${parsed.pathname}`;
				calls.push(call);
				seenHeaders.push(init.headers as Record<string, string>);
				const answer = answers[call]?.(undefined, parsed) ?? { status: 500, body: {} };
				return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200 });
			})
		);

		await run(loadBank as never, {
			url: '/bank',
			user: managerA,
			clientAddress: '203.0.113.77'
		});
		expect(seenHeaders[0]['psu-ip-address']).toBeUndefined();

		const { eq } = await import('drizzle-orm');
		await db
			.update(bankConnections)
			.set({ lastAttemptAt: null, lastSyncedAt: null })
			.where(eq(bankConnections.bankAccountId, bankAccountId));
		seenHeaders.length = 0;
		await run(loadBank as never, {
			url: '/bank',
			clientAddress: '203.0.113.77'
		});
		expect(seenHeaders[0]['psu-ip-address']).toBe('203.0.113.77');
	});
});
