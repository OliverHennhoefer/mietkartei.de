import { unzipSync } from 'fflate';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { statementChecklist } from '../statement-checklist';
import type { Database } from './db';
import { bankAccounts, documents, expenses, tenants, units } from './db/schema';
import { storeDocument, updateDocumentLinks } from './documents';
import { receiptPackage } from './statement-receipts';
import { dismissHints } from './hints';
import { saveRoom } from './rooms';
import { reviewStatement, statementTasks } from './statement-review';
import * as statements from './statements';
import {
	contextA,
	contextB,
	managerA,
	memoryStorage,
	ownerA,
	seedCostItem,
	seedLease,
	seedTenant,
	seedUnit,
	testDatabase
} from './testing';

let db: Database;
const period = { periodStart: '2025-01-01', periodEnd: '2025-12-31' };
const approval = { lateApprovalJustified: false, note: null };

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date('2026-03-02T10:00:00Z'));
	db = await testDatabase();
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
});

async function draft(propertyId: string, context = contextA, dates = period) {
	const created = await statements.createStatement(db, context, { propertyId, ...dates });
	if (!created.ok) throw new Error(created.message);
	return created.id;
}

describe('statement review', () => {
	it('counts one original once per package, covers all its items across years and leaves amounts alone', async () => {
		const { propertyId, unitId } = await seedUnit(db, 'a');
		await seedLease(db, 'a', unitId, { startDate: '2025-01-01' });
		const storage = memoryStorage();
		const first = await seedCostItem(db, 'a', propertyId, {
			description: 'Raumheizung',
			amount: 104765
		});
		const second = await seedCostItem(db, 'a', propertyId, {
			description: 'Warmwasser',
			amount: 23561
		});
		const dates = { periodStart: '2026-01-01', periodEnd: '2026-12-31' };
		const later = await seedCostItem(db, 'a', propertyId, {
			...dates,
			description: 'Warmwasser 2026'
		});
		const id = await draft(propertyId);
		const next = await draft(propertyId, contextA, dates);
		const before = (await statements.getStatement(db, 'a', id))!.result;
		expect((await reviewStatement(db, ownerA, id))!.checks!.missing.sort()).toEqual(
			[first, second].sort()
		);
		const saved = await storeDocument(
			db,
			contextA,
			{
				name: 'Gas.pdf',
				mimeType: 'application/pdf',
				bytes: new TextEncoder().encode('%PDF-1.7'),
				links: { costItemIds: [first, second, later] }
			},
			{ storage }
		);
		if (!saved.ok) throw new Error(saved.reason);
		for (const statement of [id, next]) {
			expect(await reviewStatement(db, ownerA, statement)).toMatchObject({
				receipts: 1,
				checks: { missing: [] }
			});
			const archive = (await receiptPackage(db, 'a', statement, { storage }))!;
			expect(archive).toMatchObject({ files: 1, missing: 0 });
			const files = unzipSync(new Uint8Array(await new Response(archive.body).arrayBuffer()));
			expect(Object.keys(files).filter((name) => name.endsWith('Gas.pdf'))).toHaveLength(1);
		}
		expect((await statements.getStatement(db, 'a', id))!.result).toEqual(before);
		await updateDocumentLinks(db, contextA, saved.id, { costItemIds: [first, later] });
		expect((await reviewStatement(db, ownerA, id))!.checks!.missing).toEqual([second]);
	});

	it('calculates only the selected draft in the signed-in account and does not offer actions to viewers', async () => {
		const { propertyId } = await seedUnit(db, 'a');
		const foreign = await draft((await seedUnit(db, 'b')).propertyId, contextB);
		const older = await draft(propertyId);
		const id = await draft(propertyId, contextA, {
			periodStart: '2026-03-01',
			periodEnd: '2027-02-28'
		});
		const read = vi.spyOn(statements, 'getStatement');
		const tasks = await statementTasks(db, ownerA, null);
		expect(tasks).toMatchObject({
			drafts: [
				{ id, period: '01.03.2026 – 28.02.2027' },
				{ id: older, period: '2025' }
			],
			selected: null,
			deliveries: []
		});
		expect(await statementTasks(db, ownerA, foreign)).toEqual(tasks);
		expect(await statementTasks(db, { ...ownerA, role: 'viewer' }, id)).toBeNull();
		expect(read).not.toHaveBeenCalled();
		const result = await statementTasks(db, managerA, id);
		expect(read).toHaveBeenCalledExactlyOnceWith(db, 'a', id, { bankLinks: false });
		expect(statementChecklist(result!.selected!.checks)).toMatchObject({
			blocked: 1,
			steps: [expect.objectContaining({ href: '#freigabe' }), expect.anything()]
		});
		expect(await reviewStatement(db, ownerA, foreign)).toBeUndefined();
	});

	it('counts address reviews per letter, shared payment issues once, and only eligible bills without attachments', async () => {
		const { propertyId, unitId } = await seedUnit(db, 'a');
		const tenant = await seedTenant(db, 'a', { city: 'Geheimstadt' });
		const old = await seedLease(db, 'a', unitId, { tenantIds: [tenant], endDate: '2025-06-30' });
		await seedLease(db, 'a', unitId, { startDate: '2025-07-01' });
		const item = await seedCostItem(db, 'a', propertyId, { amount: 600000 });
		await seedCostItem(db, 'a', propertyId, { allocable: false });
		const attached = await seedCostItem(db, 'a', propertyId);
		await db.insert(documents).values(
			['a', 'b'].map((name) => ({
				accountId: 'a',
				name,
				mimeType: 'application/pdf',
				size: 1,
				storageKey: name,
				costItemId: attached
			}))
		);
		await db.insert(expenses).values(
			['2025-04-01', '2025-05-01'].map((date) => ({
				accountId: 'a',
				propertyId,
				date,
				amount: 30000,
				category: 'operating_costs' as const,
				description: 'Abschlag Gas'
			}))
		);
		const bank = {
			id: 'rent-bank',
			accountId: 'a',
			name: 'Mietkonto',
			holder: '',
			iban: 'DE89370400440532013000'
		};
		await db.insert(bankAccounts).values(bank);
		const id = await draft(propertyId);
		const review = await reviewStatement(db, ownerA, id);
		expect(review!.checks).toMatchObject({
			addresses: [{ leaseId: old }],
			payments: 1,
			unbilled: 1,
			missing: [item]
		});
		expect(review!.receipts).toBe(2);
		for (const user of [ownerA, managerA]) {
			const tasks = await statementTasks(db, user, id);
			const checks = tasks!.selected!.checks;
			expect(checks).toEqual(review!.checks);
			const list = statementChecklist(checks);
			expect(list).toMatchObject({ count: 4, blocked: 0, required: 1, notes: 3 });
			expect(list.steps.map((step) => step.href)).toEqual([
				'#vertrag-' + old,
				'#zahlungen',
				'#zahlungswege',
				'/betriebskosten/belege/' + item + '#belegdatei'
			]);
			const serialized = JSON.stringify(tasks);
			for (const secret of [
				'Geheimstadt',
				bank.id,
				bank.iban,
				'paymentPreviews',
				'Abschlag Gas',
				'recipientVersion'
			])
				expect(serialized).not.toContain(secret);
		}
		await db
			.update(tenants)
			.set({ street: 'Dorfplatz 2', postalCode: '10115' })
			.where(eq(tenants.id, tenant));
		await db.update(bankAccounts).set({ holder: 'Erika Muster' });
		const changed = (await statementTasks(db, ownerA, id))!.selected!.checks;
		expect(changed).toMatchObject({ addresses: [], payments: 0 });
		expect(statementChecklist(changed)).toMatchObject({
			count: 2,
			blocked: 0,
			required: 0,
			notes: 2
		});
	});

	it('honours personal dismissals and keeps blockers ahead of confirmations and advice', async () => {
		const { propertyId, unitId } = await seedUnit(db, 'a', { floorArea: null });
		await seedLease(db, 'a', unitId);
		await seedCostItem(db, 'a', propertyId);
		const id = await draft(propertyId);
		vi.setSystemTime(new Date('2027-01-31T12:00:00Z'));
		const review = (await reviewStatement(db, ownerA, id))!;
		const blocker = review.hints.find((hint) => hint.blocking)!;
		const late = review.hints.find((hint) => hint.code === 'deadline_passed')!;
		await dismissHints(db, ownerA, [blocker.key, late.key]);
		const mine = (await statementTasks(db, ownerA, id))!.selected!.checks;
		const theirs = (await statementTasks(db, managerA, id))!.selected!.checks;
		const list = statementChecklist(mine);
		expect(list.steps[0]).toMatchObject({
			href: '#hinweis-' + blocker.key,
			help: expect.stringMatching(/#bevor-du-anfangst$/)
		});
		expect(list.blocked).toBeGreaterThan(0);
		expect(list.count).toBe(statementChecklist(theirs).count - 1);
		expect(statementChecklist(mine, { [late.key]: false })).toEqual(statementChecklist(theirs));
		const repeated = { ...mine, hints: [...mine.hints, { ...blocker, key: 'other' }] };
		expect(statementChecklist(repeated).steps[0].count).toBe(2);
	});

	it('links a missing room allocation to the same blocking hint and guide in both views', async () => {
		const { propertyId, unitId } = await seedUnit(db, 'a');
		const room = await saveRoom(db, contextA, unitId, {
			name: 'Nord',
			floorArea: 15,
			startDate: period.periodStart,
			endDate: null
		});
		if (!room.ok) throw new Error(room.message);
		await seedLease(db, 'a', unitId, { roomId: room.id });
		await seedCostItem(db, 'a', propertyId);
		const id = await draft(propertyId);
		const review = (await reviewStatement(db, ownerA, id))!;
		const hint = review.hints.find((hint) => hint.code === 'room_allocation')!;
		expect(hint).toMatchObject({
			blocking: true,
			href: '/objekte/' + propertyId + '/einheiten/' + unitId + '/umlage'
		});
		const checks = (await statementTasks(db, ownerA, id))!.selected!.checks;
		expect(checks).toEqual(review.checks);
		expect(statementChecklist(checks).steps[0]).toMatchObject({
			label: 'WG-Zimmer und Nachweise prüfen',
			href: '#hinweis-' + hint.key,
			help: 'https://docs.mietkartei.de/anleitungen/mietvertrag/#betriebskosten-auf-zimmer-verteilen',
			status: 'Blockiert die Freigabe'
		});
	});

	it('distinguishes a confirmation for an empty period from optional payment checks on a late claim', async () => {
		const { propertyId, unitId } = await seedUnit(db, 'a');
		// The previous year was paid in full from rent history. Unpaid advances would
		// still be owed even after the deadline.
		await seedLease(db, 'a', unitId, { ledgerStart: '2026-01-01' });
		const id = await draft(propertyId);
		const checks = (await reviewStatement(db, ownerA, id))!.checks!;
		expect(statementChecklist(checks)).toMatchObject({
			required: 1,
			steps: [{ href: '#freigabe' }]
		});
		// The unfinished period and the missing bills are separate checks even though
		// both point to the same approval section.
		const current = await draft(propertyId, contextA, {
			periodStart: '2026-01-01',
			periodEnd: '2026-12-31'
		});
		const pending = (await reviewStatement(db, ownerA, current))!.checks!;
		expect(statementChecklist(pending)).toMatchObject({
			blocked: 1,
			required: 1,
			steps: [{ href: '#freigabe' }, { href: '#freigabe' }]
		});
		await seedCostItem(db, 'a', propertyId, { amount: 600000 });
		vi.setSystemTime(new Date('2027-02-01T10:00:00Z'));
		const late = (await reviewStatement(db, ownerA, id))!.checks!;
		expect(late).toMatchObject({ payments: 0, justifiedPayments: 1, emptyCredit: false });
		expect(statementChecklist(late, {}, true).count).toBe(statementChecklist(late).count + 1);
	});

	it('tracks the active version through a late correction and removes delivered leases', async () => {
		const { propertyId, unitId } = await seedUnit(db, 'a');
		const first = await seedLease(db, 'a', unitId);
		const [extra] = await db
			.insert(units)
			.values({ accountId: 'a', propertyId, name: 'OG', kind: 'apartment', floorArea: 75 })
			.returning();
		const second = await seedLease(db, 'a', extra.id);
		await seedCostItem(db, 'a', propertyId);
		const id = await draft(propertyId);
		expect(await statements.approveStatement(db, contextA, id, approval)).toMatchObject({
			ok: true
		});
		expect((await reviewStatement(db, ownerA, id))!.checks).toBeNull();
		expect(await statementTasks(db, ownerA, id)).toMatchObject({
			selected: null,
			deliveries: [{ id, pending: 2 }]
		});
		expect(await statements.setDelivered(db, contextA, id, first, '2026-03-02')).toMatchObject({
			ok: true
		});
		vi.setSystemTime(new Date('2027-01-31T12:00:00Z'));
		const correction = await statements.createCorrection(db, contextA, id);
		if (!correction.ok) throw new Error(correction.message);
		const during = await statementTasks(db, ownerA, correction.id);
		expect(during).toMatchObject({
			drafts: [{ id: correction.id, version: 2 }],
			deliveries: [{ id, pending: 1 }]
		});
		expect(statementChecklist(during!.selected!.checks).steps[0].href).toBe(
			'/betriebskosten/abrechnungen/' + id + '?zustellung=offen#mietvertraege'
		);
		expect(
			await statements.approveStatement(db, contextA, correction.id, {
				...approval,
				previousDeliveriesConfirmed: true
			})
		).toMatchObject({ ok: true });
		expect(await statementTasks(db, ownerA, id)).toMatchObject({
			drafts: [],
			selected: null,
			deliveries: [{ id: correction.id, version: 2, pending: 2 }]
		});
		for (const lease of [first, second]) {
			expect(
				await statements.setDelivered(db, contextA, correction.id, lease, '2027-01-31', true)
			).toMatchObject({ ok: true });
		}
		expect(await statementTasks(db, ownerA, null)).toBeNull();
	});
});
