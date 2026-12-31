import { beforeEach, describe, expect, it, vi } from 'vitest';
import { updateLandlord } from '#lib/server/accounts.ts';
import { createApiKey } from '#lib/server/api-keys.ts';
import type { Database } from '#lib/server/db/index.ts';
import { documentCostItems, documents, expenses } from '#lib/server/db/schema.ts';
import { storeDocument } from '#lib/server/documents.ts';
import { createExpense } from '#lib/server/expenses.ts';
import { ensureDefaults, listCategories, listKeys } from '#lib/server/operating-costs.ts';
import { createReferenceData, referenceCase } from '#lib/server/reference-demo.ts';
import { demandComparativeIncrease } from '#lib/server/rent-adjustments.ts';
import { approveStatement, createStatement, getStatement } from '#lib/server/statements.ts';
import {
	address,
	contextA,
	contextB,
	memoryStorage,
	seedCostItem,
	seedLease,
	seedTenant,
	seedUnit,
	testDatabase
} from '#lib/server/testing.ts';
import { pdfText } from '../../../../../e2e/pdf-text';
import { GET, POST } from './+server';

const env = vi.hoisted(() => ({
	ACCOUNT_LIMITS: true,
	HOSTED: false,
	BILLING_REQUIRED: false,
	STRIPE_SECRET_KEY: '',
	STRIPE_PRICE_ID: '',
	STRIPE_YEARLY_PRICE_ID: '',
	FREE_ACCOUNT_EMAILS: '',
	BANK_SYNC_EMAILS: '',
	ENABLE_BANKING_APP_ID: '',
	ENABLE_BANKING_PRIVATE_KEY: '',
	GENESIS_API_TOKEN: ''
}));
vi.mock('$app/env/private', () => env);

const storage = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('#lib/server/storage/index.ts', async (original) => ({
	...(await original<typeof import('#lib/server/storage/index.ts')>()),
	getStorage: async () => storage.current
}));

let db: Database;
let key: string;

beforeEach(async () => {
	storage.current = memoryStorage();
	db = await testDatabase();
	const created = await createApiKey(db, contextA, {
		name: 'Test',
		scope: 'read',
		lifetimeDays: 30
	});
	if (!created.ok) throw new Error(created.reason);
	key = created.key;
});

/** Calls the API at the path below /api/v1, with the key unless told otherwise. */
async function call(
	path: string,
	options: {
		method?: 'GET' | 'POST';
		key?: string | null;
		body?: string | FormData | Blob;
		address?: string;
	} = {}
) {
	const url = new URL(`/api/v1${path}`, 'http://localhost');
	const headers = new Headers();
	const token = options.key === undefined ? key : options.key;
	if (token) headers.set('authorization', `Bearer ${token}`);
	const method = options.method ?? 'GET';
	const request = new Request(url, { method, headers, body: options.body });
	const event = {
		request,
		url,
		// Decoded, as SvelteKit hands it to the route.
		params: { path: decodeURIComponent(url.pathname.slice('/api/v1/'.length)) },
		locals: { db, user: undefined },
		getClientAddress: () => options.address ?? '10.0.0.1'
	} as never;
	const response = await (method === 'GET' ? GET : POST)(event);
	const json = response.headers.get('content-type')?.startsWith('application/json');
	return {
		status: response.status,
		headers: response.headers,
		body: json ? await response.json() : await response.arrayBuffer()
	};
}

async function writeKey(scope: 'write' | 'manage' = 'write') {
	const created = await createApiKey(db, contextA, {
		name: 'Paperless',
		scope,
		lifetimeDays: 30
	});
	if (!created.ok) throw new Error(created.reason);
	return created.key;
}

/** A multipart body with a PDF in `file` and the given text fields. */
function upload(fields: Record<string, string> = {}, file?: File) {
	const form = new FormData();
	form.set(
		'file',
		file ?? new File(['%PDF-1.4 Rechnung'], 'Rechnung.pdf', { type: 'application/pdf' })
	);
	for (const [name, value] of Object.entries(fields)) form.set(name, value);
	return form;
}

describe('/api/v1/leases/{id}/letters', () => {
	it('uses the path to load, update and download a letter and refuses stale writes', async () => {
		const writer = await writeKey();
		const { unitId } = await seedUnit(db, 'a');
		const id = await seedLease(db, 'a', unitId, { tenantIds: [await seedTenant(db, 'a')] });
		const change = await demandComparativeIncrease(db, contextA, id, {
			deliveredOn: '2026-03-10',
			baseRent: 72000,
			comparativeRent: 1150,
			cappingPercent: 20,
			comparisonSource: 'rent_index',
			comparisonDetails: 'Mietspiegel 2026, Feld C2'
		});
		if (!change?.ok) throw new Error('test setup');
		const letters = `/leases/${id}/letters`;
		const [{ kind, letterId }] = (await call(letters)).body.data;
		expect({ kind, letterId }).toEqual({ kind: 'rent_change', letterId: change.id });
		const path = `${letters}/${kind}/${letterId}`;
		const { version, pdfPath } = (await call(path)).body.data;
		expect(pdfPath).toBe(`/api/v1${path}/pdf`);
		const body = JSON.stringify({
			id: 'other',
			letterId: 'other',
			version,
			text: 'Neuer Wortlaut'
		});
		expect((await call(path, { method: 'POST', body })).status).toBe(403);
		expect((await call(path, { method: 'POST', body, key: writer })).status).toBe(200);
		expect((await call(path, { method: 'POST', body, key: writer })).status).toBe(409);
		const pdf = await call(`${path}/pdf?id=other&letterId=other`);
		expect(pdf.status).toBe(200);
		expect(pdf.headers.get('content-type')).toBe('application/pdf');
		const printed = await pdfText(pdf.body);
		expect(printed).toContain('Neuer Wortlaut');
		expect(printed).toContain('Kaltmiete');
		expect((await call(`${letters}/rent_change/missing/pdf`)).status).toBe(404);
		expect((await call(`${letters}/unknown/${letterId}`)).status).toBe(400);

		// Valid letters larger than the default 64 KiB REST limit (e.g. 20 × 3,500 chars ≈ 70 KiB)
		// succeed and can be paged back in paragraph slices, while oversized bodies still return 413.
		const latest = (await call(path)).body.data;
		const longText = Array.from(
			{ length: 20 },
			(_, i) => `Absatz ${i + 1}: ` + 'x'.repeat(3500)
		).join('\n\n');
		expect(longText.length).toBeGreaterThan(64 * 1024);
		const longUpdate = await call(path, {
			method: 'POST',
			key: writer,
			body: JSON.stringify({ version: latest.version, text: longText })
		});
		expect(longUpdate.status).toBe(200);
		const page1 = (await call(`${path}?fromParagraph=1&maxParagraphs=8`)).body.data;
		expect(page1).toMatchObject({
			fromParagraph: 1,
			toParagraph: 8,
			totalParagraphs: 20,
			hasMore: true
		});
		expect(page1).not.toHaveProperty('version');
		const page2 = (await call(`${path}?fromParagraph=9&maxParagraphs=12`)).body.data;
		expect(page2).toMatchObject({
			fromParagraph: 9,
			toParagraph: 20,
			totalParagraphs: 20,
			hasMore: false,
			version: expect.any(String)
		});
		expect(`${page1.text}\n\n${page2.text}`).toBe(longText);
		const oversized = await call(path, {
			method: 'POST',
			key: writer,
			body: JSON.stringify({ version: page2.version, text: 'x'.repeat(512 * 1024) })
		});
		expect(oversized.status).toBe(413);
	});
});

describe('/api/v1', () => {
	it('refuses calls without a valid key', async () => {
		const missing = await call('/leases', { key: null });
		expect(missing.status).toBe(401);
		expect(missing.headers.get('www-authenticate')).toBe('Bearer realm="mietkartei"');
		expect(missing.body.error.code).toBe('unauthorized');
		expect((await call('/leases', { key: 'mk_wrong' })).status).toBe(401);
	});

	it('limits calls with a wrong key per address', async () => {
		let last;
		for (let i = 0; i < 121; i++)
			last = await call('/leases', { key: 'mk_x', address: '10.9.9.9' });
		expect(last?.status).toBe(429);
		expect(last?.headers.get('retry-after')).toBe('60');
	});

	it('filters discovery by grant and streams an account backup only with separate export access', async () => {
		for (const scope of ['capture', 'manage', 'export'] as const) {
			const result = await createApiKey(db, contextA, { name: scope, scope, lifetimeDays: 30 });
			if (!result.ok) throw new Error(result.reason);
			const key = result.key;
			const index = await call('', { key });
			expect(index.body.scope).toBe(scope);
			const paths = index.body.operations.map((entry: { path: string }) => entry.path);
			expect(paths.includes('/api/v1/settings')).toBe(scope === 'manage');
			expect(paths.includes('/api/v1/exports/account')).toBe(scope === 'export');
			const backup = await call('/exports/account', { key });
			if (scope !== 'export') {
				expect(backup.status).toBe(403);
				continue;
			}
			expect(backup.headers.get('cache-control')).toContain('no-store');
			expect(backup.headers.get('content-type')).toBe('application/zip');
			expect([...new Uint8Array(backup.body).slice(0, 2)]).toEqual([80, 75]);
		}
		expect(
			(await call('')).body.operations.every((op: { scope: string }) => op.scope === 'read')
		).toBe(true);
	});
	it('shows lease portal status and instalments without revealing the portal link or allowing a read key to reply', async () => {
		const { unitId } = await seedUnit(db, 'a');
		const id = await seedLease(db, 'a', unitId);
		const path = `/leases/${id}`;
		const created = await call(path + '/portal', { method: 'POST', key: await writeKey() });
		expect(created.body.data.linkUrl).toContain('/mieterportal/');
		const portal = await call(path + '/portal?includeInquiries=true');
		expect(portal.body.data).toMatchObject({ linkStatus: 'created', statements: [] });
		expect(JSON.stringify(portal.body)).not.toContain(created.body.data.linkUrl.split('/').at(-1));
		expect((await call(path + '/portal/inquiries/reply', { method: 'POST' })).status).toBe(403);
		expect((await call(path + '/instalments')).body.data).toMatchObject({
			revision: expect.any(String),
			agreements: [],
			pendingPayments: []
		});
	});

	it('lists the operations', async () => {
		const { status, body } = await call('');
		expect(status).toBe(200);
		expect(body.operations).toContainEqual(
			expect.objectContaining({
				method: 'GET',
				path: '/api/v1/leases/{id}/ledger',
				tool: 'get_rent_ledger'
			})
		);
	});

	it('publishes the guaranteed result fields and identifies newly created records', async () => {
		const key = await writeKey();
		const { body } = await call('', { key });
		expect(body.operations).toContainEqual(
			expect.objectContaining({
				tool: 'create_service_provider',
				outputSchema: expect.objectContaining({ required: ['ok', 'id'] })
			})
		);
		const created = await call('/service-providers', {
			key,
			method: 'POST',
			body: JSON.stringify({ name: 'Firma' })
		});
		expect(created.body.data).toEqual({ ok: true, id: expect.any(String), created: 'Firma' });
		const { id } = created.body.data;
		expect(
			(
				await call('/service-providers/' + id, {
					key,
					method: 'POST',
					body: JSON.stringify({ phone: '030 1' })
				})
			).body.data
		).toEqual({ ok: true, id });
	});

	it('answers an operation with the data of the key’s account', async () => {
		const { unitId, propertyId } = await seedUnit(db, 'a');
		const leaseId = await seedLease(db, 'a', unitId);
		const list = await call('/leases?status=active');
		expect(list.status).toBe(200);
		expect(list.body.data).toMatchObject([{ id: leaseId, propertyId }]);
		const ledger = await call(`/leases/${leaseId}/ledger?from=2025-01-01&to=2025-01-31`);
		expect(ledger.status).toBe(200);
		expect(ledger.body.data.lines).toHaveLength(1);
	});

	it('answers 404 for rows of another account and unknown paths', async () => {
		const other = await seedUnit(db, 'b');
		expect((await call(`/analysis?propertyId=${other.propertyId}`)).status).toBe(404);
		expect((await call(`/properties/${other.propertyId}`)).body).toEqual({
			error: { code: 'not_found', message: 'Property not found.' }
		});
		expect((await call('/nothing')).status).toBe(404);
		// An id that is no valid percent-encoding once decoded is just an unknown row.
		expect((await call('/leases/%25')).status).toBe(404);
		expect((await call('/leases/%25ff/ledger')).status).toBe(404);
	});

	it('writes with a write key from a JSON body and refuses read keys', async () => {
		const created = await createApiKey(db, contextA, {
			name: 'Schreiben',
			scope: 'write',
			lifetimeDays: 30
		});
		if (!created.ok) throw new Error(created.reason);
		const body = JSON.stringify({ title: 'Rauchmelder prüfen', dueDate: '2026-12-01' });
		expect((await call('/tasks', { method: 'POST', body })).body.error.code).toBe('forbidden');
		const task = await call('/tasks', { method: 'POST', body, key: created.key });
		expect(task.status).toBe(200);
		expect(task.body.data).toMatchObject({ title: 'Rauchmelder prüfen', done: false });
		const done = await call(`/tasks/${task.body.data.id}/done`, {
			method: 'POST',
			key: created.key
		});
		expect(done.body.data).toMatchObject({ done: true });
		expect((await call('/tasks', { method: 'POST', body: '[1]', key: created.key })).status).toBe(
			400
		);
		expect(
			(await call('/tasks', { method: 'POST', body: '{"title":', key: created.key })).body.error
				.code
		).toBe('invalid_json');
	});

	it('keeps task links, receipt payments and attached files independent', async () => {
		const writer = await writeKey();
		const post = async (path: string, data = {}) =>
			(await call(path, { method: 'POST', key: writer, body: JSON.stringify(data) })).body.data;
		const { propertyId } = await seedUnit(db, 'a');
		const task = await post('/tasks', { title: 'Rauchmelder prüfen', propertyId });
		const expense = await post('/expenses', {
			propertyId,
			description: 'Prüfung',
			date: '2025-03-05',
			category: 'maintenance',
			amount: 12500
		});
		const link = { id: expense.id };
		const path = `/tasks/${task.id}`;
		const receiptId = await seedCostItem(db, 'a', propertyId);
		const payments = `/cost-items/${receiptId}/payments`;
		const file = (
			await call('/documents', {
				method: 'POST',
				key: writer,
				body: upload({ expenseId: expense.id })
			})
		).body.data;
		expect((await call('/task-reminders')).body.data).toEqual(expect.any(Array));
		expect(await post(`${path}/expenses`, { expenses: [link] })).toMatchObject({
			expenses: [link]
		});
		await post(path, { note: 'Erledigt' });
		expect((await call(`${path}?includeCandidates=true`)).body.data).toMatchObject({
			note: 'Erledigt',
			expenses: [link],
			candidates: []
		});
		expect(await post(payments, { expenseIds: expense.id })).toMatchObject({ paid: 12500 });
		expect((await call(payments)).body.data).toMatchObject({ paid: 12500 });
		const unlink = `${payments}/${expense.id}/unlink`;
		const remove = `/documents/${file.id}/delete`;
		for (const url of [`${path}/expenses`, unlink, remove]) {
			expect((await call(url, { method: 'POST', body: '{}' })).status).toBe(403);
		}
		expect(await post(unlink)).toMatchObject({ paid: 0, payments: [] });
		expect(await post(remove)).toMatchObject({ ok: true });
		expect((await call(path)).body.data.expenses).toMatchObject([link]);
		expect(await post(`${path}/expenses`, { expenses: [] })).toMatchObject({ expenses: [] });
	});

	it('answers 400 for invalid parameters and 405 for the wrong method', async () => {
		const invalid = await call('/cost-items?year=zwanzig');
		expect(invalid.status).toBe(400);
		expect(invalid.body.error.message).toBe('"year" must be an integer.');
		expect((await call('/leases?sort=name')).status).toBe(400);
		expect((await call('/balances', { method: 'POST', body: '{}' })).status).toBe(405);
		expect((await call('/tasks/x/done')).status).toBe(405);
	});
});

describe('/api/v1/cost-items', () => {
	it('paginates filtered invoices, payments and receipts without losing tied rows', async () => {
		const { propertyId, unitId } = await seedUnit(db, 'a');
		const foreign = await seedUnit(db, 'b');
		const foreignItem = await seedCostItem(db, 'b', foreign.propertyId);
		const costItemId = await seedCostItem(db, 'a', propertyId, { invoiceDate: '2025-03-01' });
		const later = await seedCostItem(db, 'a', propertyId, { invoiceDate: '2025-04-01' });
		await seedCostItem(db, 'a', (await seedUnit(db, 'a')).propertyId, {
			invoiceDate: '2025-05-01'
		});
		const createdAt = new Date('2025-05-01T10:00:00Z');
		await db.insert(expenses).values(
			['p1', 'p2'].map((id) => ({
				id,
				accountId: 'a',
				costItemId,
				propertyId,
				unitId,
				amount: 15000,
				category: 'operating_costs' as const,
				date: '2025-03-05',
				description: 'Abschlag',
				createdAt
			}))
		);
		await db.insert(documents).values(
			['d2', 'd1'].map((id) => ({
				id,
				accountId: 'a',
				propertyId,
				costItemId,
				name: 'Beleg',
				createdAt,
				mimeType: 'application/pdf',
				size: 2,
				storageKey: id
			}))
		);
		await db.insert(documentCostItems).values([
			{ accountId: 'a', documentId: 'd1', costItemId: later },
			{ accountId: 'a', documentId: 'd2', costItemId: later }
		]);
		const items = `/cost-items?propertyId=${propertyId}&year=2025`;
		expect((await call(items)).body.data).toMatchObject([
			{ id: later, paid: 0, open: 60000 },
			{ id: costItemId, paid: 30000, open: 30000, receipts: [{}, {}] }
		]);
		expect((await call(items + '&limit=1&offset=1')).body.data).toMatchObject([
			{ id: costItemId, paid: 30000 }
		]);
		expect((await call(`/cost-items?id=${foreignItem}`)).body.data).toEqual([]);
		const linked = `/expenses?propertyId=${propertyId}&unitId=${unitId}&category=operating_costs&costItemId=${costItemId}`;
		expect((await call(linked)).body.data).toMatchObject([{ id: 'p1' }, { id: 'p2' }]);
		expect((await call(linked + '&limit=1&offset=1')).body.data).toMatchObject([{ id: 'p2' }]);
		expect((await call(linked + '&offset=2')).body.data).toEqual([]);
		expect((await call('/expenses?id=p2')).body.data).toMatchObject([{ id: 'p2' }]);
		expect((await call(`/expenses?costItemId=${later}`)).body.data).toEqual([]);
		expect(
			(await call(`/documents?costItemId=${costItemId}&offset=1&limit=1`)).body.data
		).toMatchObject([{ id: 'd2', costItemIds: expect.arrayContaining([costItemId, later]) }]);
		expect((await call(`/documents?costItemId=${later}&offset=0&limit=1`)).body.data).toMatchObject(
			[{ id: 'd1', costItemIds: expect.arrayContaining([costItemId, later]) }]
		);
		expect((await call(`/documents?costItemId=${later}&offset=1&limit=1`)).body.data).toMatchObject(
			[{ id: 'd2', costItemIds: expect.arrayContaining([costItemId, later]) }]
		);
		expect((await call('/expenses?offset=-1')).status).toBe(400);
		expect((await call('/expenses?offset=100001')).status).toBe(400);
		expect((await call('/cost-items?limit=201')).status).toBe(400);
		expect((await call('/documents?limit=0')).status).toBe(400);
	});

	it('allocates the metering service invoice across a tenant change and keeps an approved statement intact', async () => {
		const writer = await writeKey();
		const { propertyId, unitId } = await seedUnit(db, 'a');
		const former = await seedTenant(db, 'a', {
			street: 'Parkweg 1',
			postalCode: '10115',
			city: 'Berlin'
		});
		const before = await seedLease(db, 'a', unitId, { endDate: '2025-04-30', tenantIds: [former] });
		const after = await seedLease(db, 'a', unitId, {
			startDate: '2025-05-01',
			tenantIds: [await seedTenant(db, 'a', { lastName: 'Neumann' })]
		});
		await ensureDefaults(db, 'a');
		const categoryId = (await listCategories(db, 'a')).find((c) => c.name === 'Heizung')!.id;
		const allocationKeyId = (await listKeys(db, 'a')).find((k) => k.kind === 'direct')!.id;
		const period = { propertyId, periodStart: '2025-01-01', periodEnd: '2025-12-31' };
		const unitAmounts = [
			{ unitId, leaseId: before, amount: 31000 },
			{ unitId, leaseId: after, amount: 35000 }
		];
		const requestId = crypto.randomUUID();
		const input = {
			...period,
			requestId,
			categoryId,
			allocationKeyId,
			description: 'Heizkosten laut Messdienst',
			amount: 66000,
			unitAmounts
		};
		const post = (path: string, data: unknown, token = writer) =>
			call(path, { method: 'POST', key: token, body: JSON.stringify(data) });
		const path = `/cost-items/${requestId}`;
		const list = async () => (await call('/cost-items?year=2025')).body.data;
		expect((await post('/cost-items', input, key)).status).toBe(403);
		expect((await post('/cost-items', input)).body.data).toMatchObject({ id: requestId });
		expect((await post('/cost-items', { ...input, unitAmounts: [] })).status).toBe(200);
		expect((await post(path, { unitAmounts: [] }, key)).status).toBe(403);
		expect((await post(path, { unitAmounts: [unitAmounts[0], unitAmounts[0]] })).status).toBe(400);
		expect((await post(path, { supplier: 'Messdienst' })).status).toBe(200);
		expect(await list()).toMatchObject([
			{
				id: requestId,
				supplier: 'Messdienst',
				unitAmounts: expect.arrayContaining(unitAmounts)
			}
		]);
		const draft = await createStatement(db, contextA, period);
		if (!draft.ok) throw new Error(draft.message);
		const totals = async () => {
			const view = (await getStatement(db, 'a', draft.id))!;
			return Object.fromEntries(view.result.leases.map((row) => [row.leaseId, row.costsTotal]));
		};
		const expected = { [before]: 31000, [after]: 35000 };
		expect(await totals()).toEqual(expected);
		expect(
			await approveStatement(
				db,
				contextA,
				draft.id,
				{ lateApprovalJustified: false, note: null },
				{ today: '2026-03-01' }
			)
		).toMatchObject({ ok: true });
		expect((await post(path, { unitAmounts: [{ unitId, amount: 64000 }] })).status).toBe(200);
		expect(await list()).toMatchObject([
			{ unitAmounts: [{ unitId, leaseId: null, amount: 64000 }] }
		]);
		expect((await post(path, { unitAmounts: [] })).status).toBe(200);
		expect(await list()).toMatchObject([{ unitAmounts: [] }]);
		expect(await totals()).toEqual(expected);
	});
});

describe('/api/v1/properties/{id}', () => {
	it('previews without a write grant and changes only the loan plan identified by the path', async () => {
		const writer = await writeKey();
		const { propertyId, unitId } = await seedUnit(db, 'a');
		const leaseId = await seedLease(db, 'a', unitId, { tenantIds: [await seedTenant(db, 'a')] });
		const base = `/properties/${propertyId}`;
		const body = JSON.stringify({
			leaseId,
			subject: 'Prüfung {{Einheit}}',
			body: '{{Anrede}}\n\nBitte melden Sie die Zählerstände.'
		});
		const preview = await call(`${base}/letters/preview`, { method: 'POST', body });
		expect(preview.body.data).toMatchObject({
			leaseId,
			version: expect.any(String),
			complete: false
		});
		expect((await call(`${base}/letters/preview/pdf`, { method: 'POST', body })).status).toBe(400);
		await updateLandlord(db, contextA, { ...address, landlordName: 'Vera Vermieterin' });
		const rendered = await call(`${base}/letters/preview/pdf`, { method: 'POST', body });
		expect(rendered.headers.get('content-type')).toBe('application/pdf');
		expect(await pdfText(rendered.body)).toContain('Zählerstände');
		expect((await call(`${base}/letters`)).body.data).toEqual([]);
		const plan = JSON.stringify({
			bank: 'Bank A',
			principal: 10000000,
			payment: 60000,
			annualRate: 3,
			disbursementDate: '2024-01-01',
			fixedUntilDate: '2034-01-01',
			leadMonths: 12
		});
		expect((await call(`${base}/loans`, { method: 'POST', body: plan })).status).toBe(403);
		const created = await call(`${base}/loans`, { method: 'POST', key: writer, body: plan });
		const loan = `${base}/loans/${created.body.data.id}`;
		expect(
			(
				await call(loan, {
					method: 'POST',
					key: writer,
					body: JSON.stringify({ loanId: 'other', bank: 'Bank B' })
				})
			).status
		).toBe(200);
		expect((await call(loan)).body.data).toMatchObject({ bank: 'Bank B', payment: 60000 });
		expect((await call(`${loan}/delete`, { method: 'POST', key: writer })).status).toBe(200);
		expect((await call(loan)).status).toBe(404);
	});
});

describe('/api/v1/documents', () => {
	it('previews and confirms a multipart camt statement for the chosen IBAN only', async () => {
		const key = await writeKey('manage');
		const iban = 'DE02120300000000202051';
		const created = await call('/bank-accounts', {
			method: 'POST',
			key,
			body: JSON.stringify({ iban, name: 'Mietkonto', holder: 'Erika' })
		});
		const path = '/bank-accounts/' + created.body.data.id + '/imports';
		const statement = (iban: string) => `<Stmt><Acct><Id><IBAN>${iban}</IBAN></Id></Acct>
			<Ntry><Amt Ccy="EUR">850.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Sts>BOOK</Sts>
			<BookgDt><Dt>2026-10-01</Dt></BookgDt></Ntry></Stmt>`;
		const xml = `<?xml version="1.0" encoding="UTF-8"?>
			<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02">
			<BkToCstmrStmt>${statement(iban)}${statement('DE89370400440532013000')}</BkToCstmrStmt></Document>`;
		const file = new File([xml], 'auszug.xml', { type: 'application/xml' });
		const preview = await call(path + '/preview', { method: 'POST', key, body: upload({}, file) });
		expect(preview.body.data).toMatchObject({
			counts: { new: 1, invalid: 1 },
			rows: [{ row: { amount: 850_00 } }, { row: null }]
		});
		const fields = { previewVersion: preview.body.data.previewVersion, confirm: 'true' };
		expect((await call(path, { method: 'POST', body: upload(fields, file) })).status).toBe(403);
		const commit = await call(path, { method: 'POST', key, body: upload(fields, file) });
		expect(commit.body.data).toMatchObject({ imported: 1, invalid: 1 });
		expect((await call('/bank-imports', { key })).body.data).toMatchObject([
			{ id: commit.body.data.importId, fileName: file.name, rowCount: 2, importedCount: 1 }
		]);
	});

	it('uploads a file into the inbox, lists and downloads it', async () => {
		const writer = await writeKey();
		const uploaded = await call('/documents', {
			method: 'POST',
			key: writer,
			body: upload({ name: 'Schornsteinfeger 2026' })
		});
		expect(uploaded.status).toBe(200);
		expect(uploaded.body.data).toMatchObject({
			name: 'Schornsteinfeger 2026.pdf',
			mimeType: 'application/pdf',
			size: 17,
			propertyId: null,
			expenseId: null
		});
		expect(uploaded.body.data).not.toHaveProperty('storageKey');
		const { id } = uploaded.body.data;

		const inbox = await call('/documents?unassigned=true');
		expect(inbox.body.data).toMatchObject([{ id }]);
		const file = await call(`/documents/${id}/file`);
		expect(file.status).toBe(200);
		expect(file.headers.get('content-type')).toBe('application/pdf');
		expect(file.headers.get('content-disposition')).toContain('attachment');
		expect(new TextDecoder().decode(file.body)).toBe('%PDF-1.4 Rechnung');
		expect((await call('/documents/unknown/file')).status).toBe(404);
	});

	it('stores a file once per requestId and links it on upload', async () => {
		const writer = await writeKey();
		const { propertyId } = await seedUnit(db, 'a');
		const requestId = '7d4f7c55-2a51-4d7c-9a0e-3c1f5b2b8e10';
		const body = () => upload({ requestId, propertyId });
		const first = await call('/documents', { method: 'POST', key: writer, body: body() });
		const again = await call('/documents', { method: 'POST', key: writer, body: body() });
		expect(first.body.data).toMatchObject({ id: requestId, propertyId });
		expect(again.body.data).toEqual(first.body.data);
		expect((await call('/documents')).body.data).toHaveLength(1);
		expect((await call('/documents?unassigned=true')).body.data).toEqual([]);
	});

	it('answers an overlapping retry with the document of the call that won', async () => {
		const writer = await writeKey();
		const requestId = '0f8a2b7c-6c1e-4f55-8d1b-2a4e9c3d7b61';
		const files = memoryStorage();
		const put = files.put.bind(files);
		let overlapped = false;
		// While this call writes its file, the first call finishes and stores the document.
		files.put = async (key, body, type) => {
			await put(key, body, type);
			if (overlapped) return;
			overlapped = true;
			await call('/documents', {
				method: 'POST',
				key: writer,
				body: upload({ requestId, name: 'Erster' })
			});
		};
		storage.current = files;
		const retry = await call('/documents', {
			method: 'POST',
			key: writer,
			body: upload({ requestId, name: 'Zweiter' })
		});
		expect(retry.status).toBe(200);
		expect(retry.body.data).toMatchObject({ id: requestId, name: 'Erster.pdf' });
		expect((await call('/documents')).body.data).toHaveLength(1);
	});

	it('says when a requestId is taken by a document of another account', async () => {
		const writer = await writeKey();
		const requestId = '3c9e6a1d-8b2f-4e7a-9d5c-1f0b2a3c4d5e';
		const foreign = await storeDocument(db, contextB, {
			id: requestId,
			name: 'Fremd.pdf',
			mimeType: 'application/pdf',
			bytes: new TextEncoder().encode('%PDF-1.4 b')
		});
		expect(foreign.ok).toBe(true);
		const taken = await call('/documents', {
			method: 'POST',
			key: writer,
			body: upload({ requestId })
		});
		expect(taken.status).toBe(409);
		expect(taken.body.error.code).toBe('request_id_taken');
		expect((await call('/documents')).body.data).toEqual([]);
	});

	it('assigns a document from the inbox to an expense', async () => {
		const writer = await writeKey();
		const { propertyId } = await seedUnit(db, 'a');
		const expense = await createExpense(db, contextA, {
			date: '2026-03-01',
			amount: 24000,
			category: 'maintenance',
			scope: { kind: 'property', id: propertyId },
			description: 'Heizungswartung'
		});
		if (!expense.ok) throw new Error(expense.reason);
		const { id } = (await call('/documents', { method: 'POST', key: writer, body: upload() })).body
			.data;
		const linked = await call(`/documents/${id}/links`, {
			method: 'POST',
			key: writer,
			body: JSON.stringify({ expenseId: expense.id, propertyId })
		});
		expect(linked.body.data).toMatchObject({ id, expenseId: expense.id, propertyId });
		expect((await call(`/documents?expenseId=${expense.id}`)).body.data).toHaveLength(1);
		const foreign = await seedUnit(db, 'b');
		const refused = await call(`/documents/${id}/links`, {
			method: 'POST',
			key: writer,
			body: JSON.stringify({ propertyId: foreign.propertyId })
		});
		expect(refused.status).toBe(404);
		expect(
			(
				await call('/documents/unknown/links', {
					method: 'POST',
					key: writer,
					body: JSON.stringify({})
				})
			).status
		).toBe(404);
	});

	it('refuses uploads without a write key, a file or a multipart body', async () => {
		expect((await call('/documents', { method: 'POST', body: upload() })).body.error.code).toBe(
			'forbidden'
		);
		const writer = await writeKey();
		const missing = new FormData();
		missing.set('name', 'Ohne Datei');
		const noFile = await call('/documents', { method: 'POST', key: writer, body: missing });
		expect(noFile.status).toBe(400);
		expect(noFile.body.error.message).toBe('Send the file in the multipart field "file".');
		const json = await call('/documents', { method: 'POST', key: writer, body: '{}' });
		expect(json.status).toBe(415);
		const empty = await call('/documents', {
			method: 'POST',
			key: writer,
			body: upload({}, new File([''], 'leer.pdf'))
		});
		expect(empty.status).toBe(400);
		const unknown = await call('/documents', {
			method: 'POST',
			key: writer,
			body: upload({ color: 'blau' })
		});
		expect(unknown.body.error.message).toBe('Unknown parameter "color".');
	});

	it('refuses malformed multipart bodies and files over the limit', async () => {
		const writer = await writeKey();
		const twoFiles = upload();
		twoFiles.append('file', new File(['%PDF-1.4 b'], 'b.pdf', { type: 'application/pdf' }));
		expect(
			(await call('/documents', { method: 'POST', key: writer, body: twoFiles })).body
		).toEqual({
			error: { code: 'invalid_input', message: 'Send exactly one file in the field "file".' }
		});
		const fileAsName = upload();
		fileAsName.set('name', new File(['x'], 'x.txt'));
		expect(
			(await call('/documents', { method: 'POST', key: writer, body: fileAsName })).body.error
				.message
		).toBe('"name" must be text, not a file.');
		const textAsFile = new FormData();
		textAsFile.set('file', 'kein PDF');
		expect(
			(await call('/documents', { method: 'POST', key: writer, body: textAsFile })).status
		).toBe(400);
		const large = new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'gross.pdf');
		const tooLarge = await call('/documents', {
			method: 'POST',
			key: writer,
			body: upload({}, large)
		});
		expect(tooLarge.status).toBe(413);
		expect(tooLarge.body.error.message).toBe('The file may have at most 10 MB.');
		const huge = new File([new Uint8Array(11 * 1024 * 1024)], 'riesig.pdf');
		// Send the encoded multipart bytes as they arrive over HTTP. Cancelling Node 24's
		// FormData encoder mid-upload can otherwise enqueue into an already closed stream.
		const body = await new Response(upload({}, huge)).blob();
		const oversized = await call('/documents', { method: 'POST', key: writer, body });
		expect(oversized.status).toBe(413);
		expect(oversized.body.error.code).toBe('too_large');
		const broken = await POST({
			request: new Request('http://localhost/api/v1/documents', {
				method: 'POST',
				headers: {
					authorization: `Bearer ${writer}`,
					'content-type': 'multipart/form-data; boundary=x'
				},
				body: 'not multipart'
			}),
			url: new URL('http://localhost/api/v1/documents'),
			params: { path: 'documents' },
			locals: { db, user: undefined },
			getClientAddress: () => '10.0.0.1'
		} as never);
		expect(broken.status).toBe(400);
	});

	it('lists the upload and the download in the index, but not as MCP tools', async () => {
		const { body } = await call('', { key: await writeKey() });
		expect(body.operations).toContainEqual(
			expect.objectContaining({ method: 'POST', path: '/api/v1/documents', body: 'multipart' })
		);
		for (const path of [
			'/api/v1/documents/{id}/file',
			'/api/v1/appointments/{id}/notice/pdf',
			'/api/v1/leases/{id}/handovers/{kind}/pdf',
			'/api/v1/statements/{id}/leases/{leaseId}/pdf'
		]) {
			const download = body.operations.find(
				(operation: { path: string }) => operation.path === path
			);
			expect(download).toBeDefined();
			expect(download).not.toHaveProperty('tool');
		}
	});
});

describe('printable appointment notices and handovers', () => {
	it('edits the notice, renders it with the active link and removes that link after revocation', async () => {
		const post = { method: 'POST' as const, key: await writeKey() };
		const created = await call('/appointments', {
			...post,
			body: JSON.stringify({ title: 'Heizungswartung' })
		});
		const route = `/appointments/${created.body.data.id}`;
		const text = 'Bitte Zugang zum Heizraum freihalten.';
		expect(
			(await call(route + '/notice', { ...post, body: JSON.stringify({ text }) })).status
		).toBe(200);
		const detail = await call(route + '?includeNoticeText=true&includeBookingUrl=true');
		const { bookingUrl } = detail.body.data;
		expect(detail.body.data).toMatchObject({ noticeText: text, bookingUrl: expect.any(String) });
		const pdf = await call(route + '/notice/pdf');
		expect(pdf.headers.get('content-type')).toBe('application/pdf');
		expect(pdf.headers.get('cache-control')).toBe('private, no-store');
		const printed = await pdfText(pdf.body);
		expect(printed).toContain(text);
		expect(printed).toContain(bookingUrl);
		expect((await call(route + '/link/revoke', post)).status).toBe(200);
		const locked = await pdfText((await call(route + '/notice/pdf')).body);
		expect(locked).toContain(text);
		expect(locked).not.toContain(bookingUrl);
	});

	it('puts the protocol on the lease in the URL, attaches a photo and prints the selected kind only', async () => {
		const { unitId, propertyId } = await seedUnit(db, 'a');
		const leaseId = await seedLease(db, 'a', unitId);
		const route = `/leases/${leaseId}/handovers/move_in`;
		const post = { method: 'POST' as const, key: await writeKey() };
		const body = JSON.stringify({
			id: 'ignored',
			kind: 'move_out',
			date: '2025-01-02',
			rooms: [{ name: 'Balkon', condition: 'damaged', note: 'Riss im Boden' }]
		});
		expect((await call(route, { method: 'POST', body })).status).toBe(403);
		const saved = await call(route, { ...post, body });
		expect(saved.body.data).toMatchObject({ leaseId, kind: 'move_in' });
		const { handoverId } = saved.body.data;
		const photo = new File([new Uint8Array([0xff, 0xd8, 0xff, 0x01])], 'Balkon.jpg', {
			type: 'image/jpeg'
		});
		const uploaded = await call('/documents', {
			...post,
			body: upload({ leaseId, handoverId }, photo)
		});
		expect(uploaded.body.data).toMatchObject({ leaseId, propertyId, handoverId });
		expect((await call(route + '?kind=move_out')).body.data).toMatchObject({
			kind: 'move_in',
			photos: [{ id: uploaded.body.data.id, name: 'Balkon.jpg' }]
		});
		const pdf = await call(route + '/pdf');
		expect(pdf.headers.get('content-type')).toBe('application/pdf');
		expect(pdf.headers.get('cache-control')).toBe('private, no-store');
		expect(await pdfText(pdf.body)).toContain('Riss im Boden');
		expect((await call(`/leases/${leaseId}/handovers/move_out/pdf`)).status).toBe(404);
		expect((await call(route + '/delete', post)).status).toBe(200);
		expect((await call(route + '/pdf')).status).toBe(404);
	});
});

describe('/api/v1/statements/{id}/leases/{leaseId}/pdf', () => {
	it('returns the correct approved letter for each tenancy and rejects drafts and other accounts', async ({
		onTestFinished
	}) => {
		// Review the draft on the day of approval, before the 2025 statement becomes late.
		vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-03-01T10:00:00Z') });
		onTestFinished(() => {
			vi.useRealTimers();
		});
		const statementId = (await createReferenceData(db, contextA, referenceCase('mieterwechsel')!))!;
		const draft = (await getStatement(db, 'a', statementId))!;
		// Two tenancies of the same unit in the same statement period.
		const leaseId = draft.result.leases.find(
			(lease) => lease.tenants[0].firstName === 'Petra'
		)!.leaseId;
		const nextId = draft.result.leases.find(
			(lease) => lease.tenants[0].firstName === 'Deniz'
		)!.leaseId;
		const url = (id: string) => `/statements/${statementId}/leases/${id}/pdf`;
		const forLease = (id: string) => call(`/statements/${statementId}?leaseId=${id}`);
		expect((await forLease('unknown')).status).toBe(404);
		const selected = (await forLease(leaseId)).body.data;
		expect(selected).toMatchObject({
			statement: { status: 'draft' },
			result: { leases: [{ leaseId }] },
			paymentPreviews: { [leaseId]: { leaseId } },
			recipients: { [leaseId]: { leaseId } },
			leaseResults: []
		});
		expect(selected).not.toHaveProperty('recipientVersion');
		expect(JSON.stringify(selected)).not.toContain(nextId);

		// Drafts are not approved yet.
		const before = await call(url(leaseId));
		expect(before.status).toBe(404);
		expect(before.body.error.code).toBe('not_found');

		// Approve the statement and download the PDF with a read key.
		const approved = await approveStatement(db, contextA, statementId, {
			lateApprovalJustified: false,
			note: null,
			recipientVersion: draft.recipientVersion ?? undefined,
			confirmedRecipientIds: Object.values(draft.recipients)
				.filter((recipient) => recipient.reviewReason)
				.map((recipient) => recipient.leaseId)
		});
		expect(approved).toMatchObject({ ok: true });

		const frozen = (await forLease(leaseId)).body.data;
		expect(frozen).toMatchObject({
			statement: { status: 'approved' },
			result: { leases: [{ leaseId }] },
			leaseResults: [{ leaseId }]
		});
		expect(frozen.paymentPreviews).toEqual({});
		expect(JSON.stringify(frozen)).not.toContain(nextId);
		const full = (await call(`/statements/${statementId}`)).body.data;
		expect(full.leaseResults).toHaveLength(draft.result.leases.length);
		expect(full).not.toHaveProperty('unbilledPayments');

		const pdf = await call(url(leaseId));
		expect(pdf.status).toBe(200);
		expect(pdf.headers.get('content-type')).toBe('application/pdf');
		expect(pdf.headers.get('cache-control')).toBe('private, no-store');
		const filename = pdf.headers.get('content-disposition');
		expect(filename).toContain('.pdf"');
		const text = await pdfText(pdf.body);
		expect(text).toContain('Petra Schulz');
		expect(text).not.toContain('Deniz');
		const next = await call(url(nextId));
		expect(next.status).toBe(200);
		expect(next.headers.get('content-disposition')).not.toBe(filename);
		const nextText = await pdfText(next.body);
		expect(nextText).toContain('Deniz');
		expect(nextText).not.toContain('Petra Schulz');

		// As for other REST routes, the path takes precedence over query parameters.
		const repeat = await call(url(leaseId) + `?id=other&leaseId=${nextId}`);
		expect(repeat.headers.get('content-disposition')).toBe(filename);
		expect(await pdfText(repeat.body)).toBe(text);

		// Unknown lease or other account are rejected with 404.
		expect((await call(url('unknown'))).status).toBe(404);
		const otherKey = await createApiKey(db, contextB, {
			name: 'Other',
			scope: 'read',
			lifetimeDays: 30
		});
		if (!otherKey.ok) throw new Error(otherKey.reason);
		expect((await call(url(leaseId), { key: otherKey.key })).status).toBe(404);
	});
});

it('edits private use and allocation by REST, with the property fixed by the path', async () => {
	const { propertyId, unitId } = await seedUnit(db, 'a');
	const route = `/properties/${propertyId}/tax`;
	const post = { method: 'POST' as const, key: await writeKey() };
	const body = JSON.stringify({ id: 'ignored', unitId, startDate: '2025-10-01' });
	expect((await call(route + '/self-use', { method: 'POST', body })).status).toBe(403);
	const created = await call(route + '/self-use', { ...post, body });
	const { periodId } = created.body.data;
	expect(
		(
			await call(route + '/rental-share', {
				...post,
				body: JSON.stringify({ year: 2025, rentalShare: 80 })
			})
		).status
	).toBe(200);
	expect((await call(route + '?year=2025')).body.data).toMatchObject({
		selfUse: [{ id: periodId, unitId }],
		usage: { manualShare: 80 }
	});
	expect((await call(route + '/january-rents?year=2025')).body.data).toEqual([]);
	expect(
		(await call(route + '/self-use/delete', { ...post, body: JSON.stringify({ periodId }) })).status
	).toBe(200);
});
