import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBankAccount } from '#lib/server/bank/accounts.ts';
import type { Database } from '#lib/server/db/index.ts';
import { fingerprintRows } from '#lib/domain/bank-matching.ts';
import {
	accounts,
	bankConnections,
	bankTransactions,
	consumerPriceIndex,
	equipment,
	tenants
} from '#lib/server/db/schema.ts';
import { createPayment, postCharge } from '#lib/server/ledger.ts';
import { createReferenceData, referenceCase } from '#lib/server/reference-demo.ts';
import { approveStatement, setDelivered } from '#lib/server/statements.ts';
import {
	contextA,
	managerA,
	outcome,
	routeEvent,
	seedLease,
	seedTenant,
	seedUnit,
	testDatabase
} from '#lib/server/testing.ts';
import { GET as health } from './health/+server';
import { actions as balanceActions, load as loadBalances } from './mietkonto/+page.server';
import { load as loadLayout } from './+layout.server';
import { load as loadTasks } from './aufgaben/+page.server';
import { calendarEntries } from '#lib/server/calendar.ts';
import { listDeadlines, occurrence } from '#lib/server/deadlines.ts';
import { actions as deadlineActions, load as loadDeadlines } from './fristen/+page.server';
import { load } from './+page.server';

// The start page, the root layout, the balances of all leases and the health check.

const env = vi.hoisted(() => ({
	ACCOUNT_LIMITS: true,
	DEMO: false,
	HOSTED: false,
	STRIPE_SECRET_KEY: '',
	STRIPE_PRICE_ID: '',
	STRIPE_YEARLY_PRICE_ID: '',
	FREE_ACCOUNT_EMAILS: '',
	BILLING_REQUIRED: false,
	GENESIS_API_TOKEN: '',
	ENABLE_BANKING_APP_ID: 'app-unit',
	ENABLE_BANKING_PRIVATE_KEY: 'key',
	BANK_SYNC_EMAILS: '',
	FEEDBACK_URL: 'https://app.mietkartei.de/api/feedback',
	UPDATE_CHECK_URL: 'off',
	ASSISTANT_PROVIDER: '',
	ASSISTANT_API_KEY: '',
	ASSISTANT_MODEL: '',
	ASSISTANT_API_BASE: '',
	ASSISTANT_KEY_SECRET: '',
	INBOUND_EMAIL_SECRET: '',
	INBOUND_EMAIL_DOMAIN: ''
}));
vi.mock('$app/env/private', () => env);

let db: Database;

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date('2026-03-10T10:00:00Z'));
	Object.assign(env, { STRIPE_SECRET_KEY: '', STRIPE_PRICE_ID: '', BANK_SYNC_EMAILS: '' });
	db = await testDatabase();
});

afterEach(() => {
	vi.useRealTimers();
});

function run(handler: (event: never) => unknown, options: Parameters<typeof routeEvent>[1] = {}) {
	return outcome(() => handler(routeEvent(db, options)));
}

describe('start page', () => {
	it('leads to Aufgaben', async () => {
		expect(await run(load)).toMatchObject({ redirect: '/aufgaben' });
	});

	it('shows the same current index opportunity on Aufgaben and Fristen until hidden', async () => {
		const { unitId } = await seedUnit(db, 'a');
		const leaseId = await seedLease(db, 'a', unitId, {
			rentModel: 'indexed',
			indexBaseValue: 120,
			indexBaseMonth: '2025-01',
			indexThresholdPercent: 2,
			baseRent: 80000,
			ledgerStart: '2026-03-10'
		});
		await db
			.insert(consumerPriceIndex)
			.values({ month: '2026-02', value: 122.6, baseYear: '2020' });
		const [entry] = await listDeadlines(db, 'a');
		expect(entry).toMatchObject({
			kind: 'index_proposal',
			leaseId,
			overdue: false,
			detail: expect.stringMatching(/2,17\s%.*817,33\s€/)
		});
		expect(await run(loadTasks)).toMatchObject({ data: { upcoming: [entry] } });
		expect(await run(loadDeadlines)).toMatchObject({ data: { deadlines: [entry] } });
		await run(deadlineActions.save, { form: { occurrence: occurrence(entry), hidden: 'on' } });
		expect(await run(loadTasks)).toMatchObject({ data: { upcoming: [] } });
		expect(await run(loadDeadlines)).toMatchObject({ data: { deadlines: [], hiddenCount: 1 } });
	});

	it('keeps reminders during setup and finishes the checklist with the first lease', async () => {
		expect(await run(loadTasks)).toMatchObject({
			data: {
				firstRun: {
					properties: false,
					units: false,
					offerBankAccount: true,
					firstPropertyId: null
				},
				upcoming: [],
				reminders: []
			}
		});
		const { propertyId, unitId } = await seedUnit(db, 'a');
		await db.insert(equipment).values({
			id: 'lift',
			accountId: 'a',
			propertyId,
			name: 'Aufzug',
			kind: 'lift',
			contractReviewOn: '2026-03-09'
		});
		// Ordinary deadlines retain the source identifiers and fragment from Fristen.
		const upcoming = await listDeadlines(db, 'a', { reminders: 'visible' });
		expect(upcoming).toMatchObject([
			{
				kind: 'maintenance_contract',
				propertyId,
				overdue: true,
				href: `/objekte/${propertyId}/wartung#geraet-lift`
			}
		]);
		expect(await run(loadTasks, { user: managerA })).toMatchObject({
			data: {
				firstRun: {
					properties: true,
					units: true,
					offerBankAccount: false,
					firstPropertyId: propertyId
				},
				upcoming,
				reminders: []
			}
		});
		expect(await run(loadTasks, { user: { ...managerA, role: 'viewer' } })).toMatchObject({
			data: { firstRun: null, upcoming, reminders: [] }
		});
		await seedLease(db, 'a', unitId, { startDate: '2026-04-01', securityDeposit: 0 });
		expect(await run(loadTasks)).toMatchObject({
			data: { firstRun: null, upcoming, reminders: [] }
		});
	});

	it('keeps lease identifiers and reminder details for ties on the next date in this account', async () => {
		const ending = async (accountId: string, endDate: string) => {
			const { unitId } = await seedUnit(db, accountId);
			return seedLease(db, accountId, unitId, {
				startDate: '2026-01-01',
				endDate,
				securityDeposit: 0
			});
		};
		const date = '2026-07-01';
		const leaseId = await ending('a', '2026-06-30');
		const other = await ending('a', date);
		await ending('b', date);
		const [first] = await listDeadlines(db, 'a');
		await run(deadlineActions.save, {
			form: { occurrence: occurrence(first), remindOn: date, note: 'Abnahme' }
		});

		// Both dates lie beyond the usual 14 days. They are equally close after postponement.
		const upcoming = await listDeadlines(db, 'a', { reminders: 'visible', to: date });
		expect(upcoming).toHaveLength(2);
		expect(upcoming).toContainEqual(
			expect.objectContaining({ leaseId, date, originalDate: '2026-06-30', note: 'Abnahme' })
		);
		expect(upcoming).toContainEqual(expect.objectContaining({ leaseId: other, date }));
		expect(await run(loadTasks)).toMatchObject({ data: { upcoming } });
	});

	it('shows the draft and all four deliveries of the mieterwechsel example without a bank account', async () => {
		vi.setSystemTime(new Date('2026-12-29T10:00:00Z'));
		const id = (await createReferenceData(db, contextA, referenceCase('mieterwechsel')!))!;
		const href = `/betriebskosten/abrechnungen/${id}`;
		const cookies = new Map<string, string>();
		const dashboard = () => run(loadTasks, { cookies });
		expect(await dashboard()).toMatchObject({
			data: {
				firstRun: null,
				open: [],
				reminders: [],
				upcoming: [{ date: '2026-12-31', title: 'Betriebskostenabrechnung 2025', href }]
			}
		});

		// The tenant who moved out receives the statement at her new address.
		await db
			.update(tenants)
			.set({ street: 'Am See 2', postalCode: '01067', city: 'Dresden' })
			.where(and(eq(tenants.accountId, 'a'), eq(tenants.lastName, 'Schulz')));
		expect(
			await approveStatement(db, contextA, id, { lateApprovalJustified: false, note: null })
		).toMatchObject({ ok: true });
		const deliveries = (await listDeadlines(db, 'a')).filter((row) => row.kind === 'statement');
		expect(deliveries).toHaveLength(4);
		const links = deliveries.map((deadline) => ({
			...deadline,
			href: `${href}#zustellung-${deadline.leaseId}`,
			title: 'Betriebskostenabrechnung 2025 zustellen'
		}));
		expect(new Set(links.map((link) => link.href)).size).toBe(4);
		expect(await dashboard()).toMatchObject({ data: { upcoming: links, reminders: [] } });

		// Different reminders for two tenants in the same statement must remain independent.
		await run(loadDeadlines, { url: '/fristen?zeitraum=1', cookies });
		await run(deadlineActions.save, {
			form: { occurrence: occurrence(deliveries[0]), hidden: 'on' }
		});
		await run(deadlineActions.save, {
			form: { occurrence: occurrence(deliveries[1]), remindOn: '2027-02-01' }
		});
		expect(
			await setDelivered(db, contextA, id, deliveries[2].leaseId!, '2026-12-29')
		).toMatchObject({ ok: true });
		vi.setSystemTime(new Date('2027-01-02T10:00:00Z'));
		expect(await dashboard()).toMatchObject({
			data: { months: '1', upcoming: [{ ...links[3], overdue: true }], reminders: [] }
		});
	});

	it('distinguishes unrecorded payments, manual arrears and amounts not yet due', async () => {
		const { unitId } = await seedUnit(db, 'a');
		const leaseId = await seedLease(db, 'a', unitId, {
			startDate: '2026-03-01',
			securityDeposit: 0
		});
		const href = '/mietkonto?filter=rueckstaende';
		vi.setSystemTime(new Date('2026-03-02T10:00:00Z'));
		expect(await run(loadTasks)).toMatchObject({ data: { firstRun: null, reminders: [] } });
		vi.setSystemTime(new Date('2026-03-10T10:00:00Z'));
		expect(await run(loadTasks)).toMatchObject({
			data: {
				reminders: [
					{ title: 'Zahlungseingänge bei 1\u00a0Mietvertrag prüfen', amount: 80000, href }
				]
			}
		});
		const pay = (amount: number) =>
			createPayment(db, contextA, {
				leaseId,
				date: '2026-03-08',
				amount,
				source: 'manual',
				note: null
			});
		await pay(75000);
		expect(await run(loadTasks)).toMatchObject({
			data: { reminders: [{ title: 'Rückstände bei 1\u00a0Mietvertrag', amount: 5000, href }] }
		});
		await pay(5000);
		expect(await run(loadTasks)).toMatchObject({ data: { reminders: [] } });
	});

	it('shows what to check on an empty bank account and lists only the account’s own vacant units', async () => {
		const { unitId } = await seedUnit(db, 'a');
		await seedUnit(db, 'a', { name: 'Leer', propertyName: 'Zweites' });
		await seedLease(db, 'a', unitId, { startDate: '2026-01-01' });
		const bank = await createBankAccount(db, contextA, {
			name: 'Mietkonto',
			iban: 'DE02120300000000202051',
			bic: null,
			holder: 'Oliver'
		});
		if (!bank.ok) throw new Error('setup failed');
		const other = await seedUnit(db, 'b');
		await seedLease(db, 'b', other.unitId);
		const result = await run(loadTasks);
		expect(result).toMatchObject({
			data: {
				reminders: [
					{
						kind: 'arrears',
						title: 'Zahlungseingänge bei 1\u00a0Mietvertrag prüfen',
						amount: 240000
					},
					{
						kind: 'bank_import',
						title: 'Kontoauszug laden: Mietkonto',
						href: `/bank/import?konto=${bank.id}`
					},
					{ kind: 'vacancy', title: 'Mietvertrag anlegen: Leer · Zweites' }
				]
			}
		});
		// No unmatched transactions: no reminder to assign them.
		expect('data' in result && (result.data as { reminders: unknown[] }).reminders).toHaveLength(3);
	});
});

describe('start page reminders', () => {
	type Reminder = { id: string; kind: string; title: string; href: string };
	async function reminders(): Promise<Reminder[]> {
		const result = await run(loadTasks);
		// The seeded lease owes its first rent; the tests here are about the others.
		const list = 'data' in result ? (result.data as { reminders: Reminder[] }).reminders : [];
		return list.filter((reminder) => reminder.kind !== 'arrears');
	}
	async function bankAccount(name: string, iban: string): Promise<string> {
		const created = await createBankAccount(db, contextA, {
			name,
			iban,
			bic: null,
			holder: 'Oliver'
		});
		if (!created.ok) throw new Error('duplicate');
		return created.id;
	}
	async function transaction(
		bankAccountId: string,
		bookingDate: string,
		status: 'unmatched' | 'matched'
	) {
		const [row] = await fingerprintRows([
			{
				bookingDate,
				valueDate: bookingDate,
				amount: 100000,
				counterpartName: 'Mieter',
				counterpartIban: null,
				purpose: 'Miete',
				externalId: null
			}
		]);
		await db.insert(bankTransactions).values({ accountId: 'a', bankAccountId, status, ...row });
	}

	beforeEach(async () => {
		const { unitId } = await seedUnit(db, 'a');
		await seedLease(db, 'a', unitId, { startDate: '2026-03-01' });
	});

	it('asks to assign unmatched transactions, not to load a recent statement', async () => {
		const id = await bankAccount('Mietkonto', 'DE02120300000000202051');
		await transaction(id, '2026-03-05', 'unmatched');
		expect(await reminders()).toEqual([
			expect.objectContaining({ kind: 'bank', title: '1\u00a0Bankumsatz zuordnen', href: '/bank' })
		]);
	});

	it('asks to renew an expired Bankabruf and leaves an active one alone', async () => {
		const expired = await bankAccount('Altes Konto', 'DE02120300000000202051');
		const active = await bankAccount('Neues Konto', 'DE89370400440532013000');
		const connection = {
			accountId: 'a',
			aspspName: 'Bank',
			aspspCountry: 'DE',
			sessionId: 's',
			accountUid: 'u'
		};
		await db.insert(bankConnections).values([
			{ ...connection, bankAccountId: expired, validUntil: new Date('2026-03-01T00:00:00Z') },
			{ ...connection, bankAccountId: active, validUntil: new Date('2026-06-01T00:00:00Z') }
		]);
		expect(await reminders()).toEqual([
			expect.objectContaining({
				id: `bank_import:${expired}`,
				title: 'Bankabruf erneuern: Altes Konto',
				href: `/bank/konten/${expired}/abruf`
			})
		]);

		expect(await run(loadTasks, { user: managerA })).toMatchObject({
			data: { reminders: [{ kind: 'arrears' }] }
		});

		// An account BANK_SYNC_EMAILS leaves out fetches nothing, so both need their statements.
		env.BANK_SYNC_EMAILS = 'familie@example.org';
		expect((await reminders()).map((reminder) => reminder.title)).toEqual([
			'Kontoauszug laden: Altes Konto',
			'Kontoauszug laden: Neues Konto'
		]);
	});

	it('warns owners about expiring Bankabruf consents and persistent sync failures on Aufgaben and Fristen', async () => {
		const expiring = await bankAccount('Bald abgelaufen', 'DE02120300000000202051');
		const failing = await bankAccount('Mit Fehler', 'DE89370400440532013000');
		const expiredWithError = await bankAccount('Abgelaufen Fehler', 'DE44500105175407324931');
		const transient = await bankAccount('Kurzzeitfehler', 'DE75512108001245126199');
		const missingExpiry = await bankAccount('Ohne Ablauf', 'DE12500105170648489890');
		const connection = {
			accountId: 'a',
			aspspName: 'Testbank',
			aspspCountry: 'DE',
			sessionId: 's',
			accountUid: 'u'
		};
		await db.insert(bankConnections).values([
			{ ...connection, bankAccountId: expiring, validUntil: new Date('2026-03-20T00:00:00Z') },
			{
				...connection,
				bankAccountId: failing,
				validUntil: new Date('2026-06-01T00:00:00Z'),
				lastSyncedAt: new Date('2026-03-08T10:00:00Z'),
				lastAttemptAt: new Date('2026-03-10T10:00:00Z'),
				lastError: 'Quota exceeded'
			},
			{
				...connection,
				bankAccountId: expiredWithError,
				validUntil: new Date('2026-03-01T00:00:00Z'),
				lastAttemptAt: new Date('2026-03-10T10:00:00Z'),
				lastError: 'Unauthorized'
			},
			{
				...connection,
				bankAccountId: transient,
				validUntil: new Date('2026-06-01T00:00:00Z'),
				lastSyncedAt: new Date('2026-03-10T06:00:00Z'),
				lastAttemptAt: new Date('2026-03-10T10:00:00Z'),
				lastError: 'Temporary error'
			},
			{
				...connection,
				bankAccountId: missingExpiry,
				validUntil: null
			}
		]);
		const ownerReminders = await reminders();
		expect(ownerReminders).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					id: `bank_consent:${expiring}`,
					kind: 'bank_import',
					title: 'Bankabruf läuft bald ab: Bald abgelaufen',
					href: `/bank/konten/${expiring}/abruf`
				}),
				expect.objectContaining({
					id: `bank_sync_error:${failing}`,
					kind: 'bank_import',
					title: 'Bankabruf fehlgeschlagen: Mit Fehler',
					href: '/bank/konten'
				}),
				expect.objectContaining({
					id: `bank_import:${expiredWithError}`,
					kind: 'bank_import',
					title: 'Bankabruf erneuern: Abgelaufen Fehler',
					href: `/bank/konten/${expiredWithError}/abruf`
				}),
				expect.objectContaining({
					id: `bank_import:${missingExpiry}`,
					kind: 'bank_import',
					title: 'Bankabruf erneuern: Ohne Ablauf',
					href: `/bank/konten/${missingExpiry}/abruf`
				})
			])
		);
		expect(
			ownerReminders.find((r) => r.id === `bank_sync_error:${expiredWithError}`)
		).toBeUndefined();
		expect(ownerReminders.find((r) => r.id === `bank_sync_error:${transient}`)).toBeUndefined();
		const managerTasks = await run(loadTasks, { user: managerA });
		expect(JSON.stringify(managerTasks)).not.toMatch(
			/Bald abgelaufen|Mit Fehler|Abgelaufen Fehler|Ohne Ablauf|bank_consent|bank_sync_error/
		);

		const ownerDeadlines = (await run(loadDeadlines)) as {
			data: { bankAlerts: { reason: string; bankAccountId: string }[] };
		};
		expect(ownerDeadlines.data.bankAlerts.map((a) => [a.reason, a.bankAccountId])).toEqual([
			['expired', expiredWithError],
			['error', failing],
			['expired', missingExpiry],
			['expiring', expiring]
		]);
		const hiddenDeadlines = (await run(loadDeadlines, { url: '/fristen?ausgeblendet' })) as {
			data: { bankAlerts: unknown[] };
		};
		expect(hiddenDeadlines.data.bankAlerts).toEqual([]);
		const managerDeadlines = (await run(loadDeadlines, { user: managerA })) as {
			data: { bankAlerts: unknown[] };
		};
		expect(managerDeadlines.data.bankAlerts).toEqual([]);
	});

	it('names an old statement by its last transaction and lists five vacant units, then the rest', async () => {
		const id = await bankAccount('Mietkonto', 'DE02120300000000202051');
		await transaction(id, '2026-01-15', 'matched');
		for (const name of ['A', 'B', 'C', 'D', 'E', 'F']) await seedUnit(db, 'a', { name });
		const list = await reminders();
		expect(list[0]).toMatchObject({
			kind: 'bank_import',
			title: 'Kontoauszug laden: Mietkonto',
			detail: 'Der letzte Umsatz ist vom 15.01.2026.'
		});
		expect(
			list.filter((reminder) => reminder.kind === 'vacancy').map((reminder) => reminder.title)
		).toEqual([
			expect.stringMatching(/^Mietvertrag anlegen: /),
			expect.stringMatching(/^Mietvertrag anlegen: /),
			expect.stringMatching(/^Mietvertrag anlegen: /),
			expect.stringMatching(/^Mietvertrag anlegen: /),
			expect.stringMatching(/^Mietvertrag anlegen: /),
			'1\u00a0weitere Einheit ohne Mietvertrag'
		]);
	});

	it('does not ask for a lease on a unit with an upcoming lease', async () => {
		const id = await bankAccount('Mietkonto', 'DE02120300000000202051');
		await transaction(id, '2026-03-05', 'matched');
		const future = await seedUnit(db, 'a', { name: 'Zukunft' });
		await seedLease(db, 'a', future.unitId, { startDate: '2026-05-01' });
		const vacant = await seedUnit(db, 'a', { name: 'Leer' });
		expect(
			(await reminders())
				.filter((reminder) => reminder.kind === 'vacancy')
				.map((reminder) => reminder.id)
		).toEqual([`vacancy:${vacant.unitId}`]);
	});
});

describe('fristen', () => {
	it('remembers the range on both screens and always includes overdue dates', async () => {
		const { unitId } = await seedUnit(db, 'a');
		await seedLease(db, 'a', unitId, {
			startDate: '2025-01-01',
			endDate: '2028-07-01',
			securityDeposit: 90000
		});
		const cookies = new Map<string, string>();
		const range = (months: string) =>
			run(loadDeadlines, { cookies, url: `/fristen?zeitraum=${months}` });
		expect(await range('1')).toMatchObject({
			data: {
				months: '1',
				deadlines: expect.arrayContaining([expect.objectContaining({ overdue: true })])
			}
		});
		expect(await run(loadTasks, { cookies })).toMatchObject({ data: { months: '1' } });
		expect(await range('alle')).toMatchObject({
			data: { deadlines: expect.arrayContaining([expect.objectContaining({ date: '2028-07-01' })]) }
		});
		expect(await range('1000')).toMatchObject({ data: { months: '12' } });
	});

	it('moves one reminder, keeps the actual deadline and restores a hidden reminder', async () => {
		const { unitId } = await seedUnit(db, 'a');
		await seedLease(db, 'a', unitId, { startDate: '2025-01-01', endDate: '2026-06-30' });
		const actual = async () => (await listDeadlines(db, 'a')).find((d) => d.kind === 'lease_end')!;
		const feed = async () =>
			(await calendarEntries(db, 'a', 'https://example.org')).find((d) => d.kind === 'lease_end');
		const key = occurrence(await actual());
		const save = (form: Record<string, string>) =>
			run(deadlineActions.save, { form: { occurrence: key, ...form } });
		const uid = (await feed())!.uid;
		const invalid: Record<string, string>[] = [
			{ occurrence: 'foreign' },
			{ remindOn: '2026-06-29' },
			{ remindOn: '2026-02-31' },
			{ note: 'x'.repeat(501) }
		];
		for (const form of invalid) {
			expect(await save(form)).toMatchObject({ fail: 400 });
		}
		const settings = { remindOn: '2026-07-01', note: '  Abnahme  ' };
		expect(await save(settings)).toMatchObject({ data: { saved: true } });
		expect((await actual()).date).toBe('2026-06-30');
		expect(await feed()).toMatchObject({
			uid,
			date: '2026-07-01',
			description: expect.stringContaining('30.06.2026')
		});
		expect(
			await listDeadlines(db, 'a', { today: '2026-07-01', reminders: 'visible' })
		).toContainEqual(expect.objectContaining({ kind: 'lease_end', date: '2026-07-01' }));
		expect(await save({ ...settings, hidden: 'on' })).toMatchObject({ data: { saved: true } });
		expect(await feed()).toBeUndefined();
		expect(await run(loadDeadlines, { url: '/fristen?ausgeblendet' })).toMatchObject({
			data: {
				hiddenCount: 1,
				deadlines: [{ occurrence: key, note: 'Abnahme', originalDate: '2026-06-30' }]
			}
		});
		await save({});
		expect(await feed()).toMatchObject({ uid, date: '2026-06-30' });
	});

	it('lists the deadlines of the next twelve months', async () => {
		const { unitId } = await seedUnit(db, 'a');
		await seedLease(db, 'a', unitId, { startDate: '2025-01-01', endDate: '2026-06-30' });
		expect(await run(loadDeadlines)).toMatchObject({
			data: {
				today: '2026-03-10',
				deadlines: expect.arrayContaining([
					expect.objectContaining({ kind: 'lease_end', date: '2026-06-30' })
				])
			}
		});
	});
});

describe('mietkonto', () => {
	it('defaults to active leases, puts upcoming and ended ones last, and filters by mode', async () => {
		const w14 = await seedUnit(db, 'a', { name: 'Wohnung 14' });
		const w9 = await seedUnit(db, 'a', { name: 'Wohnung 9' });
		const w2 = await seedUnit(db, 'a', { name: 'Wohnung 2' });
		const w3 = await seedUnit(db, 'a', { name: 'Wohnung 3' });
		const w1 = await seedUnit(db, 'a', { name: 'Wohnung 1' });
		const paid14 = await seedLease(db, 'a', w14.unitId, { startDate: '2026-03-01' });
		const paid9 = await seedLease(db, 'a', w9.unitId, { startDate: '2026-03-01' });
		const owing = await seedLease(db, 'a', w2.unitId, { startDate: '2026-02-01' });
		const upcoming = await seedLease(db, 'a', w3.unitId, { startDate: '2026-04-01' });
		// Two settled ended leases on the same unit to cover the tenant tie-breaker, plus one ended
		// lease that still has arrears.
		const weber = await seedTenant(db, 'a', { firstName: 'Julia', lastName: 'Weber' });
		const bauer = await seedTenant(db, 'a', { firstName: 'Anna', lastName: 'Bauer' });
		const offen = await seedTenant(db, 'a', { firstName: 'Max', lastName: 'Offen' });
		const endedSettledB = await seedLease(db, 'a', w1.unitId, {
			startDate: '2024-01-01',
			endDate: '2024-01-31',
			tenantIds: [weber]
		});
		const endedSettledA = await seedLease(db, 'a', w1.unitId, {
			startDate: '2024-02-01',
			endDate: '2024-02-29',
			tenantIds: [bauer]
		});
		const endedOwing = await seedLease(db, 'a', w1.unitId, {
			startDate: '2025-12-01',
			endDate: '2026-01-31',
			tenantIds: [offen]
		});
		for (const [leaseId, amount, date] of [
			[paid14, 100000, '2026-03-01'],
			[paid9, 80000, '2026-03-01'],
			[endedSettledB, 80000, '2024-01-05'],
			[endedSettledA, 80000, '2024-02-05']
		] as const) {
			await createPayment(db, contextA, {
				leaseId,
				date,
				amount,
				source: 'manual',
				note: null
			});
		}

		// Default (/mietkonto) shows only active leases, arrears first then natural label order
		// (Wohnung 9 before Wohnung 14), and counts arrears on non-active leases.
		expect(await run(loadBalances, { url: '/mietkonto' })).toMatchObject({
			data: {
				leaseCount: 7,
				filter: 'active',
				otherArrearsCount: 1,
				rows: [{ leaseId: owing }, { leaseId: paid9 }, { leaseId: paid14, balance: -20000 }]
			}
		});
		// Unknown filter values fall back to active.
		expect(await run(loadBalances, { url: '/mietkonto?filter=unknown' })).toMatchObject({
			data: {
				filter: 'active',
				rows: [{ leaseId: owing }, { leaseId: paid9 }, { leaseId: paid14 }]
			}
		});
		// "Alle" keeps overdue leases at the top (active before ended), then settled active,
		// upcoming, and ended leases last.
		expect(await run(loadBalances, { url: '/mietkonto?filter=alle' })).toMatchObject({
			data: {
				leaseCount: 7,
				filter: 'all',
				rows: [
					{ leaseId: owing, status: 'active' },
					{ leaseId: endedOwing, status: 'ended' },
					{ leaseId: paid9, status: 'active' },
					{ leaseId: paid14, status: 'active', balance: -20000 },
					{ leaseId: upcoming, status: 'upcoming' },
					{ leaseId: endedSettledA, status: 'ended' },
					{ leaseId: endedSettledB, status: 'ended' }
				]
			}
		});
		// "nur Rückstände" includes overdue leases across all statuses.
		expect(await run(loadBalances, { url: '/mietkonto?filter=rueckstaende' })).toMatchObject({
			data: {
				filter: 'arrears',
				rows: [{ leaseId: owing }, { leaseId: endedOwing }]
			}
		});
	});

	it('sends unassigned rent to review and blocks "Miete ist da", including before the due date', async () => {
		const { unitId } = await seedUnit(db, 'a');
		const tenantId = await seedTenant(db, 'a');
		const leaseId = await seedLease(db, 'a', unitId, {
			tenantIds: [tenantId],
			startDate: '2026-02-01'
		});
		await createPayment(db, contextA, {
			leaseId,
			date: '2026-02-02',
			amount: 80000,
			source: 'manual',
			note: null
		});
		expect(await run(loadTasks)).toMatchObject({
			data: { reminders: [{ title: 'Rückstände bei 1\u00a0Mietvertrag' }] }
		});
		const bank = await createBankAccount(db, contextA, {
			name: 'Mieten',
			iban: 'DE02120300000000202051',
			bic: null,
			holder: 'Anna'
		});
		if (!bank.ok) throw new Error('setup failed');
		await db.insert(bankTransactions).values({
			id: 'tx-rent',
			accountId: 'a',
			bankAccountId: bank.id,
			amount: 80000,
			bookingDate: '2026-03-02',
			counterpartName: 'Erika Mustermann',
			fingerprint: 'rent-pending'
		});
		// Pre-due-date (day 2 of month: balance > 0, overdue === 0).
		vi.setSystemTime(new Date('2026-03-02T10:00:00Z'));
		expect(await run(loadBalances)).toMatchObject({
			data: {
				rows: [
					{
						leaseId,
						balance: 80000,
						overdue: 0,
						paymentPending: true,
						paymentReviewHref: '/bank?umsatz=tx-rent&buchen=rent',
						rentReceived: null
					}
				]
			}
		});
		expect(await run(balanceActions.received, { form: { leaseId } })).toMatchObject({
			fail: 400,
			data: { message: expect.stringContaining('Bank') }
		});
		// After due date (overdue > 0).
		vi.setSystemTime(new Date('2026-03-10T10:00:00Z'));
		expect(await run(loadTasks)).toMatchObject({
			data: {
				reminders: [
					{
						title: 'Zahlungseingänge bei 1\u00a0Mietvertrag prüfen',
						href: '/mietkonto?filter=rueckstaende'
					},
					{ kind: 'bank', href: '/bank' }
				]
			}
		});
		expect(await run(loadBalances)).toMatchObject({
			data: {
				rows: [
					{
						leaseId,
						overdue: 80000,
						paymentPending: true,
						rentReceived: null
					}
				]
			}
		});
		expect(await run(balanceActions.received, { form: { leaseId } })).toMatchObject({
			fail: 400,
			data: { message: expect.stringContaining('Bank') }
		});
	});

	it('books "Miete ist da": what is owed, at most one month, dated today', async () => {
		const { unitId } = await seedUnit(db, 'a');
		const owing = await seedLease(db, 'a', unitId, { startDate: '2026-02-01' });
		const received = () => run(balanceActions.received, { form: { leaseId: owing } });
		const rentReceived = async () =>
			(
				(await run(loadBalances, { url: '/mietkonto' })) as {
					data: { rows: { rentReceived: number | null }[] };
				}
			).data.rows[0].rentReceived;

		// Two months owed: each click books one month's rent.
		expect(await rentReceived()).toBe(80000);
		expect(await received()).toMatchObject({
			data: { received: { leaseId: owing, amount: 80000 } }
		});
		expect(await received()).toMatchObject({ data: { received: { amount: 80000 } } });
		expect(await rentReceived()).toBeNull();
		expect(await received()).toMatchObject({ fail: 400 });
		expect(await run(balanceActions.received, { form: { leaseId: 'fremd' } })).toMatchObject({
			fail: 404
		});
	});

	it('offers no "Miete ist da" for an ended lease or one without rent', async () => {
		const ended = await seedUnit(db, 'a', { name: 'A' });
		const free = await seedUnit(db, 'a', { name: 'B' });
		const endedLease = await seedLease(db, 'a', ended.unitId, {
			startDate: '2025-12-01',
			endDate: '2026-01-31'
		});
		const freeLease = await seedLease(db, 'a', free.unitId, {
			startDate: '2026-02-01',
			baseRent: 0,
			operatingCostPrepayment: 0,
			heatingCostPrepayment: 0
		});
		// Owes a correction, but has no rent to book as "Miete ist da".
		await postCharge(db, contextA, {
			leaseId: freeLease,
			kind: 'adjustment',
			period: '2026-03',
			dueDate: '2026-03-01',
			amount: 5000
		});
		const loaded = (await run(loadBalances, { url: '/mietkonto?filter=alle' })) as {
			data: { rows: { leaseId: string; balance: number; rentReceived: number | null }[] };
		};
		expect(loaded.data.rows.find((row) => row.leaseId === endedLease)).toMatchObject({
			rentReceived: null
		});
		expect(loaded.data.rows.find((row) => row.leaseId === freeLease)).toMatchObject({
			rentReceived: null
		});
		expect(await run(balanceActions.received, { form: { leaseId: endedLease } })).toMatchObject({
			fail: 400
		});
		expect(await run(balanceActions.received, { form: {} })).toMatchObject({ fail: 404 });
	});
});

describe('layout', () => {
	it('passes the user and no billing notice while billing is off', async () => {
		expect(await run(loadLayout)).toEqual({
			data: {
				accountId: 'a',
				userId: 'user-a',
				email: 'a@example.org',
				name: null,
				role: 'owner',
				theme: 'system',
				amountInput: 'comma',
				hiddenNavSections: [],
				billingEnabled: false,
				inboundEmailEnabled: false,
				demo: false,
				prelaunch: false,
				hosted: false,
				notice: undefined,
				feedback: 'relay',
				pendingUpdates: 0,
				assistant: false,
				aiDrafts: false
			}
		});
		expect(await run(loadLayout, { user: null })).toMatchObject({
			data: { email: undefined, notice: undefined, pendingUpdates: 0 }
		});
	});

	it('names the end of the trial when billing is on', async () => {
		Object.assign(env, { STRIPE_SECRET_KEY: 'sk', STRIPE_PRICE_ID: 'price' });
		await db
			.update(accounts)
			.set({ trialEndsAt: new Date('2026-03-15T00:00:00Z') })
			.where(eq(accounts.id, 'a'));
		expect(await run(loadLayout)).toMatchObject({
			data: { billingEnabled: true, notice: { href: '/abo' } }
		});
	});

	it('hides the assistant while an account is read-only after its trial', async () => {
		Object.assign(env, {
			STRIPE_SECRET_KEY: 'sk',
			STRIPE_PRICE_ID: 'price',
			BILLING_REQUIRED: true,
			ASSISTANT_PROVIDER: 'anthropic',
			ASSISTANT_API_KEY: 'key'
		});
		try {
			await db
				.update(accounts)
				.set({ trialEndsAt: new Date('2020-01-01T00:00:00Z') })
				.where(eq(accounts.id, 'a'));
			expect(await run(loadLayout)).toMatchObject({
				data: { notice: { tone: 'danger' }, assistant: false }
			});
			await db.update(accounts).set({ subscriptionStatus: 'active' }).where(eq(accounts.id, 'a'));
			expect(await run(loadLayout)).toMatchObject({
				data: { notice: undefined, assistant: true }
			});
		} finally {
			Object.assign(env, {
				STRIPE_SECRET_KEY: '',
				STRIPE_PRICE_ID: '',
				BILLING_REQUIRED: false,
				ASSISTANT_PROVIDER: '',
				ASSISTANT_API_KEY: ''
			});
		}
	});
});

describe('health', () => {
	it('answers ok once the database answers', async () => {
		const response = (await run(health)) as { data: Response };
		expect(response.data.headers.get('cache-control')).toBe('no-store');
		expect(await response.data.json()).toEqual({
			status: 'ok',
			version: __APP_VERSION__,
			revision: __APP_REVISION__
		});
	});
});
