import { eq } from 'drizzle-orm';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '../db';
import { auditLog, bankConnections, bankTransactions } from '../db/schema';
import { contextA, contextB, testDatabase } from '../testing';
import { createBankAccount } from './accounts';
import {
	applicationToken,
	countryOfIban,
	isBankCountry,
	listAspsps,
	listTransactions,
	toRow,
	type BankApiTransaction
} from './enable-banking';
import {
	bankSyncOffered,
	connectionActive,
	deleteUnusedSession,
	endConnection,
	finishConnection,
	formatBankSyncError,
	interactivePsuHeaders,
	listBankSyncAlerts,
	listConnections,
	startConnection,
	syncConnection,
	syncDue
} from './sync';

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
const aspsp = { name: 'Testbank', country: 'DE', maximum_consent_validity: 15_552_000 };

let publicKey: CryptoKey;
let db: Database;
let bankAccountId: string;
/** Answers by "METHOD path"; every call is recorded the same way. */
let answers: Record<string, (body: unknown, url: URL) => { status?: number; body: unknown }>;
let calls: string[];
let tokens: string[];
let recordedHeaders: Record<string, string>[];

function pem(der: ArrayBuffer): string {
	const base64 = btoa(String.fromCharCode(...new Uint8Array(der)));
	return `-----BEGIN PRIVATE KEY-----\n${base64.match(/.{1,64}/g)!.join('\n')}\n-----END PRIVATE KEY-----`;
}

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
	publicKey = pair.publicKey;
	env.ENABLE_BANKING_PRIVATE_KEY = pem(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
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
	tokens = [];
	recordedHeaders = [];
	answers = {
		'POST /auth': () => ({ body: { url: 'https://tilisy.enablebanking.com/auth?x=1' } }),
		'POST /sessions': () => ({
			body: {
				session_id: 'session-1',
				accounts: [
					{ uid: 'other', account_id: { iban: 'DE89370400440532013000' } },
					{ uid: 'acc-1', account_id: { iban: 'DE02 1203 0000 0000 2020 51' } }
				],
				access: { valid_until: '2030-01-01T00:00:00Z' }
			}
		}),
		'DELETE /sessions/session-1': () => ({ body: { message: 'OK' } }),
		'GET /accounts/acc-1/transactions': () => ({ body: { transactions: [rent()] } })
	};
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string, init: RequestInit) => {
			const parsed = new URL(url);
			const call = `${init.method} ${parsed.pathname}`;
			calls.push(call);
			const headers = init.headers as Record<string, string>;
			recordedHeaders.push(headers);
			tokens.push(String(headers.authorization));
			const body = init.body ? JSON.parse(String(init.body)) : undefined;
			const answer = answers[call]?.(body, parsed) ?? { status: 500, body: {} };
			return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200 });
		})
	);
});

afterEach(() => {
	vi.unstubAllGlobals();
	env.ENABLE_BANKING_APP_ID = 'app-unit';
	env.BANK_SYNC_EMAILS = '';
});

function rent(overrides: Partial<BankApiTransaction> = {}): BankApiTransaction {
	return {
		entry_reference: 'ref-1',
		transaction_amount: { amount: '850.00', currency: 'EUR' },
		credit_debit_indicator: 'CRDT',
		status: 'BOOK',
		booking_date: '2026-10-01',
		value_date: '2026-10-01',
		debtor: { name: 'Max  Müller' },
		debtor_account: { iban: 'DE89 3704 0044 0532 0130 00' },
		creditor: { name: 'Oliver' },
		remittance_information: ['Miete Oktober', 'EG links'],
		...overrides
	};
}

async function connect(): Promise<string> {
	await startConnection(db, contextA, bankAccountId, aspsp, 'https://app.mietkartei.de');
	const [row] = await listConnections(db, 'a');
	const outcome = await finishConnection(db, contextA, row.state!, 'code-1');
	expect(outcome).toEqual({
		ok: true,
		bankAccountId,
		linkedBankAccountIds: [bankAccountId],
		linkedCount: 1
	});
	return row.id;
}

async function connection() {
	const [row] = await listConnections(db, 'a');
	return row;
}

async function transactions() {
	return db
		.select()
		.from(bankTransactions)
		.where(eq(bankTransactions.bankAccountId, bankAccountId));
}

describe('applicationToken', () => {
	it('signs a JWT with the application id as kid that the public key verifies', async () => {
		const token = await applicationToken('app-unit', env.ENABLE_BANKING_PRIVATE_KEY, 1_000);
		const [header, payload, signature] = token.split('.');
		const decode = (part: string) => JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/')));
		expect(decode(header)).toEqual({ typ: 'JWT', alg: 'RS256', kid: 'app-unit' });
		expect(decode(payload)).toEqual({
			iss: 'enablebanking.com',
			aud: 'api.enablebanking.com',
			iat: 1_000,
			exp: 4_600
		});
		const bytes = Uint8Array.from(atob(signature.replace(/-/g, '+').replace(/_/g, '/')), (char) =>
			char.charCodeAt(0)
		);
		const valid = await crypto.subtle.verify(
			'RSASSA-PKCS1-v1_5',
			publicKey,
			bytes,
			new TextEncoder().encode(`${header}.${payload}`)
		);
		expect(valid).toBe(true);
	});
});

describe('toRow', () => {
	it('takes the debtor of an incoming and the creditor of an outgoing amount', () => {
		expect(toRow(rent())).toEqual({
			ok: true,
			row: {
				bookingDate: '2026-10-01',
				valueDate: '2026-10-01',
				amount: 85_000,
				counterpartName: 'Max Müller',
				counterpartIban: 'DE89370400440532013000',
				purpose: 'Miete Oktober EG links',
				externalId: 'ref-1'
			}
		});
		const outgoing = toRow(
			rent({
				credit_debit_indicator: 'DBIT',
				transaction_amount: { amount: '12.5', currency: 'EUR' },
				creditor: { name: 'Stadtwerke' },
				creditor_account: { iban: 'DE44500105175407324931' }
			})
		);
		expect(outgoing).toMatchObject({
			row: {
				amount: -1250,
				counterpartName: 'Stadtwerke',
				counterpartIban: 'DE44500105175407324931'
			}
		});
	});

	it('falls back to the transaction id and copes with missing names and texts', () => {
		expect(
			toRow(
				rent({
					entry_reference: null,
					transaction_id: 'tx-9',
					transaction_amount: { amount: '7', currency: 'EUR' },
					debtor: null,
					remittance_information: null
				})
			)
		).toMatchObject({
			row: { amount: 700, counterpartName: '', purpose: '', externalId: 'tx-9' }
		});
	});

	it('refuses rows without a date, with a broken amount or in another currency', () => {
		expect(toRow(rent({ booking_date: null, value_date: null }))).toMatchObject({ ok: false });
		expect(toRow(rent({ transaction_amount: { amount: '1,00', currency: 'EUR' } }))).toMatchObject({
			ok: false
		});
		expect(
			toRow(rent({ transaction_amount: { amount: '9999999999999999.00', currency: 'EUR' } }))
		).toMatchObject({ ok: false });
		expect(toRow(rent({ transaction_amount: { amount: '1.00', currency: 'USD' } }))).toEqual({
			ok: false,
			reason: 'Umsatz in USD'
		});
	});

	it('validates signed amounts and credit_debit_indicator strictly', () => {
		expect(
			toRow(rent({ credit_debit_indicator: 'CRDT', transaction_amount: { amount: '+12.34' } }))
		).toMatchObject({ ok: true, row: { amount: 1234, counterpartName: 'Max Müller' } });
		expect(
			toRow(
				rent({
					credit_debit_indicator: 'DBIT',
					transaction_amount: { amount: '-12.34', currency: 'EUR' },
					creditor: { name: 'Stadtwerke' }
				})
			)
		).toMatchObject({ ok: true, row: { amount: -1234, counterpartName: 'Stadtwerke' } });
		const zeroDebit = toRow(
			rent({
				credit_debit_indicator: 'DBIT',
				transaction_amount: { amount: '0.00', currency: 'EUR' },
				creditor: { name: 'Stadtwerke' }
			})
		);
		expect(zeroDebit).toMatchObject({ ok: true, row: { counterpartName: 'Stadtwerke' } });
		if (zeroDebit.ok) expect(Object.is(zeroDebit.row.amount, 0)).toBe(true);

		expect(
			toRow(rent({ credit_debit_indicator: 'CRDT', transaction_amount: { amount: '-12.34' } }))
		).toMatchObject({ ok: false, reason: expect.stringContaining('widersprüchlich') });
		expect(
			toRow(rent({ credit_debit_indicator: 'DBIT', transaction_amount: { amount: '+12.34' } }))
		).toMatchObject({ ok: false, reason: expect.stringContaining('widersprüchlich') });

		expect(
			toRow(
				rent({
					credit_debit_indicator: null,
					transaction_amount: { amount: '-15.50', currency: 'EUR' },
					creditor: { name: 'Handwerker' }
				})
			)
		).toMatchObject({ ok: true, row: { amount: -1550, counterpartName: 'Handwerker' } });
		expect(
			toRow(
				rent({
					credit_debit_indicator: undefined,
					transaction_amount: { amount: '+15.50', currency: 'EUR' }
				})
			)
		).toMatchObject({ ok: true, row: { amount: 1550, counterpartName: 'Max Müller' } });
		expect(
			toRow(
				rent({
					credit_debit_indicator: null,
					transaction_amount: { amount: '15.50', currency: 'EUR' }
				})
			)
		).toMatchObject({ ok: true, row: { amount: 1550, counterpartName: 'Max Müller' } });

		for (const zero of ['0.00', '-0.00', '+0.00']) {
			expect(
				toRow(
					rent({
						credit_debit_indicator: null,
						transaction_amount: { amount: zero, currency: 'EUR' }
					})
				)
			).toMatchObject({ ok: false, reason: expect.stringContaining('ohne Buchungsrichtung') });
		}
		for (const indicator of ['INFO', '']) {
			expect(toRow(rent({ credit_debit_indicator: indicator }))).toMatchObject({
				ok: false,
				reason: expect.stringContaining('unbekannter Buchungsrichtung')
			});
		}
	});

	it('rejects pending statuses, invalid calendar dates and non-array remittance safely', () => {
		expect(toRow(rent({ status: 'PDNG' }))).toEqual({
			ok: false,
			reason: 'Umsatz nicht gebucht (PDNG)'
		});
		expect(toRow(rent({ status: 'pdng' }))).toEqual({
			ok: false,
			reason: 'Umsatz nicht gebucht (PDNG)'
		});
		expect(toRow(rent({ status: ' book ' }))).toMatchObject({ ok: true });
		expect(toRow(rent({ booking_date: '2026-02-30', value_date: null }))).toMatchObject({
			ok: false
		});
		expect(
			toRow(rent({ booking_date: '2026-10-01T09:15:00Z', value_date: '2026-10-02T00:00:00Z' }))
		).toMatchObject({
			ok: true,
			row: { bookingDate: '2026-10-01', valueDate: '2026-10-02' }
		});
		expect(toRow(rent({ transaction_amount: { amount: '1.00', currency: ' usd ' } }))).toEqual({
			ok: false,
			reason: 'Umsatz in USD'
		});
		expect(toRow(rent({ remittance_information: 'not-an-array' as never }))).toMatchObject({
			ok: true,
			row: { purpose: '' }
		});
		expect(
			toRow(rent({ remittance_information: ['Miete', 42 as never, 'Oktober'] }))
		).toMatchObject({
			ok: true,
			row: { purpose: 'Miete Oktober' }
		});
	});
});

describe('Bankabruf', () => {
	it('authorizes at the bank for at most 180 days and comes back to /bank/abruf', async () => {
		const sent: unknown[] = [];
		answers['POST /auth'] = (body) => {
			sent.push(body);
			return { body: { url: 'https://tilisy.enablebanking.com/auth?x=1' } };
		};
		const now = new Date('2026-10-25T10:00:00Z');
		const started = await startConnection(
			db,
			contextA,
			bankAccountId,
			{ ...aspsp, maximum_consent_validity: 400 * 86_400 },
			'https://app.mietkartei.de',
			now
		);
		const [row] = await listConnections(db, 'a');
		expect(started).toEqual({
			url: 'https://tilisy.enablebanking.com/auth?x=1',
			state: row.state,
			validUntil: new Date('2027-04-23T10:00:00.000Z')
		});
		expect(row.state).toMatch(/^single:/);
		expect(sent).toEqual([
			{
				access: { valid_until: '2027-04-23T10:00:00.000Z' },
				aspsp: { name: 'Testbank', country: 'DE' },
				state: row.state,
				redirect_url: 'https://app.mietkartei.de/bank/abruf',
				psu_type: 'personal',
				language: 'de'
			}
		]);
		expect(tokens[0]).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
	});

	it('stores the session with the account of the IBAN and imports the first transactions', async () => {
		await connect();
		const row = await connection();
		expect(row).toMatchObject({ state: null, sessionId: 'session-1', accountUid: 'acc-1' });
		expect(connectionActive(row, new Date('2029-12-31T00:00:00Z'))).toBe(true);
		expect(connectionActive(row, new Date('2030-01-02T00:00:00Z'))).toBe(false);

		const now = new Date('2026-10-25T10:00:00Z');
		expect(await syncConnection(db, contextA, row, { now })).toEqual({
			imported: 1,
			assigned: 0,
			invalid: 0
		});
		expect(await transactions()).toMatchObject([{ amount: 85_000, counterpartName: 'Max Müller' }]);
		expect(calls).toContain('GET /accounts/acc-1/transactions');
	});

	it('fetches again only after six hours, overlapping without duplicates', async () => {
		await connect();
		const first = new Date('2026-10-25T10:00:00Z');
		await syncConnection(db, contextA, await connection(), { now: first });

		const queries: URL[] = [];
		answers['GET /accounts/acc-1/transactions'] = (_, url) => {
			queries.push(url);
			return {
				body: {
					transactions: [rent(), rent({ entry_reference: 'ref-2', booking_date: '2026-10-24' })]
				}
			};
		};
		await syncDue(db, contextA, new Date('2026-10-25T12:00:00Z'));
		expect(queries).toHaveLength(0);

		await syncDue(db, contextA, new Date('2026-10-25T17:00:00Z'));
		expect(queries).toHaveLength(1);
		expect(queries[0].searchParams.get('date_from')).toBe('2026-10-11');
		expect(queries[0].searchParams.get('transaction_status')).toBe('BOOK');
		expect(await transactions()).toHaveLength(2);
	});

	it('follows the continuation key over every page', async () => {
		await connect();
		answers['GET /accounts/acc-1/transactions'] = (_, url) =>
			url.searchParams.get('continuation_key')
				? {
						body: { transactions: [rent({ entry_reference: 'ref-2', booking_date: '2026-10-02' })] }
					}
				: { body: { transactions: [rent()], continuation_key: 'next' } };
		await syncConnection(db, contextA, await connection(), { force: true });
		expect(await transactions()).toHaveLength(2);
	});

	it('ends the old session once a renewal brings a new one', async () => {
		await connect();
		answers['POST /sessions'] = () => ({
			body: {
				session_id: 'session-2',
				accounts: [{ uid: 'acc-2', account_id: { iban: IBAN } }]
			}
		});
		const now = new Date('2026-10-25T10:00:00Z');
		const fallback = new Date('2027-02-01T00:00:00Z');
		const started = await startConnection(
			db,
			contextA,
			bankAccountId,
			{ name: 'Neue Bank', country: 'NL' },
			'https://app.mietkartei.de',
			now
		);
		expect(await connection()).toMatchObject({
			aspspName: 'Testbank',
			aspspCountry: 'DE',
			state: started?.state
		});
		calls = [];
		const outcome = await finishConnection(
			db,
			contextA,
			(await connection()).state!,
			'code-2',
			now,
			{
				aspspName: 'Neue Bank',
				aspspCountry: 'NL',
				fallbackValidUntil: fallback
			}
		);
		expect(outcome).toEqual({
			ok: true,
			bankAccountId,
			linkedBankAccountIds: [bankAccountId],
			linkedCount: 1
		});
		expect(calls).toContain('DELETE /sessions/session-1');
		expect(await connection()).toMatchObject({
			aspspName: 'Neue Bank',
			aspspCountry: 'NL',
			sessionId: 'session-2',
			accountUid: 'acc-2',
			validUntil: fallback
		});

		answers['POST /sessions'] = () => ({
			body: {
				session_id: 'session-3',
				accounts: [{ uid: 'acc-3', account_id: { iban: IBAN } }],
				access: { valid_until: 'not-a-date' }
			}
		});
		await startConnection(db, contextA, bankAccountId, aspsp, 'https://app.mietkartei.de', now);
		await finishConnection(db, contextA, (await connection()).state!, 'code-3', now);
		expect((await connection()).validUntil).toEqual(new Date(now.getTime() + 90 * 86_400_000));
		expect(
			await startConnection(db, contextA, 'missing', aspsp, 'https://app.mietkartei.de')
		).toBeUndefined();
	});

	it('fetches once when two requests claim the same fetch', async () => {
		await connect();
		answers['GET /accounts/acc-1/transactions'] = () => ({ body: {} });
		const now = new Date('2026-10-25T10:00:00Z');
		const row = await connection();
		expect(await syncConnection(db, contextA, row, { now })).toEqual({
			imported: 0,
			assigned: 0,
			invalid: 0
		});
		expect(await syncConnection(db, contextA, row, { now })).toBeUndefined();
	});

	it('refuses a session without the IBAN of the bank account, clears state, and ends it', async () => {
		answers['POST /sessions'] = () => ({
			body: {
				session_id: 'session-1',
				accounts: [{ uid: 'x', account_id: { iban: 'DE89370400440532013000' } }]
			}
		});
		await startConnection(db, contextA, bankAccountId, aspsp, 'https://app.mietkartei.de');
		const outcome = await finishConnection(db, contextA, (await connection()).state!, 'code');
		expect(outcome).toEqual({ ok: false, reason: 'iban', iban: 'DE02 1203 0000 0000 2020 51' });
		expect(calls).toContain('DELETE /sessions/session-1');
		expect(await connection()).toMatchObject({ sessionId: null, state: null });
	});

	it('knows no state of another account', async () => {
		await startConnection(db, contextA, bankAccountId, aspsp, 'https://app.mietkartei.de');
		const state = (await connection()).state!;
		expect(await finishConnection(db, { ...contextA, accountId: 'b' }, state, 'code')).toEqual({
			ok: false,
			reason: 'unknown'
		});
		expect(calls).not.toContain('POST /sessions');
	});

	it('keeps why a fetch failed until one works', async () => {
		await connect();
		answers['GET /accounts/acc-1/transactions'] = () => ({
			status: 401,
			body: { message: 'Session expired' }
		});
		await expect(syncConnection(db, contextA, await connection(), { force: true })).rejects.toThrow(
			'Session expired'
		);
		expect((await connection()).lastError).toBe('Session expired');

		answers['GET /accounts/acc-1/transactions'] = () => ({ body: { transactions: [] } });
		await syncConnection(db, contextA, await connection(), { force: true });
		expect((await connection()).lastError).toBeNull();
	});

	it('starts again from the full history after a first fetch that failed', async () => {
		await connect();
		const queries: URL[] = [];
		answers['GET /accounts/acc-1/transactions'] = (_, url) => {
			queries.push(url);
			return { status: 503, body: { message: 'Bank down' } };
		};
		await syncDue(db, contextA, new Date('2026-10-25T10:00:00Z'));
		expect((await connection()).lastSyncedAt).toBeNull();

		answers['GET /accounts/acc-1/transactions'] = (_, url) => {
			queries.push(url);
			return { body: { transactions: [rent()] } };
		};
		await syncDue(db, contextA, new Date('2026-10-25T12:00:00Z'));
		expect(queries).toHaveLength(1);
		await syncDue(db, contextA, new Date('2026-10-25T17:00:00Z'));
		expect(queries).toHaveLength(2);
		expect(queries[1].searchParams.get('date_from')).toBe('2026-07-28');
		expect(await transactions()).toHaveLength(1);
	});

	it('refuses a history that does not end within the page limit', async () => {
		await connect();
		answers['GET /accounts/acc-1/transactions'] = () => ({
			body: { transactions: [rent()], continuation_key: 'again' }
		});
		await expect(syncConnection(db, contextA, await connection(), { force: true })).rejects.toThrow(
			'Mehr als 50 Seiten'
		);
		expect(await transactions()).toEqual([]);
		expect((await connection()).lastSyncedAt).toBeNull();
	});

	it('does nothing while the instance has no application', async () => {
		await connect();
		env.ENABLE_BANKING_APP_ID = '';
		calls = [];
		await syncDue(db, contextA, new Date('2027-01-01T00:00:00Z'));
		expect(await syncConnection(db, contextA, await connection(), { force: true })).toBeUndefined();
		expect(calls).toEqual([]);
	});

	it('offers the Bankabruf only to the accounts of BANK_SYNC_EMAILS', async () => {
		expect(await bankSyncOffered(db, 'a')).toBe(true);
		env.BANK_SYNC_EMAILS = 'familie@example.org; A@Example.org';
		expect(await bankSyncOffered(db, 'a')).toBe(true);
		expect(await bankSyncOffered(db, 'b')).toBe(false);
		env.BANK_SYNC_EMAILS = 'familie@example.org';
		expect(await bankSyncOffered(db, 'a')).toBe(false);
		env.ENABLE_BANKING_APP_ID = '';
		env.BANK_SYNC_EMAILS = '';
		expect(await bankSyncOffered(db, 'a')).toBe(false);
	});

	it('fetches nothing for an account BANK_SYNC_EMAILS leaves out', async () => {
		await connect();
		env.BANK_SYNC_EMAILS = 'familie@example.org';
		calls = [];
		await syncDue(db, contextA, new Date('2027-01-01T00:00:00Z'));
		expect(calls).toEqual([]);
		env.BANK_SYNC_EMAILS = 'a@example.org';
		await syncDue(db, contextA, new Date('2027-01-01T00:00:00Z'));
		expect(calls).toContain('GET /accounts/acc-1/transactions');
	});

	it('ends the session at the bank when the Bankabruf ends', async () => {
		await connect();
		expect(await endConnection(db, contextA, bankAccountId)).toBe(true);
		expect(calls).toContain('DELETE /sessions/session-1');
		expect(await db.select().from(bankConnections)).toEqual([]);
		expect(await endConnection(db, contextA, bankAccountId)).toBe(false);
	});

	it('keeps the Bankabruf when the bank does not end the session', async () => {
		await connect();
		answers['DELETE /sessions/session-1'] = () => ({ status: 503, body: { message: 'Down' } });
		await expect(endConnection(db, contextA, bankAccountId)).rejects.toThrow('Down');
		expect(await listConnections(db, 'a')).toHaveLength(1);

		answers['DELETE /sessions/session-1'] = () => ({ status: 404, body: { message: 'Gone' } });
		expect(await endConnection(db, contextA, bankAccountId)).toBe(true);
		expect(await listConnections(db, 'a')).toEqual([]);
	});

	it('wraps network failures and non-JSON 200 answers in EnableBankingError', async () => {
		const { EnableBankingError, listAspsps } = await import('./enable-banking');
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => {
				throw new TypeError('fetch failed');
			})
		);
		await expect(listAspsps()).rejects.toMatchObject({
			name: 'EnableBankingError',
			status: 0,
			message: 'fetch failed'
		});
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('<html>Gateway</html>', { status: 200 }))
		);
		await expect(listAspsps()).rejects.toBeInstanceOf(EnableBankingError);
	});

	it('supports EEA countries, IBAN country defaults and business PSU types', async () => {
		const queries: URL[] = [];
		const authBodies: unknown[] = [];
		answers['GET /aspsps'] = (_, url) => {
			queries.push(url);
			return { body: { aspsps: [{ name: 'N26', country: 'DE' }] } };
		};
		answers['POST /auth'] = (body) => {
			authBodies.push(body);
			return { body: { url: 'https://tilisy.enablebanking.com/auth?biz=1' } };
		};
		expect(isBankCountry('at')).toBe(true);
		expect(isBankCountry('XX')).toBe(false);
		expect(countryOfIban('AT61 1904 3002 3457 3201')).toBe('AT');
		expect(countryOfIban('CH93 0076 2011 6238 5295 7')).toBe('DE');
		expect(countryOfIban('')).toBe('DE');

		await listAspsps();
		await listAspsps({ country: 'nl', psuType: 'business' });
		await listAspsps({ country: 'XX', psuType: 'personal' });
		expect(queries.map((q) => q.search)).toEqual([
			'?country=DE&psu_type=personal&service=AIS',
			'?country=NL&psu_type=business&service=AIS',
			'?country=DE&psu_type=personal&service=AIS'
		]);

		await startConnection(
			db,
			contextA,
			bankAccountId,
			{ name: 'Testbank', country: 'NL' },
			'https://app.mietkartei.de',
			new Date('2026-10-25T10:00:00Z'),
			{ psuType: 'business' }
		);
		expect(authBodies[0]).toMatchObject({
			aspsp: { name: 'Testbank', country: 'NL' },
			psu_type: 'business'
		});
	});

	it('maps common upstream bank sync errors to German hints', () => {
		expect(formatBankSyncError('401 Unauthorized')).toContain('Freigabe ist abgelaufen');
		expect(formatBankSyncError('Session expired')).toContain('Freigabe ist abgelaufen');
		expect(formatBankSyncError('HTTP 429 quota exceeded')).toContain('tägliche Abruflimit');
		expect(formatBankSyncError('504 Gateway Timeout')).toContain('nicht rechtzeitig geantwortet');
		expect(formatBankSyncError('fetch failed')).toContain('nicht rechtzeitig geantwortet');
		expect(formatBankSyncError('Custom bank error')).toBe('Custom bank error');
	});

	it('forwards PSU headers strictly with public IP, sanitizes user-agent, and retries once on 422', async () => {
		const longUa = `Mozilla/5.0\r\nÄÖÜ ${'x'.repeat(300)}`;
		const extracted = interactivePsuHeaders({
			getClientAddress: () => '::ffff:203.0.113.5',
			request: { headers: { get: () => longUa } } as unknown as Request
		});
		expect(extracted.ipAddress).toBe('203.0.113.5');
		expect(extracted.userAgent).toHaveLength(256);
		expect(extracted.userAgent).not.toMatch(/[^\x20-\x7e]/);

		expect(
			interactivePsuHeaders({
				getClientAddress: () => '203.0.113.5',
				request: new Request('https://app.mietkartei.de')
			})
		).toEqual({ ipAddress: '203.0.113.5' });

		expect(
			interactivePsuHeaders({
				getClientAddress: () => '127.0.0.1',
				request: new Request('https://app.mietkartei.de', {
					headers: { 'user-agent': 'Mozilla/5.0' }
				})
			})
		).toEqual({});

		expect(
			interactivePsuHeaders({
				getClientAddress: () => {
					throw new Error('unavailable');
				},
				request: new Request('https://app.mietkartei.de', {
					headers: { 'user-agent': 'Mozilla/5.0' }
				})
			})
		).toEqual({});

		// All-or-nothing rule in enable-banking: never send psu-user-agent alone.
		recordedHeaders = [];
		await listTransactions('acc-1', '2026-10-01', { userAgent: 'OnlyUA/1.0' });
		expect(recordedHeaders[0]['psu-ip-address']).toBeUndefined();
		expect(recordedHeaders[0]['psu-user-agent']).toBeUndefined();

		recordedHeaders = [];
		await listTransactions('acc-1', '2026-10-01', {
			ipAddress: ' 203.0.113.10 ',
			userAgent: 'Test\u0007Browser/1.0'
		});
		expect(recordedHeaders[0]['psu-ip-address']).toBe('203.0.113.10');
		expect(recordedHeaders[0]['psu-user-agent']).toBe('TestBrowser/1.0');

		// 422 with PSU headers retries once without them and drops them for subsequent pages.
		recordedHeaders = [];
		let pageCalls = 0;
		answers['GET /accounts/acc-1/transactions'] = (_, url) => {
			pageCalls++;
			if (pageCalls === 1) return { status: 422, body: { message: 'Invalid PSU header' } };
			if (!url.searchParams.get('continuation_key')) {
				return { body: { transactions: [rent()], continuation_key: 'page-2' } };
			}
			return { body: { transactions: [rent({ entry_reference: 'ref-2' })] } };
		};
		const retried = await listTransactions('acc-1', '2026-10-01', {
			ipAddress: '203.0.113.10',
			userAgent: 'TestBrowser/1.0'
		});
		expect(retried).toHaveLength(2);
		expect(recordedHeaders[0]['psu-ip-address']).toBe('203.0.113.10');
		expect(recordedHeaders[1]['psu-ip-address']).toBeUndefined();
		expect(recordedHeaders[2]['psu-ip-address']).toBeUndefined();

		// 422 without PSU headers or non-422 errors are rethrown immediately.
		answers['GET /accounts/acc-1/transactions'] = () => ({
			status: 422,
			body: { message: 'Bad request' }
		});
		await expect(listTransactions('acc-1', '2026-10-01')).rejects.toThrow('Bad request');
		answers['GET /accounts/acc-1/transactions'] = () => ({
			status: 500,
			body: { message: 'Server error' }
		});
		await expect(
			listTransactions('acc-1', '2026-10-01', { ipAddress: '203.0.113.10' })
		).rejects.toThrow('Server error');
	});

	it('links multiple matching accounts only when opted in and prefers EUR duplicates', async () => {
		const second = await createBankAccount(db, contextA, {
			name: 'Rücklagenkonto',
			iban: 'DE89370400440532013000',
			bic: null,
			holder: 'Oliver'
		});
		const expiredSame = await createBankAccount(db, contextA, {
			name: 'Tagesgeld',
			iban: 'DE44500105175407324931',
			bic: null,
			holder: 'Oliver'
		});
		const activeOther = await createBankAccount(db, contextA, {
			name: 'Anderes Bankkonto',
			iban: 'DE75512108001245126199',
			bic: null,
			holder: 'Oliver'
		});
		const foreignTenant = await createBankAccount(db, contextB, {
			name: 'Fremdkonto',
			iban: 'DE12500105170648489890',
			bic: null,
			holder: 'B'
		});
		if (!second.ok || !expiredSame.ok || !activeOther.ok || !foreignTenant.ok) {
			throw new Error('setup failed');
		}
		await db.insert(bankConnections).values([
			{
				accountId: 'a',
				bankAccountId: expiredSame.id,
				aspspName: 'OtherBank',
				aspspCountry: 'DE',
				sessionId: 'old-expired-session',
				accountUid: 'old-uid',
				validUntil: new Date('2025-01-01T00:00:00Z'),
				lastError: 'Old error'
			},
			{
				accountId: 'a',
				bankAccountId: activeOther.id,
				aspspName: 'OtherBank',
				aspspCountry: 'DE',
				sessionId: 'active-other-session',
				accountUid: 'active-other-uid',
				validUntil: new Date('2030-01-01T00:00:00Z')
			}
		]);
		answers['DELETE /sessions/old-expired-session'] = () => ({ body: {} });
		answers['POST /sessions'] = () => ({
			body: {
				session_id: 'shared-session',
				accounts: [
					{ uid: 'acc-1-usd', currency: 'USD', account_id: { iban: IBAN } },
					{ uid: 'acc-1-eur', currency: 'eur', account_id: { iban: IBAN } },
					{ uid: 'acc-1-gbp', currency: 'GBP', account_id: { iban: IBAN } },
					{ uid: 'acc-2', account_id: { iban: 'DE89 3704 0044 0532 0130 00' } },
					{ uid: 'acc-3', account_id: { iban: 'DE44 5001 0517 5407 3249 31' } },
					{ uid: 'acc-4', account_id: { iban: 'DE75 5121 0800 1245 1261 99' } },
					{ uid: 'acc-b', account_id: { iban: 'DE12 5001 0517 0648 4898 90' } },
					{ uid: 'no-iban', account_id: {} }
				],
				access: { valid_until: '2030-01-01T00:00:00Z' }
			}
		});
		answers['DELETE /sessions/shared-session'] = () => ({ body: {} });

		const now = new Date('2026-10-25T10:00:00Z');
		// Default (single:) does not link other matching bank accounts.
		const singleStart = await startConnection(
			db,
			contextA,
			bankAccountId,
			aspsp,
			'https://app.mietkartei.de',
			now
		);
		const singleOutcome = await finishConnection(
			db,
			contextA,
			singleStart!.state,
			'code-single',
			now
		);
		expect(singleOutcome).toEqual({
			ok: true,
			bankAccountId,
			linkedBankAccountIds: [bankAccountId],
			linkedCount: 1
		});
		const singleAll = await listConnections(db, 'a');
		expect(singleAll.find((c) => c.bankAccountId === bankAccountId)?.accountUid).toBe('acc-1-eur');
		expect(singleAll.find((c) => c.bankAccountId === second.id)).toBeUndefined();

		// Opt-in (multi:) links matching unlinked/expired/same-bank accounts while sparing foreign banks.
		const multiStart = await startConnection(
			db,
			contextA,
			bankAccountId,
			aspsp,
			'https://app.mietkartei.de',
			now,
			{ linkMultiple: true }
		);
		expect(multiStart?.state).toMatch(/^multi:/);
		calls = [];
		const outcome = await finishConnection(db, contextA, multiStart!.state, 'code-multi', now);
		expect(outcome).toMatchObject({ ok: true, bankAccountId, linkedCount: 3 });
		if (outcome.ok) {
			expect(outcome.linkedBankAccountIds).toEqual(
				expect.arrayContaining([bankAccountId, second.id, expiredSame.id])
			);
		}
		expect(calls).toContain('DELETE /sessions/old-expired-session');
		const allA = await listConnections(db, 'a');
		expect(allA.find((c) => c.bankAccountId === second.id)).toMatchObject({
			sessionId: 'shared-session',
			accountUid: 'acc-2'
		});
		expect(allA.find((c) => c.bankAccountId === expiredSame.id)).toMatchObject({
			sessionId: 'shared-session',
			accountUid: 'acc-3',
			aspspName: 'Testbank',
			lastError: null
		});
		expect(allA.find((c) => c.bankAccountId === activeOther.id)).toMatchObject({
			sessionId: 'active-other-session',
			aspspName: 'OtherBank'
		});
		expect(await listConnections(db, 'b')).toEqual([]);
		const audits = await db.select().from(auditLog).where(eq(auditLog.entity, 'bankAccount'));
		expect(audits.filter((entry) => entry.summary.includes('Bankabruf'))).toHaveLength(4);

		// Ending one account sharing the session keeps the remote session alive.
		calls = [];
		expect(await endConnection(db, contextA, second.id)).toBe(true);
		expect(calls).not.toContain('DELETE /sessions/shared-session');
		await deleteUnusedSession(db, 'shared-session');
		expect(calls).not.toContain('DELETE /sessions/shared-session');

		// Renewing same-bank active connections switches them to the new session and cleans up old.
		answers['POST /sessions'] = () => ({
			body: {
				session_id: 'renewed-session',
				accounts: [
					{ uid: 'acc-1b', account_id: { iban: IBAN } },
					{ uid: 'acc-3b', account_id: { iban: 'DE44500105175407324931' } }
				],
				access: { valid_until: '2031-01-01T00:00:00Z' }
			}
		});
		const renewStart = await startConnection(
			db,
			contextA,
			bankAccountId,
			aspsp,
			'https://app.mietkartei.de',
			now,
			{ linkMultiple: true }
		);
		calls = [];
		const renewed = await finishConnection(db, contextA, renewStart!.state, 'code-renew', now);
		expect(renewed).toMatchObject({ ok: true, linkedCount: 2 });
		expect(calls).toContain('DELETE /sessions/shared-session');
	});

	it('logs a warning and returns invalid counts when sync skips unreadable rows', async () => {
		await connect();
		answers['GET /accounts/acc-1/transactions'] = () => ({
			body: {
				transactions: [rent(), rent({ status: 'PDNG', entry_reference: 'pending-1' })]
			}
		});
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const result = await syncConnection(db, contextA, await connection(), { force: true });
		expect(result).toEqual({ imported: 1, assigned: 0, invalid: 1 });
		expect(warn).toHaveBeenCalledWith(expect.stringContaining('1 invalid row(s) skipped'));
		warn.mockRestore();
	});

	it('lists alerts with stable error dates and a 24h threshold, only when offered', async () => {
		const expiring = await createBankAccount(db, contextA, {
			name: 'Läuft ab',
			iban: 'DE89370400440532013000',
			bic: null,
			holder: 'Oliver'
		});
		const failingNoExpiry = await createBankAccount(db, contextA, {
			name: 'Ohne Ablauf',
			iban: 'DE44500105175407324931',
			bic: null,
			holder: 'Oliver'
		});
		const transient = await createBankAccount(db, contextA, {
			name: 'Kurzzeitfehler',
			iban: 'DE75512108001245126199',
			bic: null,
			holder: 'Oliver'
		});
		const neverSynced = await createBankAccount(db, contextA, {
			name: 'Nie abgerufen',
			iban: 'DE12500105170648489890',
			bic: null,
			holder: 'Oliver'
		});
		const pendingAcc = await createBankAccount(db, contextA, {
			name: 'Wartend',
			iban: 'DE27100777770209299700',
			bic: null,
			holder: 'Oliver'
		});
		if (!expiring.ok || !failingNoExpiry.ok || !transient.ok || !neverSynced.ok || !pendingAcc.ok) {
			throw new Error('setup failed');
		}
		await db.insert(bankConnections).values([
			{
				accountId: 'a',
				bankAccountId,
				aspspName: 'Bank A',
				aspspCountry: 'DE',
				sessionId: 's1',
				accountUid: 'u1',
				validUntil: new Date('2026-10-20T00:00:00Z'),
				lastError: 'Unauthorized'
			},
			{
				accountId: 'a',
				bankAccountId: expiring.id,
				aspspName: 'Bank B',
				aspspCountry: 'DE',
				sessionId: 's2',
				accountUid: 'u2',
				validUntil: new Date('2026-11-05T00:00:00Z'),
				lastSyncedAt: new Date('2026-10-21T10:00:00Z'),
				lastAttemptAt: new Date('2026-10-24T12:00:00Z'),
				lastError: 'Quota exceeded'
			},
			{
				accountId: 'a',
				bankAccountId: failingNoExpiry.id,
				aspspName: 'Bank C',
				aspspCountry: 'DE',
				sessionId: 's3',
				accountUid: 'u3',
				validUntil: null,
				lastError: 'Temporary error'
			},
			{
				accountId: 'a',
				bankAccountId: transient.id,
				aspspName: 'Bank D',
				aspspCountry: 'DE',
				sessionId: 's4',
				accountUid: 'u4',
				validUntil: new Date('2027-01-01T00:00:00Z'),
				lastSyncedAt: new Date('2026-10-24T12:00:00Z'),
				lastAttemptAt: new Date('2026-10-25T06:00:00Z'),
				lastError: 'Temporary blip'
			},
			{
				accountId: 'a',
				bankAccountId: neverSynced.id,
				aspspName: 'Bank E',
				aspspCountry: 'DE',
				sessionId: 's5',
				accountUid: 'u5',
				validUntil: new Date('2027-01-01T00:00:00Z'),
				createdAt: new Date('2026-10-19T08:00:00Z'),
				lastSyncedAt: null,
				lastAttemptAt: new Date('2026-10-25T06:00:00Z'),
				lastError: '503 Service Unavailable'
			},
			{
				accountId: 'a',
				bankAccountId: pendingAcc.id,
				aspspName: 'Bank F',
				aspspCountry: 'DE',
				state: 'pending-state'
			}
		]);
		const alerts = await listBankSyncAlerts(
			db,
			'a',
			'2026-10-25',
			new Date('2026-10-25T10:00:00Z')
		);
		expect(alerts.map((a) => [a.reason, a.bankAccountName, a.overdue, a.date])).toEqual([
			['error', 'Nie abgerufen', true, '2026-10-19'],
			['expired', 'Mietkonto', true, '2026-10-20'],
			['error', 'Läuft ab', true, '2026-10-21'],
			['expired', 'Ohne Ablauf', true, expect.any(String)],
			['expiring', 'Läuft ab', false, '2026-11-05']
		]);
		expect(alerts[0].detail).toContain('nicht rechtzeitig geantwortet');
		expect(alerts[1].detail).toContain('Freigabe ist abgelaufen');
		expect(alerts[2].detail).toContain('tägliche Abruflimit');
		expect(alerts[3].detail).toContain('nicht mehr gültig');

		env.BANK_SYNC_EMAILS = 'other@example.org';
		expect(await listBankSyncAlerts(db, 'a', '2026-10-25')).toEqual([]);
	});
});
