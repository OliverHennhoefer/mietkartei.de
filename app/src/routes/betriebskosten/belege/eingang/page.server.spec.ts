import { beforeEach, describe, it, expect, vi } from 'vitest';
import { invoiceFixture } from '#lib/domain/invoice-fixture.ts';
import {
	memoryStorage,
	outcome,
	routeEvent,
	seedUnit,
	testDatabase,
	contextA
} from '#lib/server/testing.ts';
import { getDocument, storeDocument } from '#lib/server/documents.ts';
import { listCostItems } from '#lib/server/operating-costs.ts';
import { actions, load } from './+page.server';

const storage = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('#lib/server/storage/index.ts', async (original) => ({
	...(await original<typeof import('#lib/server/storage/index.ts')>()),
	getStorage: async () => storage.current
}));
let db: Awaited<ReturnType<typeof testDatabase>>;
beforeEach(async () => {
	db = await testDatabase();
	await seedUnit(db, 'a');
	storage.current = memoryStorage();
});
const request = (form: Record<string, string | File>) => routeEvent(db, { form });
const upload = (month = '01') =>
	actions.upload(
		request({ file: new File([invoiceFixture(month)], 'test.xml', { type: 'application/xml' }) })
	);
async function current() {
	const page = await load(routeEvent(db));
	if (!page?.current) throw new Error('No current draft');
	return {
		id: page.current.id,
		revision: page.current.revision,
		fields: JSON.stringify(page.current.fields)
	};
}
describe('receipt inbox page', () => {
	it('starts empty, preselects a draft by its URL and sends no internal fields', async () => {
		expect(await outcome(() => load(routeEvent(db, { user: null })))).toMatchObject({
			redirect: '/anmelden'
		});
		expect(await load(routeEvent(db))).toMatchObject({ queue: [], current: null });
		await upload();
		const first = await current();
		await upload('02');
		const page = await load(routeEvent(db, { url: '/?id=' + first.id }));
		expect(page).toMatchObject({
			current: { id: first.id, eligible: true, facts: { identity: '' } }
		});
		expect(page?.queue).toHaveLength(2);
		expect(JSON.stringify(page)).not.toContain('DE123456789');
		expect(JSON.stringify(page)).not.toContain('storageKey');
		expect(await actions.check(request(first))).toMatchObject({ warnings: [], payments: [] });
		expect(await actions.review(request({ ...first, decision: 'save' }))).toHaveProperty('id');
		expect(
			await outcome(() => actions.review(request({ ...first, decision: 'accept' })))
		).toMatchObject({ fail: 400 });
		const fresh = await current();
		expect(await actions.review(request({ ...fresh, decision: 'dismiss' }))).toHaveProperty('id');
		expect(await getDocument(db, 'a', fresh.id)).toMatchObject({ receiptDraft: null });
	});
	it('can review an existing document, create a rule and deactivate it', async () => {
		const stored = await storeDocument(db, contextA, {
			name: 'per-api.xml',
			mimeType: 'application/xml',
			bytes: new TextEncoder().encode(invoiceFixture())
		});
		if (!stored.ok) throw new Error();
		expect((await load(routeEvent(db)))?.loose).toHaveLength(1);
		await actions.upload(request({ documentId: stored.id }));
		const draft = await current();
		expect(
			await actions.review(request({ ...draft, decision: 'accept', rule: 'on' }))
		).toHaveProperty('items');
		expect((await load(routeEvent(db)))?.rules).toHaveLength(1);
		expect(await actions.disable(request({ id: stored.id }))).toHaveProperty('id');
		expect((await load(routeEvent(db)))?.rules).toHaveLength(0);
		expect(await listCostItems(db, 'a')).toHaveLength(1);
	});
	it('never promotes an incomplete or malformed post', async () => {
		for (const action of ['review', 'check'] as const) {
			for (const fields of ['{', '{}', ' '.repeat(32001)]) {
				expect(await outcome(() => actions[action](request({ fields })))).toMatchObject({
					fail: 400
				});
			}
		}
		expect(await outcome(() => actions.upload(request({})))).toMatchObject({ fail: 400 });
		await upload();
		const form = await current();
		expect(await outcome(() => actions.review(request(form)))).toMatchObject({ fail: 400 });
		expect(await listCostItems(db, 'a')).toHaveLength(0);
	});
});
