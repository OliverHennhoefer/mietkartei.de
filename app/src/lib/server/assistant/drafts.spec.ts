import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '../db';
import {
	accounts,
	assistantBudget,
	assistantConsents,
	assistantUsage,
	bankAccounts,
	bankTransactions,
	contraAccounts,
	costItems,
	expenses,
	statementInquiries,
	statementResults
} from '../db/schema';
import {
	createCorrection,
	createStatement,
	approveStatement,
	setDelivered,
	getStatement
} from '../statements';
import { draftsEnabled, recordConsent, setAssistantRole } from './index';
import { saveOwnKey } from './keys';
import type { Completion, CompletionRequest } from './providers';
import { createDraft, extractJsonObject, isSafeAppHref, parseDraftRequest } from './drafts';
import { requestDraft } from '../../assistant-drafts';
import {
	contextA,
	contextB,
	managerA,
	ownerA,
	seedCostItem,
	seedLease,
	seedUnit,
	testDatabase
} from '../testing';
import { openPortal } from '../tenant-portal';
import { submitStatementInquiry } from '../portal-statements';
import { createTask } from '../tasks';

const env = vi.hoisted(() => ({
	DEMO: false,
	HOSTED: true,
	BILLING_REQUIRED: false,
	STRIPE_SECRET_KEY: '',
	STRIPE_PRICE_ID: '',
	ASSISTANT_PROVIDER: 'openai' as '' | 'anthropic' | 'openai' | 'gemini',
	ASSISTANT_API_KEY: 'key',
	ASSISTANT_MODEL: '',
	ASSISTANT_MONTHLY_LIMIT: undefined as number | undefined,
	ASSISTANT_DAILY_LIMIT: undefined as number | undefined,
	ASSISTANT_PRIVACY_URL: '',
	ASSISTANT_API_BASE: '',
	ASSISTANT_KEY_SECRET: ''
}));

vi.mock('$app/env/private', async (importOriginal) => {
	const actual = await importOriginal<Record<string, unknown>>();
	return new Proxy(actual, {
		get: (target, name: string) => (name in env ? env[name as keyof typeof env] : target[name])
	});
});

const viewerA = { ...ownerA, id: 'viewer-a', email: 'viewer@example.org', role: 'viewer' as const };
const ownerB = { ...ownerA, id: 'user-b', email: 'b@example.org', accountId: 'b' };

let db: Database;

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date('2026-03-02T10:00:00Z'));
	Object.assign(env, {
		DEMO: false,
		HOSTED: true,
		BILLING_REQUIRED: false,
		STRIPE_SECRET_KEY: '',
		STRIPE_PRICE_ID: '',
		ASSISTANT_PROVIDER: 'openai',
		ASSISTANT_API_KEY: 'key',
		ASSISTANT_MONTHLY_LIMIT: undefined,
		ASSISTANT_DAILY_LIMIT: undefined,
		ASSISTANT_KEY_SECRET: ''
	});
	db = await testDatabase();
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

async function enableDrafts(user = ownerA, role: 'read' | 'write' = 'read') {
	await setAssistantRole(db, contextA, role);
	await recordConsent(db, user);
}

async function seedDeliveredInquiry(account: 'a' | 'b' = 'a') {
	const context = account === 'a' ? contextA : contextB;
	const { propertyId, unitId } = await seedUnit(db, account);
	const leaseId = await seedLease(db, account, unitId, {
		startDate: '2025-01-01',
		operatingCostPrepayment: 15000
	});
	const item = await seedCostItem(db, account, propertyId);
	const created = await createStatement(db, context, {
		propertyId,
		periodStart: '2025-01-01',
		periodEnd: '2025-12-31'
	});
	if (!created.ok) throw new Error(created.message);
	const view = await getStatement(db, account, created.id);
	const approved = await approveStatement(db, context, created.id, {
		recipientVersion: view!.recipientVersion ?? undefined,
		note: null,
		lateApprovalJustified: false
	});
	if (!approved.ok) throw new Error(approved.message);
	const delivered = await setDelivered(db, context, created.id, leaseId, '2026-03-02');
	if (!delivered.ok) throw new Error(delivered.message);
	const [result] = await db
		.select()
		.from(statementResults)
		.where(eq(statementResults.statementId, created.id));
	// Insert inquiry directly via submitStatementInquiry to reuse domain checks.
	const submitted = await submitStatementInquiry(
		db,
		{ accountId: account, lease: { id: leaseId } } as Parameters<typeof submitStatementInquiry>[1],
		result.id,
		{
			itemId: item,
			kind: 'question',
			reporter: 'Max Mustermann',
			message: 'Warum ist diese Position laut § 556a BGB und HeizKV so hoch?'
		}
	);
	if (typeof submitted === 'string') throw new Error(submitted);
	return {
		leaseId,
		statementId: created.id,
		resultId: result.id,
		inquiryId: submitted.id,
		propertyId
	};
}

async function seedDraftStatement(account: 'a' | 'b' = 'a') {
	const context = account === 'a' ? contextA : contextB;
	const { propertyId, unitId } = await seedUnit(db, account);
	const leaseId = await seedLease(db, account, unitId, {
		startDate: '2025-01-01',
		operatingCostPrepayment: 15000
	});
	await seedCostItem(db, account, propertyId);
	const created = await createStatement(db, context, {
		propertyId,
		periodStart: '2025-01-01',
		periodEnd: '2025-12-31'
	});
	if (!created.ok) throw new Error(created.message);
	return { statementId: created.id, propertyId, leaseId, unitId };
}

async function seedOpenTransaction(account: 'a' | 'b' = 'a', amount = 95000) {
	const bankAccountId = crypto.randomUUID();
	const txId = crypto.randomUUID();
	await db.insert(bankAccounts).values({
		id: bankAccountId,
		accountId: account,
		name: 'Mietkonto',
		iban: `DE893704004405320130${account === 'a' ? '00' : '01'}`,
		holder: 'Vermieter'
	});
	await db.insert(bankTransactions).values({
		id: txId,
		accountId: account,
		bankAccountId,
		bookingDate: '2026-03-01',
		amount,
		counterpartName: 'Max M.',
		counterpartIban: 'DE12500105170648489890',
		purpose: 'Miete Maerz 2026 EG',
		fingerprint: `fp-${txId}`,
		status: 'unmatched'
	});
	return { bankAccountId, txId };
}

function fakeSend(text: string) {
	return vi.fn<(req: CompletionRequest) => Promise<Completion>>(async () => ({
		ok: true,
		text,
		calls: [],
		raw: null
	}));
}

describe('draft helpers', () => {
	it('parses valid and invalid draft requests', () => {
		expect(parseDraftRequest(null)).toMatchObject({ ok: false });
		expect(parseDraftRequest({ kind: 'unknown' })).toMatchObject({ ok: false });
		expect(parseDraftRequest({ kind: 'inquiry_reply', leaseId: 'l1' })).toMatchObject({
			ok: false
		});
		expect(parseDraftRequest({ kind: 'inquiry_reply', leaseId: 'l1', inquiryId: 'i1' })).toEqual({
			ok: true,
			request: { kind: 'inquiry_reply', leaseId: 'l1', inquiryId: 'i1' }
		});
		expect(parseDraftRequest({ kind: 'statement_audit' })).toMatchObject({ ok: false });
		expect(parseDraftRequest({ kind: 'statement_audit', statementId: 's1' })).toEqual({
			ok: true,
			request: { kind: 'statement_audit', statementId: 's1' }
		});
		expect(parseDraftRequest({ kind: 'bank_match' })).toMatchObject({ ok: false });
		expect(parseDraftRequest({ kind: 'bank_match', transactionId: 't1' })).toEqual({
			ok: true,
			request: { kind: 'bank_match', transactionId: 't1' }
		});
		expect(parseDraftRequest({ kind: 'monthly_briefing' })).toEqual({
			ok: true,
			request: { kind: 'monthly_briefing', month: '2026-03' }
		});
		expect(parseDraftRequest({ kind: 'monthly_briefing', month: '2026-13' })).toMatchObject({
			ok: false
		});
		expect(parseDraftRequest({ kind: 'monthly_briefing', month: '2026-05' })).toEqual({
			ok: true,
			request: { kind: 'monthly_briefing', month: '2026-05' }
		});
	});

	it('extracts JSON from plain text, fenced blocks, and surrounding prose', () => {
		expect(extractJsonObject('{"reply":"Hallo"}')).toEqual({ reply: 'Hallo' });
		expect(extractJsonObject('```json\n{"reply":"Hallo"}\n```')).toEqual({ reply: 'Hallo' });
		expect(extractJsonObject('Hier ist das Ergebnis:\n{"reply":"OK"}\nDanke.')).toEqual({
			reply: 'OK'
		});
		expect(extractJsonObject('[1,2,3]')).toBeUndefined();
		expect(extractJsonObject('kein JSON')).toBeUndefined();
	});

	it('validates safe internal briefing hrefs and respects owner-only bank paths', () => {
		expect(isSafeAppHref('/aufgaben?filter=1', false)).toBe('/aufgaben?filter=1');
		expect(isSafeAppHref('/bank', false)).toBeUndefined();
		expect(isSafeAppHref('/bank', true)).toBe('/bank');
		expect(isSafeAppHref('/bankfoo', true)).toBeUndefined();
		expect(isSafeAppHref('//evil.example', true)).toBeUndefined();
		expect(isSafeAppHref('https://evil.example', true)).toBeUndefined();
		expect(isSafeAppHref('/aufgaben\\evil', true)).toBeUndefined();
		expect(isSafeAppHref('/unknown', true)).toBeUndefined();
		expect(isSafeAppHref(123, true)).toBeUndefined();
	});

	it('handles requestDraft success, API errors, and network failures', async () => {
		const okFetch = vi.fn(async () =>
			Response.json({
				ok: true,
				draft: { kind: 'inquiry_reply', reply: 'Guten Tag' },
				used: 1,
				limit: 50
			})
		) as unknown as typeof fetch;
		expect(
			await requestDraft({ kind: 'inquiry_reply', leaseId: 'l1', inquiryId: 'i1' }, okFetch)
		).toEqual({
			ok: true,
			draft: { kind: 'inquiry_reply', reply: 'Guten Tag' },
			used: 1,
			limit: 50
		});

		const errFetch = vi.fn(async () =>
			Response.json({ error: 'Zustimmung fehlt', consentNeeded: true }, { status: 403 })
		) as unknown as typeof fetch;
		expect(await requestDraft({ kind: 'statement_audit', statementId: 's1' }, errFetch)).toEqual({
			ok: false,
			error: 'Zustimmung fehlt',
			consentNeeded: true
		});

		const throwFetch = vi.fn(async () => {
			throw new Error('offline');
		}) as unknown as typeof fetch;
		expect(await requestDraft({ kind: 'monthly_briefing' }, throwFetch)).toMatchObject({
			ok: false,
			error: expect.stringContaining('nicht erreichbar')
		});
	});
});

describe('createDraft guards and quota accounting', () => {
	it('enforces read-only billing, role, provider, data consent, and user chat consent', async () => {
		Object.assign(env, {
			BILLING_REQUIRED: true,
			STRIPE_SECRET_KEY: 'sk_test',
			STRIPE_PRICE_ID: 'price_test'
		});
		await db.update(accounts).set({ subscriptionStatus: 'canceled' }).where(eq(accounts.id, 'a'));
		expect(
			await createDraft(db, ownerA, { kind: 'monthly_briefing', month: '2026-03' })
		).toMatchObject({ ok: false, status: 403 });

		Object.assign(env, { BILLING_REQUIRED: false, STRIPE_SECRET_KEY: '', STRIPE_PRICE_ID: '' });
		expect(
			await createDraft(db, viewerA, { kind: 'inquiry_reply', leaseId: 'l', inquiryId: 'i' })
		).toMatchObject({ ok: false, status: 403 });
		expect(
			await createDraft(db, viewerA, { kind: 'bank_match', transactionId: 't' })
		).toMatchObject({ ok: false, status: 403 });

		env.ASSISTANT_API_KEY = '';
		expect(
			await createDraft(db, ownerA, { kind: 'monthly_briefing', month: '2026-03' })
		).toMatchObject({ ok: false, status: 404 });

		env.ASSISTANT_API_KEY = 'key';
		// assistantRole is still 'help'
		expect(
			await createDraft(db, ownerA, { kind: 'monthly_briefing', month: '2026-03' })
		).toMatchObject({ ok: false, status: 403, consentNeeded: true });

		// Enable role, missing user chat consent
		await setAssistantRole(db, contextA, 'read');
		expect(
			await createDraft(db, ownerA, { kind: 'monthly_briefing', month: '2026-03' })
		).toMatchObject({ ok: false, status: 403, consentNeeded: true });

		// Unreadable own key returns 502 instead of falling back.
		env.ASSISTANT_KEY_SECRET = 'secret-one-12345678901234567890';
		await saveOwnKey(db, contextA, 'anthropic', 'sk-ant-api03-12345678901234567890');
		env.ASSISTANT_KEY_SECRET = 'secret-two-12345678901234567890';
		expect(
			await createDraft(db, ownerA, { kind: 'monthly_briefing', month: '2026-03' })
		).toMatchObject({ ok: false, status: 502 });
	});

	it('refunds monthly and daily quota on provider error and invalid JSON', async () => {
		await enableDrafts(ownerA);
		await createTask(db, contextA, {
			title: 'Dach prüfen',
			category: 'maintenance',
			dueDate: '2026-03-10',
			repeatMonths: null,
			propertyId: null,
			leaseId: null,
			serviceProviderId: null,
			note: null
		});

		const failingSend = vi.fn(async (): Promise<Completion> => ({
			ok: false,
			status: 502,
			error: 'Anbieter down'
		}));
		expect(
			await createDraft(
				db,
				ownerA,
				{ kind: 'monthly_briefing', month: '2026-03' },
				{ send: failingSend }
			)
		).toEqual({ ok: false, status: 502, error: 'Anbieter down' });
		expect((await db.select().from(assistantUsage))[0]?.requests ?? 0).toBe(0);
		expect((await db.select().from(assistantBudget))[0]?.requests ?? 0).toBe(0);

		const badJson = fakeSend('keine gültige JSON-Antwort');
		expect(
			await createDraft(
				db,
				ownerA,
				{ kind: 'monthly_briefing', month: '2026-03' },
				{ send: badJson }
			)
		).toMatchObject({ ok: false, status: 502 });
		expect((await db.select().from(assistantUsage))[0]?.requests ?? 0).toBe(0);
		expect((await db.select().from(assistantBudget))[0]?.requests ?? 0).toBe(0);

		// Monthly and daily limits are enforced cleanly.
		env.ASSISTANT_DAILY_LIMIT = 1;
		await db
			.insert(assistantBudget)
			.values({ day: '2026-03-02', requests: 1 })
			.onConflictDoUpdate({
				target: assistantBudget.day,
				set: { requests: 1 }
			});
		expect(
			await createDraft(
				db,
				ownerA,
				{ kind: 'monthly_briefing', month: '2026-03' },
				{ send: fakeSend('{}') }
			)
		).toMatchObject({ ok: false, status: 429 });

		env.ASSISTANT_DAILY_LIMIT = 10;
		env.ASSISTANT_MONTHLY_LIMIT = 1;
		await db
			.insert(assistantUsage)
			.values({ accountId: 'a', period: '2026-03', requests: 1 })
			.onConflictDoUpdate({
				target: [assistantUsage.accountId, assistantUsage.period],
				set: { requests: 1 }
			});
		expect(
			await createDraft(
				db,
				ownerA,
				{ kind: 'monthly_briefing', month: '2026-03' },
				{ send: fakeSend('{}') }
			)
		).toMatchObject({ ok: false, status: 429 });
	});
});

describe('createDraft workflows', () => {
	it('drafts a formal inquiry reply with exact figures and legal excerpts, isolating accounts', async () => {
		await enableDrafts(ownerA);
		const inquiryA = await seedDeliveredInquiry('a');
		const inquiryB = await seedDeliveredInquiry('b');
		const send = fakeSend(
			JSON.stringify({
				reply: 'Guten Tag,\n\nvielen Dank für Ihre Rückfrage.\n\nMit freundlichen Grüßen'
			})
		);

		// Cross-account inquiry is rejected with 404 before consuming quota.
		expect(
			await createDraft(
				db,
				ownerA,
				{ kind: 'inquiry_reply', leaseId: inquiryB.leaseId, inquiryId: inquiryB.inquiryId },
				{ send }
			)
		).toMatchObject({ ok: false, status: 404 });
		expect(send).not.toHaveBeenCalled();

		const result = await createDraft(
			db,
			ownerA,
			{ kind: 'inquiry_reply', leaseId: inquiryA.leaseId, inquiryId: inquiryA.inquiryId },
			{ send }
		);
		expect(result).toEqual({
			ok: true,
			draft: {
				kind: 'inquiry_reply',
				reply: 'Guten Tag,\n\nvielen Dank für Ihre Rückfrage.\n\nMit freundlichen Grüßen'
			},
			used: 1,
			limit: 50
		});
		const sentPrompt = send.mock.calls[0][0].messages[0].content;
		expect(sentPrompt).toContain('§ 556 BGB');
		expect(sentPrompt).toContain('Max Mustermann');
		expect(openPortal).toBeDefined();

		// Already replied inquiry returns 409.
		await db
			.update(statementInquiries)
			.set({ reply: 'Beantwortet', repliedAt: new Date() })
			.where(eq(statementInquiries.id, inquiryA.inquiryId));
		expect(
			await createDraft(
				db,
				ownerA,
				{ kind: 'inquiry_reply', leaseId: inquiryA.leaseId, inquiryId: inquiryA.inquiryId },
				{ send }
			)
		).toMatchObject({ ok: false, status: 409 });
	});

	it('audits a draft operating cost statement and rejects approved or foreign statements', async () => {
		await enableDrafts(ownerA);
		await enableDrafts(viewerA);
		const draftA = await seedDraftStatement('a');
		const draftB = await seedDraftStatement('b');
		const send = fakeSend(
			JSON.stringify({
				summary: 'Die Abrechnung zeigt einen offenen Hinweis.',
				findings: [
					{ severity: 'warning', title: 'Vergleichswert prüfen', detail: 'Über dem Schnitt.' },
					{ severity: 'bogus', title: 'Info-Hinweis', detail: 'Wird auf info normiert.' },
					{ severity: 'action', title: 'Empfänger', detail: 'Anschrift prüfen.' }
				]
			})
		);

		expect(
			await createDraft(
				db,
				ownerA,
				{ kind: 'statement_audit', statementId: draftB.statementId },
				{ send }
			)
		).toMatchObject({ ok: false, status: 404 });

		const result = await createDraft(
			db,
			viewerA,
			{ kind: 'statement_audit', statementId: draftA.statementId },
			{ send }
		);
		expect(result).toEqual({
			ok: true,
			draft: {
				kind: 'statement_audit',
				summary: 'Die Abrechnung zeigt einen offenen Hinweis.',
				findings: [
					{ severity: 'warning', title: 'Vergleichswert prüfen', detail: 'Über dem Schnitt.' },
					{ severity: 'info', title: 'Info-Hinweis', detail: 'Wird auf info normiert.' },
					{ severity: 'action', title: 'Empfänger', detail: 'Anschrift prüfen.' }
				]
			},
			used: 1,
			limit: 50
		});

		const view = await getStatement(db, 'a', draftA.statementId);
		const approved = await approveStatement(db, contextA, draftA.statementId, {
			recipientVersion: view!.recipientVersion ?? undefined,
			note: null,
			lateApprovalJustified: false
		});
		if (!approved.ok) throw new Error(approved.message);
		expect(
			await createDraft(
				db,
				ownerA,
				{ kind: 'statement_audit', statementId: draftA.statementId },
				{ send }
			)
		).toMatchObject({ ok: false, status: 409 });
	});

	it('suggests bank matches and strips hallucinated or cross-account IDs', async () => {
		await enableDrafts(ownerA);
		await enableDrafts(managerA);
		const { propertyId, unitId } = await seedUnit(db, 'a');
		const leaseId = await seedLease(db, 'a', unitId, { startDate: '2025-01-01' });
		const { propertyId: propB, unitId: unitB } = await seedUnit(db, 'b');
		const leaseB = await seedLease(db, 'b', unitB, { startDate: '2025-01-01' });
		const costItemA = await seedCostItem(db, 'a', propertyId);
		const contraId = crypto.randomUUID();
		await db.insert(contraAccounts).values({
			id: contraId,
			accountId: 'a',
			number: '4401',
			name: 'Grundsteuer',
			kind: 'expense',
			expenseCategory: 'operating_costs',
			propertyId
		});
		const txA = await seedOpenTransaction('a', 95000);
		const txB = await seedOpenTransaction('b', 95000);

		const send = fakeSend(
			JSON.stringify({
				suggestionType: 'lease',
				confidence: 'high',
				reason: 'Name und Betrag passen.',
				leaseId,
				contraAccountId: contraId,
				propertyId: propB,
				costItemId: 'fake-cost-item',
				category: 'operating_costs',
				otherKind: 'invalid_kind',
				rentPeriod: '2026-03',
				splits: [
					{ leaseId, amountCents: 50000 },
					{ leaseId: leaseB, amountCents: 45000 },
					{ category: 'maintenance', amountCents: 999999 }
				]
			})
		);

		expect(
			await createDraft(db, ownerA, { kind: 'bank_match', transactionId: txB.txId }, { send })
		).toMatchObject({ ok: false, status: 404 });

		const result = await createDraft(
			db,
			managerA,
			{ kind: 'bank_match', transactionId: txA.txId },
			{ send }
		);
		expect(result).toEqual({
			ok: true,
			draft: {
				kind: 'bank_match',
				suggestionType: 'lease',
				confidence: 'high',
				reason: 'Name und Betrag passen.',
				leaseId,
				contraAccountId: contraId,
				category: 'operating_costs',
				rentPeriod: '2026-03',
				splits: [{ leaseId, amountCents: 50000 }]
			},
			used: 1,
			limit: 50
		});
		// Ensure cross-account IDs were stripped and full IBAN was not sent.
		expect(send.mock.calls[0][0].messages[0].content).not.toContain('DE12500105170648489890');
		expect(send.mock.calls[0][0].messages[0].content).toContain('9890');
		void costItemA;

		// Hallucinated leaseId lowers confidence to 'low' and strips leaseId.
		const hallucinated = fakeSend(
			JSON.stringify({
				suggestionType: 'lease',
				confidence: 'high',
				reason: 'Vermutung.',
				leaseId: leaseB
			})
		);
		expect(
			await createDraft(
				db,
				ownerA,
				{ kind: 'bank_match', transactionId: txA.txId },
				{ send: hallucinated }
			)
		).toEqual({
			ok: true,
			draft: {
				kind: 'bank_match',
				suggestionType: 'lease',
				confidence: 'low',
				reason: 'Vermutung.'
			},
			used: 2,
			limit: 50
		});

		// Closed transaction returns 409.
		await db
			.update(bankTransactions)
			.set({ status: 'matched' })
			.where(eq(bankTransactions.id, txA.txId));
		expect(
			await createDraft(db, ownerA, { kind: 'bank_match', transactionId: txA.txId }, { send })
		).toMatchObject({ ok: false, status: 409 });

		// Keep unused variable referenced cleanly.
		expect(await db.select().from(costItems)).toHaveLength(1);
		void ownerB;
	});

	it('creates a monthly briefing, sanitizing hrefs and hiding bank data from non-owners', async () => {
		await enableDrafts(ownerA);
		await enableDrafts(managerA);
		await enableDrafts(viewerA);
		await seedOpenTransaction('a', 50000);
		await createTask(db, contextA, {
			title: 'Wartung Heizung',
			category: 'maintenance',
			dueDate: '2026-03-01',
			repeatMonths: null,
			propertyId: null,
			leaseId: null,
			serviceProviderId: null,
			note: null
		});

		const send = fakeSend(
			JSON.stringify({
				headline: 'Überblick März 2026',
				summary: 'Eine Aufgabe ist überfällig.',
				priorities: [
					{ title: 'Bank prüfen', detail: 'Offene Umsätze', href: '/bank' },
					{ title: 'Aufgaben', detail: 'Wartung fällig', href: '/aufgaben' },
					{ title: 'Extern', detail: 'Ignorieren', href: 'https://evil.example' }
				]
			})
		);

		const ownerResult = await createDraft(
			db,
			ownerA,
			{ kind: 'monthly_briefing', month: '2026-03' },
			{ send }
		);
		expect(ownerResult).toEqual({
			ok: true,
			draft: {
				kind: 'monthly_briefing',
				headline: 'Überblick März 2026',
				summary: 'Eine Aufgabe ist überfällig.',
				priorities: [
					{ title: 'Bank prüfen', detail: 'Offene Umsätze', href: '/bank' },
					{ title: 'Aufgaben', detail: 'Wartung fällig', href: '/aufgaben' },
					{ title: 'Extern', detail: 'Ignorieren' }
				]
			},
			used: 1,
			limit: 50
		});
		expect(send.mock.calls[0][0].messages[0].content).toContain('"openBankTransactions":1');

		const managerResult = await createDraft(
			db,
			managerA,
			{ kind: 'monthly_briefing', month: '2026-03' },
			{ send }
		);
		expect(managerResult).toEqual({
			ok: true,
			draft: {
				kind: 'monthly_briefing',
				headline: 'Überblick März 2026',
				summary: 'Eine Aufgabe ist überfällig.',
				priorities: [
					{ title: 'Bank prüfen', detail: 'Offene Umsätze' },
					{ title: 'Aufgaben', detail: 'Wartung fällig', href: '/aufgaben' },
					{ title: 'Extern', detail: 'Ignorieren' }
				]
			},
			used: 2,
			limit: 50
		});
		expect(send.mock.calls[1][0].messages[0].content).not.toContain('openBankTransactions');
		expect(send.mock.calls[1][0].messages[0].content).not.toContain('Bankumsatz');

		const viewerResult = await createDraft(
			db,
			viewerA,
			{ kind: 'monthly_briefing', month: '2026-03' },
			{ send }
		);
		expect(viewerResult.ok).toBe(true);
		expect(send.mock.calls[2][0].messages[0].content).not.toContain('openBankTransactions');
	});

	it('covers draftsEnabled, requestDraft fallbacks, and remaining validation/data branches', async () => {
		// draftsEnabled branches
		env.ASSISTANT_API_KEY = '';
		expect(await draftsEnabled(db, ownerA)).toBe(false);
		env.ASSISTANT_API_KEY = 'key';
		expect(await draftsEnabled(db, ownerA)).toBe(false);
		await enableDrafts(ownerA);
		expect(await draftsEnabled(db, ownerA)).toBe(true);

		Object.assign(env, {
			BILLING_REQUIRED: true,
			STRIPE_SECRET_KEY: 'sk_test',
			STRIPE_PRICE_ID: 'price_test'
		});
		await db.update(accounts).set({ subscriptionStatus: 'canceled' }).where(eq(accounts.id, 'a'));
		expect(await draftsEnabled(db, ownerA)).toBe(false);
		Object.assign(env, { BILLING_REQUIRED: false, STRIPE_SECRET_KEY: '', STRIPE_PRICE_ID: '' });

		env.ASSISTANT_KEY_SECRET = 'secret-one-12345678901234567890';
		await saveOwnKey(db, contextA, 'anthropic', 'sk-ant-api03-12345678901234567890');
		env.ASSISTANT_KEY_SECRET = 'secret-two-12345678901234567890';
		expect(await draftsEnabled(db, ownerA)).toBe(false);
		env.ASSISTANT_KEY_SECRET = 'secret-one-12345678901234567890';
		// Own key switches provider to anthropic without data consent -> role falls back to 'help'.
		expect(
			await createDraft(db, ownerA, { kind: 'monthly_briefing', month: '2026-03' })
		).toMatchObject({ ok: false, status: 403, consentNeeded: true });

		// Grant data + help consent for own key (anthropic) and exercise own-key success + refund skip.
		await db.insert(assistantConsents).values({
			accountId: 'a',
			provider: 'anthropic',
			version: '2026-12-15',
			scope: 'data'
		});
		await recordConsent(db, ownerA);
		expect(
			await createDraft(
				db,
				ownerA,
				{ kind: 'monthly_briefing', month: '2026-03' },
				{ send: vi.fn(async () => ({ ok: false as const, status: 502, error: 'Fehler' })) }
			)
		).toEqual({ ok: false, status: 502, error: 'Fehler' });

		// Switch back to openai instance key for remaining workflow tests.
		env.ASSISTANT_KEY_SECRET = '';

		// requestDraft fallback branches (missing error, used, limit)
		const emptyOk = vi.fn(async () =>
			Response.json({ ok: true, draft: { kind: 'inquiry_reply', reply: 'Hi' } })
		) as unknown as typeof fetch;
		expect(
			await requestDraft({ kind: 'inquiry_reply', leaseId: 'l1', inquiryId: 'i1' }, emptyOk)
		).toEqual({
			ok: true,
			draft: { kind: 'inquiry_reply', reply: 'Hi' },
			used: 0,
			limit: null
		});
		const emptyErr = vi.fn(async () =>
			Response.json({}, { status: 500 })
		) as unknown as typeof fetch;
		expect(await requestDraft({ kind: 'monthly_briefing' }, emptyErr)).toMatchObject({
			ok: false,
			error: expect.stringContaining('konnte gerade nicht')
		});

		// parseDraftRequest edge cases
		expect(
			parseDraftRequest({ kind: 'statement_audit', statementId: 'x'.repeat(130) })
		).toMatchObject({ ok: false });
		expect(parseDraftRequest({ kind: 'monthly_briefing', month: 202603 })).toMatchObject({
			ok: false
		});
		expect(
			parseDraftRequest({ kind: 'inquiry_reply', leaseId: ' ', inquiryId: 'i1' })
		).toMatchObject({ ok: false });

		// Statement audit with prior-year comparison, unbilled payment, malformed findings, and invalid JSON.
		const { propertyId, unitId } = await seedUnit(db, 'a');
		await seedLease(db, 'a', unitId, {
			startDate: '2024-01-01',
			operatingCostPrepayment: 10000
		});
		await seedCostItem(db, 'a', propertyId, {
			periodStart: '2024-01-01',
			periodEnd: '2024-12-31'
		});
		const prevCreated = await createStatement(db, contextA, {
			propertyId,
			periodStart: '2024-01-01',
			periodEnd: '2024-12-31'
		});
		if (!prevCreated.ok) throw new Error(prevCreated.message);
		const prevView = await getStatement(db, 'a', prevCreated.id);
		const prevApproved = await approveStatement(db, contextA, prevCreated.id, {
			recipientVersion: prevView!.recipientVersion ?? undefined,
			note: 'Begründung',
			lateApprovalJustified: true
		});
		if (!prevApproved.ok) throw new Error(prevApproved.message);
		const correction = await createCorrection(db, contextA, prevCreated.id);
		if (!correction.ok) throw new Error(correction.message);
		await db.insert(expenses).values({
			accountId: 'a',
			propertyId,
			date: '2024-06-01',
			amount: 12000,
			category: 'operating_costs',
			description: 'Abschlag Stadtwerke'
		});

		const auditWithExtras = await createDraft(
			db,
			ownerA,
			{ kind: 'statement_audit', statementId: correction.id },
			{
				send: fakeSend(
					JSON.stringify({
						summary: 'Vorprüfung mit Vergleich.',
						findings: [
							null,
							{ title: '', detail: 'skip' },
							{ severity: 'info', title: 'OK', detail: 'Passt.' }
						]
					})
				)
			}
		);
		expect(auditWithExtras).toMatchObject({
			ok: true,
			draft: {
				kind: 'statement_audit',
				summary: 'Vorprüfung mit Vergleich.',
				findings: [{ severity: 'info', title: 'OK', detail: 'Passt.' }]
			}
		});
		expect(
			await createDraft(
				db,
				ownerA,
				{ kind: 'statement_audit', statementId: correction.id },
				{ send: fakeSend(JSON.stringify({ summary: 'Fehlende Liste' })) }
			)
		).toMatchObject({ ok: false, status: 502 });

		// Inquiry reply: inspection kind with CO2/BetrKV/HeizKV keywords, no itemId, and invalid empty reply.
		const delivered = await setDelivered(
			db,
			contextA,
			prevCreated.id,
			prevView!.result.leases[0].leaseId,
			'2026-03-02'
		);
		if (!delivered.ok) throw new Error(delivered.message);
		const [prevResult] = await db
			.select()
			.from(statementResults)
			.where(eq(statementResults.statementId, prevCreated.id));
		const inspection = await submitStatementInquiry(
			db,
			{
				accountId: 'a',
				lease: { id: prevView!.result.leases[0].leaseId }
			} as Parameters<typeof submitStatementInquiry>[1],
			prevResult.id,
			{
				itemId: null,
				kind: 'inspection',
				reporter: 'Erika Musterfrau',
				message: 'Bitte um Belegeinsicht zu CO2, HeizKV und BetrKV § 556 BGB.'
			}
		);
		if (typeof inspection === 'string') throw new Error(inspection);
		expect(
			await createDraft(
				db,
				ownerA,
				{
					kind: 'inquiry_reply',
					leaseId: prevView!.result.leases[0].leaseId,
					inquiryId: inspection.id
				},
				{ send: fakeSend(JSON.stringify({ reply: '   ' })) }
			)
		).toMatchObject({ ok: false, status: 502 });

		// Bank match: outgoing transaction, valid property/costItem/otherKind/expense split, and invalid shapes.
		const txOut = await seedOpenTransaction('a', -12000);
		const itemOut = await seedCostItem(db, 'a', propertyId, {
			periodStart: '2026-01-01',
			periodEnd: '2026-12-31',
			amount: 12000
		});
		const outMatch = await createDraft(
			db,
			ownerA,
			{ kind: 'bank_match', transactionId: txOut.txId },
			{
				send: fakeSend(
					JSON.stringify({
						suggestionType: 'expense',
						confidence: 'bogus',
						reason: 'Passt zum offenen Beleg.',
						propertyId,
						costItemId: itemOut,
						otherKind: 'private',
						splits: [null, { amountCents: 1000 }, { category: 'maintenance', amountCents: 12000 }]
					})
				)
			}
		);
		expect(outMatch).toMatchObject({
			ok: true,
			draft: {
				kind: 'bank_match',
				suggestionType: 'expense',
				confidence: 'low',
				propertyId,
				costItemId: itemOut,
				otherKind: 'private',
				splits: [{ category: 'maintenance', amountCents: 12000 }]
			}
		});
		expect(
			await createDraft(
				db,
				ownerA,
				{ kind: 'bank_match', transactionId: txOut.txId },
				{ send: fakeSend(JSON.stringify({ suggestionType: 'invalid', reason: 'x' })) }
			)
		).toMatchObject({ ok: false, status: 502 });
		expect(
			await createDraft(
				db,
				ownerA,
				{ kind: 'bank_match', transactionId: txOut.txId },
				{ send: fakeSend(JSON.stringify({ suggestionType: 'other', reason: '' })) }
			)
		).toMatchObject({ ok: false, status: 502 });

		// Monthly briefing with overdue rent arrears and malformed priority entries.
		const briefingSend = fakeSend(
			JSON.stringify({
				headline: 'März-Überblick',
				summary: 'Es gibt Rückstände.',
				priorities: [
					null,
					{ title: '', detail: 'skip' },
					{ title: 'Rückstand', detail: 'Prüfen', href: '/mietkonto' }
				]
			})
		);
		const arrearsBriefing = await createDraft(
			db,
			ownerA,
			{ kind: 'monthly_briefing', month: '2026-03' },
			{ send: briefingSend }
		);
		expect(arrearsBriefing).toMatchObject({
			ok: true,
			draft: {
				kind: 'monthly_briefing',
				priorities: [{ title: 'Rückstand', detail: 'Prüfen', href: '/mietkonto' }]
			}
		});
		expect(briefingSend.mock.calls[0][0].messages[0].content).toContain('"arrearsCount":1');
		expect(
			await createDraft(
				db,
				ownerA,
				{ kind: 'monthly_briefing', month: '2026-03' },
				{ send: fakeSend(JSON.stringify({ headline: 'Ohne Liste', summary: 'Text' })) }
			)
		).toMatchObject({ ok: false, status: 502 });
	});
});
