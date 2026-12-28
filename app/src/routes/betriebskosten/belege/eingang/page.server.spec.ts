import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoiceFixture } from '#lib/domain/invoice-fixture.ts';
import type { Draft } from '#lib/domain/receipt-draft.ts';
import type { Database } from '#lib/server/db/index.ts';
import { getDocument } from '#lib/server/documents.ts';
import { ensureDefaults } from '#lib/server/operating-costs.ts';
import {
	memoryStorage,
	outcome,
	routeEvent,
	seedCostItem,
	seedUnit,
	testDatabase
} from '#lib/server/testing.ts';
import { actions, load } from './+page.server';

const storage = vi.hoisted(() => ({
	current: undefined as unknown as ReturnType<typeof memoryStorage>
}));
vi.mock('#lib/server/storage/index.ts', async (original) => ({
	...(await original<typeof import('#lib/server/storage/index.ts')>()),
	getStorage: async () => storage.current
}));

let db: Database;

beforeEach(async () => {
	storage.current = memoryStorage();
	db = await testDatabase();
	await seedUnit(db, 'a');
	await ensureDefaults(db, 'a');
});

async function uploadDraft() {
	const file = new File([invoiceFixture()], 'rechnung.xml', { type: 'application/xml' });
	const uploaded = await outcome(() => actions.upload(routeEvent(db, { form: { file } })));
	const { current, queue } = (await load(routeEvent(db))) as {
		current: Draft & { id: string };
		queue: { id: string }[];
	};
	expect(uploaded).toMatchObject({ data: { id: current.id, notice: 'Zur Prüfung gespeichert.' } });
	expect(queue.map((entry) => entry.id)).toEqual([current.id]);
	return current;
}

function reviewForm(form: Record<string, string>) {
	return outcome(() => actions.review(routeEvent(db, { form })));
}

describe('receipt inbox route actions', () => {
	it('rejects unreadable form data during review and acceptance', async () => {
		for (const fields of ['{', ' '.repeat(32001), '{}']) {
			const form = { fields, decision: 'accept' };
			expect(await outcome(() => actions.check(routeEvent(db, { form })))).toMatchObject({
				fail: 400
			});
			expect(await outcome(() => actions.review(routeEvent(db, { form })))).toMatchObject({
				fail: 400
			});
		}
	});

	it('accepts only the confirmation for the current invoice values and warnings', async () => {
		const { id, revision, fields } = await uploadDraft();
		await seedCostItem(db, 'a', fields.propertyId, {
			amount: 11900,
			supplier: fields.supplier,
			invoiceDate: fields.invoiceDate,
			categoryId: fields.categoryId,
			description: fields.description
		});
		const input = (total: string) => ({ id, fields: JSON.stringify({ ...fields, total }) });
		const check = async (total: string) =>
			(await actions.check(routeEvent(db, { form: input(total) }))) as {
				warnings: string[];
				confirmation: string;
			};
		const submit = (total: string, confirm: string) =>
			reviewForm({ ...input(total), revision, decision: 'accept', confirm });

		const before = await check('119,00');
		expect(before.warnings.join(' ')).toContain('Mögliche Dublette');
		const after = await check('199,00');
		expect(after.warnings.join(' ')).toContain('mehr als 20');
		expect(after.warnings.join(' ')).toContain('Zeitraums');
		expect(await submit('199,00', before.confirmation)).toMatchObject({ fail: 400 });
		expect(await submit('199,00', 'on')).toMatchObject({ fail: 400 });
		// The warning text stays the same for another amount above the threshold.
		expect(await submit('299,00', after.confirmation)).toMatchObject({ fail: 400 });
		expect(await submit('199,00', after.confirmation)).toMatchObject({
			data: { notice: 'Beleg übernommen.' }
		});
		expect(await submit('199,00', after.confirmation)).toMatchObject({ fail: 400 });
	});

	it('dismisses the selected draft and reopens its original without creating a copy', async () => {
		const { id, revision } = await uploadDraft();
		const dismiss = () => reviewForm({ id, revision, decision: 'dismiss' });
		expect(await dismiss()).toMatchObject({ data: { id } });
		expect(await dismiss()).toMatchObject({ fail: 400 });
		expect(await load(routeEvent(db))).toMatchObject({ current: null, queue: [], loose: [{ id }] });
		const reopen = () =>
			outcome(() => actions.upload(routeEvent(db, { form: { documentId: id } })));
		expect(await reopen()).toMatchObject({ data: { id } });
		expect(await reopen()).toMatchObject({ fail: 400 });
		expect(await load(routeEvent(db, { url: '/?id=' + id }))).toMatchObject({
			current: { id },
			loose: []
		});
	});

	it('uploads an XML invoice, loads the queue, saves edits and accepts once', async () => {
		const { id, revision, fields } = await uploadDraft();
		const updated = JSON.stringify({ ...fields, description: 'Gartenarbeit Frühjahr' });
		expect(await reviewForm({ id, revision, decision: 'unknown', fields: updated })).toMatchObject({
			fail: 400
		});
		const saved = await reviewForm({ id, revision, decision: 'save', fields: updated });
		expect(saved).toMatchObject({ data: { notice: 'Entwurf gespeichert.' } });

		const doc = await getDocument(db, 'a', id);
		const draft = JSON.parse(doc!.receiptDraft!) as Draft;
		const form = { id, fields: JSON.stringify(draft.fields) };
		expect(await actions.check(routeEvent(db, { form }))).toMatchObject({ warnings: [] });
		const accepted = await reviewForm({ ...form, revision: draft.revision, decision: 'accept' });
		expect(accepted).toMatchObject({ data: { notice: 'Beleg übernommen.' } });
	});
});
