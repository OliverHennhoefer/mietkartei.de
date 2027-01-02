import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '../db';
import { accounts, assistantBudget, assistantUsage } from '../db/schema';
import { contextA, ownerA, testDatabase } from '../testing';

const viewerA = { ...ownerA, id: 'viewer-a', email: 'viewer@example.org', role: 'viewer' as const };
import {
	EXTRACT_MAX_ATTACHMENTS,
	EXTRACT_MAX_BANK_ROWS,
	EXTRACT_TEXT_MAX,
	extractDocument,
	extractionStatus,
	parseExtractRequest,
	parseJsonReply,
	validateExtraction
} from './extract';
import { recordConsent, setAssistantRole } from './index';
import { saveOwnKey } from './keys';
import type { Completion, CompletionRequest } from './providers';

const env = vi.hoisted(() => ({
	DEMO: false,
	HOSTED: true,
	ASSISTANT_PROVIDER: 'mistral' as
		'' | 'anthropic' | 'openai' | 'gemini' | 'mistral' | 'openai_compatible',
	ASSISTANT_API_KEY: 'key',
	ASSISTANT_MODEL: '',
	ASSISTANT_API_BASE: '',
	ASSISTANT_MONTHLY_LIMIT: undefined as number | undefined,
	ASSISTANT_DAILY_LIMIT: undefined as number | undefined,
	ASSISTANT_KEY_SECRET: '',
	STRIPE_SECRET_KEY: '',
	STRIPE_PRICE_ID: '',
	BILLING_REQUIRED: false
}));
vi.mock('$app/env/private', async (importOriginal) => {
	const actual = await importOriginal<Record<string, unknown>>();
	return new Proxy(actual, {
		get: (target, name: string) => (name in env ? env[name as keyof typeof env] : target[name])
	});
});

let db: Database;

beforeEach(async () => {
	Object.assign(env, {
		DEMO: false,
		HOSTED: true,
		ASSISTANT_PROVIDER: 'mistral',
		ASSISTANT_API_KEY: 'key',
		ASSISTANT_MODEL: '',
		ASSISTANT_API_BASE: '',
		ASSISTANT_MONTHLY_LIMIT: undefined,
		ASSISTANT_DAILY_LIMIT: undefined,
		ASSISTANT_KEY_SECRET: '',
		STRIPE_SECRET_KEY: '',
		STRIPE_PRICE_ID: '',
		BILLING_REQUIRED: false
	});
	db = await testDatabase();
});

// Minimal valid headers matching handoverPhotoType magic-byte checks.
const JPEG_B64 = btoa('\xff\xd8\xff\xe0test');
const PNG_B64 = btoa('\x89PNG\r\n\x1a\ntest');
const WEBP_B64 = btoa('RIFF\x00\x00\x00\x00WEBP');

describe('extraction request & JSON parsing', () => {
	it('validates mode, text bounds, attachments, magic bytes, pdf text, and base64 limits', () => {
		expect(parseExtractRequest(null)).toMatchObject({ ok: false });
		expect(parseExtractRequest({ mode: 'other', text: 'x' })).toMatchObject({ ok: false });
		expect(parseExtractRequest({ mode: 'receipt', text: 123 })).toMatchObject({ ok: false });
		expect(parseExtractRequest({ mode: 'receipt', text: '   ' })).toMatchObject({ ok: false });
		expect(
			parseExtractRequest({ mode: 'receipt', text: 'a'.repeat(EXTRACT_TEXT_MAX + 1) })
		).toMatchObject({ ok: false });
		expect(parseExtractRequest({ mode: 'receipt', attachments: 'nope' })).toMatchObject({
			ok: false
		});
		expect(
			parseExtractRequest({
				mode: 'receipt',
				attachments: Array.from({ length: EXTRACT_MAX_ATTACHMENTS + 1 }, () => ({
					kind: 'image',
					name: 'p.jpg',
					mimeType: 'image/jpeg',
					data: JPEG_B64
				}))
			})
		).toMatchObject({ ok: false });
		expect(parseExtractRequest({ mode: 'receipt', attachments: [null] })).toMatchObject({
			ok: false
		});
		expect(
			parseExtractRequest({
				mode: 'receipt',
				attachments: [{ kind: 'unknown', name: 'x' }]
			})
		).toMatchObject({ ok: false });
		expect(
			parseExtractRequest({
				mode: 'receipt',
				attachments: [{ kind: 'image', name: 'x.gif', mimeType: 'image/gif', data: PNG_B64 }]
			})
		).toMatchObject({ ok: false });
		expect(
			parseExtractRequest({
				mode: 'receipt',
				attachments: [{ kind: 'image', name: 'x.png', mimeType: 'image/png', data: 'bad!' }]
			})
		).toMatchObject({ ok: false });
		expect(
			parseExtractRequest({
				mode: 'receipt',
				attachments: [{ kind: 'image', name: 'x.png', mimeType: 'image/png', data: 'A=AA' }]
			})
		).toMatchObject({ ok: false });
		// Mismatched magic bytes are rejected.
		expect(
			parseExtractRequest({
				mode: 'receipt',
				attachments: [{ kind: 'image', name: 'fake.png', mimeType: 'image/png', data: JPEG_B64 }]
			})
		).toMatchObject({ ok: false, error: expect.stringContaining('Bildformat') });
		// Over 3 MB image payload is rejected.
		expect(
			parseExtractRequest({
				mode: 'receipt',
				attachments: [
					{ kind: 'image', name: 'big.png', mimeType: 'image/png', data: 'AAAA'.repeat(1_100_000) }
				]
			})
		).toMatchObject({ ok: false, error: expect.stringContaining('3 MB') });
		// Empty or oversized PDF attachments are rejected.
		expect(
			parseExtractRequest({
				mode: 'receipt',
				attachments: [{ kind: 'pdf', name: 'empty.pdf', text: '   ' }]
			})
		).toMatchObject({ ok: false });
		expect(
			parseExtractRequest({
				mode: 'receipt',
				text: 'a'.repeat(EXTRACT_TEXT_MAX - 5),
				attachments: [{ kind: 'pdf', name: 'big.pdf', text: '123456' }]
			})
		).toMatchObject({ ok: false });

		expect(
			parseExtractRequest({
				mode: 'receipt',
				text: ' Rechnung ',
				attachments: [
					{ kind: 'image', name: 'seite1.webp', mimeType: 'image/webp', data: WEBP_B64 },
					{ kind: 'pdf', name: '', text: ' Belegtext ' }
				]
			})
		).toEqual({
			ok: true,
			request: {
				mode: 'receipt',
				text: 'Rechnung',
				attachments: [
					{ kind: 'image', name: 'seite1.webp', mimeType: 'image/webp', data: WEBP_B64 },
					{ kind: 'pdf', name: 'dokument.pdf', text: 'Belegtext' }
				]
			}
		});
	});

	it('parses JSON from plain replies, think-tagged reasoning, markdown fences, and prose wrappers', () => {
		expect(parseJsonReply('')).toBeUndefined();
		expect(parseJsonReply('{"a":1}')).toEqual({ a: 1 });
		expect(parseJsonReply('<think>internal {noise}</think>\n{"a":4}')).toEqual({ a: 4 });
		expect(parseJsonReply('```json\n{"a":2}\n```')).toEqual({ a: 2 });
		expect(parseJsonReply('Hier das Ergebnis: {"a":3} Danke!')).toEqual({ a: 3 });
		expect(parseJsonReply('```json\nkaputt\n```')).toBeUndefined();
		expect(parseJsonReply('{kaputt}')).toBeUndefined();
		expect(parseJsonReply('kein json')).toBeUndefined();
	});
});

describe('validateExtraction', () => {
	it('returns null for non-objects', () => {
		expect(validateExtraction('receipt', [])).toBeNull();
		expect(validateExtraction('receipt', 'str')).toBeNull();
	});

	it('validates receipt fields and clears inverted periods', () => {
		expect(
			validateExtraction('receipt', {
				supplier: 'Stadtwerke\nGmbH',
				number: 'R-2026-1',
				date: '15.03.2026',
				start: '2026-12-31',
				end: '2026-01-01',
				total: '1.234,56 €',
				description: 'Trinkwasser',
				address: 'Lindenstr. 1',
				evidence: ['Stadtwerke GmbH', ''],
				warnings: ['Hinweis']
			})
		).toEqual({
			supplier: 'Stadtwerke GmbH',
			number: 'R-2026-1',
			date: '2026-03-15',
			start: '',
			end: '',
			total: '1.234,56',
			description: 'Trinkwasser',
			address: 'Lindenstr. 1',
			evidence: ['Stadtwerke GmbH'],
			warnings: ['Hinweis', 'Leistungszeitraum war unplausibel und wurde geleert. Bitte prüfen.']
		});
	});

	it('validates association lines, unknown kinds, caps, and dropped items', () => {
		const valid = validateExtraction('association', {
			periodStart: '2026-12-31',
			periodEnd: '2026-01-01',
			unit: 'WE 3',
			lines: [
				null,
				{ kind: 'allocableCosts', description: '', amount: 10 },
				{
					kind: 'allocableCosts',
					description: 'Grundsteuer',
					amount: 250.5,
					associationTotal: '2.505,00',
					betrkvItem: 1,
					key: 'MEA',
					keyShare: '100,5',
					keyTotal: 1000,
					hint: 'ok'
				},
				{ kind: 'weird_kind', description: 'Sonstiges', amount: '12,00' }
			],
			warnings: []
		});
		expect(valid).toEqual({
			periodStart: '',
			periodEnd: '',
			unit: 'WE 3',
			lines: [
				{
					kind: 'allocableCosts',
					description: 'Grundsteuer',
					amount: 25050,
					associationTotal: 250500,
					betrkvItem: 1,
					key: 'MEA',
					keyShare: 100.5,
					keyTotal: 1000,
					hint: 'ok'
				},
				{ kind: 'ignore', description: 'Sonstiges', amount: 1200 }
			],
			warnings: [
				'Wirtschaftsjahr war unplausibel und wurde geleert. Bitte prüfen.',
				'2 unvollständige Position(en) wurden ausgelassen.',
				'1 Position(en) ohne eindeutige Zuordnung wurden auf „Auslassen“ gesetzt.'
			]
		});
		const overflow = validateExtraction('association', {
			periodStart: '2026-01-01',
			periodEnd: '2026-12-31',
			lines: Array.from({ length: 205 }, (_, i) => ({
				kind: 'allocableCosts',
				description: `Pos ${i}`,
				amount: 1,
				betrkvItem: 99,
				keyShare: -5,
				keyTotal: 'invalid'
			})),
			warnings: Array.from({ length: 20 }, (_, i) => `W${i}`)
		});
		if (overflow && 'lines' in overflow) {
			expect(overflow.lines).toHaveLength(200);
			expect(overflow.warnings.length).toBeLessThanOrEqual(16);
		}
		expect(validateExtraction('association', {})).toEqual({
			periodStart: '',
			periodEnd: '',
			unit: '',
			lines: [],
			warnings: []
		});
	});

	it('validates portfolio fields including postal code, floor area, persons and money', () => {
		expect(
			validateExtraction('portfolio', {
				values: {
					street: 'Hauptstr. 5',
					postalCode: '12345',
					city: 'Berlin',
					unitName: 'EG links',
					floorArea: '68.5 m²',
					persons: '2',
					tenantNames: 'Anna Muster',
					startDate: '01.01.2026',
					endDate: '2025-12-31',
					baseRent: '850,00 EUR',
					operatingCostPrepayment: '150,00 H',
					heatingCostPrepayment: '–100,00',
					securityDeposit: '50,00-',
					notes: 'Abrechnung 2025\n\n\nKostenanteil: 900 €'
				}
			})
		).toEqual({
			values: {
				street: 'Hauptstr. 5',
				postalCode: '12345',
				city: 'Berlin',
				unitName: 'EG links',
				floorArea: '68,5',
				persons: '2',
				tenantNames: 'Anna Muster',
				startDate: '2026-01-01',
				baseRent: '850,00',
				operatingCostPrepayment: '150,00',
				notes: 'Abrechnung 2025\n\nKostenanteil: 900 €'
			},
			warnings: ['Vertragsende lag vor Mietbeginn und wurde ausgelassen.']
		});
		expect(
			validateExtraction('portfolio', {
				startDate: '2026-01-01',
				endDate: '2026-12-31',
				persons: 3,
				floorArea: 52.25,
				postalCode: 'abc',
				baseRent: Number.POSITIVE_INFINITY,
				operatingCostPrepayment: '12,00 S',
				heatingCostPrepayment: {},
				notes: 123
			})
		).toEqual({
			values: {
				startDate: '2026-01-01',
				endDate: '2026-12-31',
				persons: '3',
				floorArea: '52,25'
			},
			warnings: []
		});
		expect(validateExtraction('portfolio', { persons: 'abc', floorArea: 0 })).toEqual({
			values: {},
			warnings: []
		});
		expect(
			validateExtraction('receipt', {
				total: '123,45 S',
				date: 42,
				start: '2026-01-01',
				end: '2026-02-01',
				evidence: 'not-array'
			})
		).toMatchObject({
			total: '-123,45',
			date: '',
			start: '2026-01-01',
			end: '2026-02-01',
			evidence: []
		});
		expect(validateExtraction('receipt', { total: 'invalid' })).toMatchObject({ total: '' });
	});

	it('validates bank statement rows, checks IBAN checksums, drops invalid rows, and caps length', () => {
		const many = Array.from({ length: EXTRACT_MAX_BANK_ROWS + 2 }, (_, i) => ({
			bookingDate: '2026-12-01',
			valueDate: i === 0 ? '2026-12-02' : null,
			amount: i === 0 ? -124.9 : i === 1 ? '45,50 S' : '10,00',
			counterpartName: 'Max Muster',
			counterpartIban:
				i === 0 ? 'de89 3704 0044 0532 0130 00' : i === 1 ? 'DE00 3704 0044 0532 0130 00' : null,
			purpose: 'Miete'
		}));
		const result = validateExtraction('bank_statement', {
			rows: [null, { bookingDate: 'ungültig', amount: 10 }, ...many]
		});
		expect(result).toMatchObject({
			warnings: expect.arrayContaining([
				expect.stringContaining('500 Buchungen'),
				expect.stringContaining('2 unvollständige'),
				expect.stringContaining('1 ungültige IBAN')
			])
		});
		if (result && 'rows' in result) {
			expect(result.rows).toHaveLength(EXTRACT_MAX_BANK_ROWS - 2);
			expect(result.rows[0]).toEqual({
				bookingDate: '2026-12-01',
				valueDate: '2026-12-02',
				amount: -12490,
				counterpartName: 'Max Muster',
				counterpartIban: 'DE89370400440532013000',
				purpose: 'Miete'
			});
			expect(result.rows[1]).toMatchObject({
				amount: -4550,
				counterpartIban: null
			});
		}
	});
});

describe('extractDocument & extractionStatus', () => {
	const req = { mode: 'receipt' as const, text: 'Rechnung 123 über 99,00 EUR', attachments: [] };
	const okSend = vi.fn(async (): Promise<Completion> => ({
		ok: true,
		text: JSON.stringify({
			supplier: 'Stadtwerke',
			number: '123',
			date: '2026-12-01',
			start: '',
			end: '',
			total: '99,00',
			description: 'Wasser',
			address: '',
			evidence: ['99,00 EUR'],
			warnings: []
		}),
		calls: [],
		raw: null
	}));

	it('enforces viewer, read-only, provider, role, and consent guardrails', async () => {
		expect(await extractionStatus(db, viewerA)).toEqual({
			available: false,
			canManageSettings: false
		});
		expect(await extractDocument(db, viewerA, req, { send: okSend })).toMatchObject({
			ok: false,
			status: 403
		});

		Object.assign(env, {
			STRIPE_SECRET_KEY: 'sk_test',
			STRIPE_PRICE_ID: 'price',
			BILLING_REQUIRED: true
		});
		await db.update(accounts).set({ subscriptionStatus: 'canceled' }).where(eq(accounts.id, 'a'));
		expect(await extractionStatus(db, ownerA)).toEqual({
			available: false,
			canManageSettings: true
		});
		expect(await extractDocument(db, ownerA, req, { send: okSend })).toMatchObject({
			ok: false,
			status: 403
		});
		Object.assign(env, { STRIPE_SECRET_KEY: '', STRIPE_PRICE_ID: '', BILLING_REQUIRED: false });
		await db.update(accounts).set({ subscriptionStatus: 'active' }).where(eq(accounts.id, 'a'));

		env.ASSISTANT_PROVIDER = '';
		expect(await extractionStatus(db, ownerA)).toEqual({
			available: false,
			canManageSettings: true
		});
		expect(await extractDocument(db, ownerA, req, { send: okSend })).toMatchObject({
			ok: false,
			status: 404
		});

		env.ASSISTANT_PROVIDER = 'mistral';
		expect(await extractionStatus(db, ownerA)).toEqual({
			available: false,
			canManageSettings: true
		});
		expect(await extractDocument(db, ownerA, req, { send: okSend })).toMatchObject({
			ok: false,
			status: 403,
			error: expect.stringContaining('Einstellungen → Zugänge')
		});

		await setAssistantRole(db, contextA, 'read');
		// Switching provider leaves data consent missing for the new provider.
		env.ASSISTANT_PROVIDER = 'openai';
		expect(await extractionStatus(db, ownerA)).toEqual({
			available: false,
			canManageSettings: true
		});
		expect(await extractDocument(db, ownerA, req, { send: okSend })).toMatchObject({
			ok: false,
			status: 403,
			error: expect.stringContaining('Zustimmung')
		});

		env.ASSISTANT_PROVIDER = 'mistral';
		expect(await extractionStatus(db, ownerA)).toEqual({
			available: true,
			providerLabel: 'Mistral AI (EU)',
			company: 'Mistral AI SAS',
			country: 'Frankreich (EU)',
			consentNeeded: true,
			canManageSettings: true
		});
		expect(await extractDocument(db, ownerA, req, { send: okSend })).toMatchObject({
			ok: false,
			status: 403,
			consentNeeded: true
		});
	});

	it('counts usage, refunds on failure or invalid JSON, warns on truncation, and succeeds once consented', async () => {
		await setAssistantRole(db, contextA, 'read');
		await recordConsent(db, ownerA);
		env.ASSISTANT_MONTHLY_LIMIT = 2;
		env.ASSISTANT_DAILY_LIMIT = 5;

		expect(await extractionStatus(db, ownerA)).toEqual({
			available: true,
			providerLabel: 'Mistral AI (EU)',
			company: 'Mistral AI SAS',
			country: 'Frankreich (EU)',
			consentNeeded: false,
			canManageSettings: true
		});

		const failSend = vi.fn(async (): Promise<Completion> => ({
			ok: false,
			status: 502,
			error: 'Kaputt'
		}));
		expect(await extractDocument(db, ownerA, req, { send: failSend })).toMatchObject({
			ok: false,
			status: 502
		});
		expect((await db.select().from(assistantUsage))[0]?.requests ?? 0).toBe(0);
		expect((await db.select().from(assistantBudget))[0]?.requests ?? 0).toBe(0);

		const badJsonSend = vi.fn(async (): Promise<Completion> => ({
			ok: true,
			text: 'kein json',
			calls: [],
			raw: null
		}));
		expect(await extractDocument(db, ownerA, req, { send: badJsonSend })).toMatchObject({
			ok: false,
			status: 502
		});
		expect((await db.select().from(assistantUsage))[0]?.requests ?? 0).toBe(0);

		const captureSend = vi.fn(async (sent: CompletionRequest): Promise<Completion> => {
			expect(sent.provider).toBe('mistral');
			expect(sent.allowPrivate).toBe(false);
			expect(sent.ownKey).toBe(false);
			expect(sent.messages[0].attachments).toEqual([
				{ kind: 'image', name: 'scan.jpg', mimeType: 'image/jpeg', data: JPEG_B64 }
			]);
			const reply = await okSend();
			return reply.ok ? { ...reply, truncated: true } : reply;
		});
		const res = await extractDocument(
			db,
			ownerA,
			{
				mode: 'receipt',
				text: '',
				attachments: [{ kind: 'image', name: 'scan.jpg', mimeType: 'image/jpeg', data: JPEG_B64 }]
			},
			{ send: captureSend }
		);
		expect(res).toMatchObject({
			ok: true,
			mode: 'receipt',
			data: {
				supplier: 'Stadtwerke',
				total: '99,00',
				warnings: [expect.stringContaining('gekürzt')]
			}
		});
		expect((await db.select().from(assistantUsage))[0]?.requests).toBe(1);

		// Monthly limit hit
		env.ASSISTANT_MONTHLY_LIMIT = 1;
		expect(await extractDocument(db, ownerA, req, { send: okSend })).toMatchObject({
			ok: false,
			status: 429
		});
		// Daily limit hit
		env.ASSISTANT_MONTHLY_LIMIT = 10;
		env.ASSISTANT_DAILY_LIMIT = 1;
		expect(await extractDocument(db, ownerA, req, { send: okSend })).toMatchObject({
			ok: false,
			status: 429
		});
	});

	it('skips limits with own key and guards against unreadable or disallowed custom endpoints', async () => {
		env.ASSISTANT_KEY_SECRET = 'geheim-genug-fuer-tests';
		env.HOSTED = false;
		await saveOwnKey(db, contextA, 'openai_compatible', '', {
			apiBase: 'http://localhost:11434/v1',
			model: 'llama3.2-vision'
		});
		await setAssistantRole(db, contextA, 'read');
		await recordConsent(db, ownerA);
		env.ASSISTANT_MONTHLY_LIMIT = 0;

		const ownSend = vi.fn(async (sent: CompletionRequest): Promise<Completion> => {
			expect(sent.provider).toBe('openai_compatible');
			expect(sent.apiBase).toBe('http://localhost:11434/v1');
			expect(sent.model).toBe('llama3.2-vision');
			expect(sent.allowPrivate).toBe(true);
			expect(sent.ownKey).toBe(true);
			return {
				ok: true,
				text: '{"rows":[{"bookingDate":"2026-12-01","amount":"50,00","purpose":"Miete"}],"warnings":[]}',
				calls: [],
				raw: null
			};
		});
		expect(
			await extractDocument(
				db,
				ownerA,
				{ mode: 'bank_statement', text: '01.12.2026 Miete 50,00', attachments: [] },
				{ send: ownSend }
			)
		).toMatchObject({
			ok: true,
			mode: 'bank_statement',
			data: { rows: [{ bookingDate: '2026-12-01', amount: 5000 }] }
		});
		expect(
			await extractDocument(
				db,
				ownerA,
				{ mode: 'association', text: 'Grundsteuer 200,00', attachments: [] },
				{
					send: vi.fn(async (): Promise<Completion> => ({
						ok: true,
						text: '{"periodStart":"2026-01-01","periodEnd":"2026-12-31","unit":"WE 1","lines":[],"warnings":[]}',
						calls: [],
						raw: null
					}))
				}
			)
		).toMatchObject({ ok: true, mode: 'association', data: { unit: 'WE 1' } });
		expect(
			await extractDocument(
				db,
				ownerA,
				{ mode: 'portfolio', text: 'Mietvertrag', attachments: [] },
				{
					send: vi.fn(async (): Promise<Completion> => ({
						ok: true,
						text: '{"values":{"city":"Köln"},"warnings":[]}',
						calls: [],
						raw: null
					}))
				}
			)
		).toMatchObject({ ok: true, mode: 'portfolio', data: { values: { city: 'Köln' } } });

		env.HOSTED = true;
		expect(await extractDocument(db, ownerA, req, { send: ownSend })).toMatchObject({
			ok: false,
			status: 502
		});
	});
});
