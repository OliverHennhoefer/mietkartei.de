import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { printedRecipient } from '#lib/domain/statement-recipient.ts';
import type { LeaseStatement } from '#lib/domain/statement.ts';
import type { Database } from '#lib/server/db/index.ts';
import {
	bankAccounts,
	costItems,
	leases,
	rentCharges,
	statementInquiries,
	statementResults,
	tenantPortals,
	units
} from '#lib/server/db/schema.ts';
import { dismissHints } from '#lib/server/hints.ts';
import { statementPortals } from '#lib/server/portal-statements.ts';
import { createCorrection, createStatement, type StatementView } from '#lib/server/statements.ts';
import {
	contextA,
	contextB,
	managerA,
	outcome,
	ownerA,
	routeEvent,
	seedCostItem,
	seedLease,
	seedUnit,
	testDatabase
} from '#lib/server/testing.ts';
import { unzipSync } from 'fflate';
import { pdfText } from '../../../../../e2e/pdf-text';
import { GET as receiptsGET } from './belege/+server';
import { GET } from './pdf/[leaseId]/+server';
import { actions, load } from './+page.server';

type Hint = { key: string; code: string; blocking: boolean; dismissed: boolean };

let db: Database;
let statementId: string;
let leaseId: string;

/** A draft for 2025 of a property with one lease and one cost item, of the given account. */
async function seedStatement(context: typeof contextA) {
	const { propertyId, unitId } = await seedUnit(db, context.accountId);
	const lease = await seedLease(db, context.accountId, unitId);
	await seedCostItem(db, context.accountId, propertyId);
	const created = await createStatement(db, context, {
		propertyId,
		periodStart: '2025-01-01',
		periodEnd: '2025-12-31'
	});
	if (!created.ok) throw new Error(created.message);
	return { id: created.id, leaseId: lease };
}

beforeEach(async () => {
	// Within the deadline of § 556 Abs. 3 BGB for 2025, so approving needs no justification.
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date('2026-03-02T10:00:00Z'));
	db = await testDatabase();
	({ id: statementId, leaseId } = await seedStatement(contextA));
});

afterEach(() => {
	vi.useRealTimers();
});

function act(action: keyof typeof actions, form: Record<string, string> = {}, id = statementId) {
	return outcome(() => actions[action](routeEvent(db, { params: { id }, form })));
}

function pdf(id = statementId, lease = leaseId) {
	return outcome(() => GET(routeEvent(db, { params: { id, leaseId: lease } })));
}

describe('abrechnungen/[id]', () => {
	it('shows the statement and answers 404 for one of another account', async () => {
		expect(
			await outcome(() => load(routeEvent(db, { params: { id: statementId } })))
		).toMatchObject({ data: { view: expect.anything(), receipts: 0, today: '2026-03-02' } });
		const other = await seedStatement(contextB);
		expect(await outcome(() => load(routeEvent(db, { params: { id: other.id } })))).toMatchObject({
			error: 404
		});
		for (const action of ['approve', 'delete', 'correct', 'deliver', 'roomEvidence'] as const) {
			expect(await act(action, {}, other.id), action).toMatchObject({ error: 404 });
		}
	});

	it('shows only portal status and open counts per delivered lease, using the live access window', async () => {
		const [unit] = await db.select().from(units);
		const [second] = await db
			.insert(units)
			.values({
				accountId: 'a',
				propertyId: unit.propertyId,
				name: 'OG',
				kind: 'apartment',
				floorArea: 54
			})
			.returning();
		const other = await seedLease(db, 'a', second.id);
		const read = async (user = ownerA) => {
			const result = await outcome(() =>
				load(routeEvent(db, { params: { id: statementId }, user }))
			);
			return (result as { data: { portals: unknown } }).data.portals;
		};
		expect(await read()).toBeNull();
		expect(await act('approve')).toMatchObject({ data: { approved: true } });
		expect(await read()).toBeNull();
		await act('deliver', { leaseId, deliveredOn: '2026-03-02' });
		const missing = { status: 'missing', pending: 0, superseded: false };
		expect(await read()).toEqual({ [leaseId]: missing });
		expect(await db.select().from(tenantPortals)).toEqual([]);

		const [result] = await db
			.select()
			.from(statementResults)
			.where(eq(statementResults.leaseId, leaseId));
		const message = {
			accountId: 'a',
			resultId: result.id,
			reporter: 'M. Beispiel',
			message: 'Frage zur Position',
			kind: 'question' as const
		};
		await db
			.insert(statementInquiries)
			.values([
				message,
				{ ...message, reply: 'Erledigt', repliedAt: new Date() },
				{ ...message, accountId: 'b' }
			]);
		await db.insert(tenantPortals).values([
			{ accountId: 'a', leaseId, tokenHash: 'secret' },
			{ accountId: 'b', leaseId: other, tokenHash: 'foreign' }
		]);
		await act('deliver', { leaseId: other, deliveredOn: '2026-03-02' });
		// Editing the lease after approval changes access, never the printed result.
		await db.update(leases).set({ endDate: '2025-03-02' }).where(eq(leases.id, leaseId));
		for (const user of [ownerA, managerA, { ...ownerA, role: 'viewer' as const }]) {
			expect(await read(user)).toEqual({
				[leaseId]: { status: 'created', pending: 1, superseded: false },
				[other]: missing
			});
		}
		expect(await statementPortals(db, 'b', statementId, '2026-03-02')).toEqual({});
		vi.setSystemTime(new Date('2026-03-02T23:00:00Z'));
		expect(await read()).toEqual({
			[leaseId]: { status: 'expired', pending: 1, superseded: false },
			[other]: missing
		});
		expect(
			(await db.select().from(statementResults).where(eq(statementResults.id, result.id)))[0]
		).toEqual(result);
	});

	it('keeps inquiries with the original version and marks it replaced only after delivery of the correction', async () => {
		await act('approve');
		await act('deliver', { leaseId, deliveredOn: '2026-03-02' });
		const [result] = await db.select().from(statementResults);
		await db.insert(statementInquiries).values({
			accountId: 'a',
			resultId: result.id,
			reporter: 'F. Beispiel',
			message: 'Bitte um Einsicht',
			kind: 'inspection'
		});
		const correction = await createCorrection(db, contextA, statementId);
		if (!correction.ok) throw new Error(correction.message);
		expect(await act('approve', {}, correction.id)).toMatchObject({ data: { approved: true } });
		const read = (id: string) => statementPortals(db, 'a', id, '2026-03-02');
		expect(await read(correction.id)).toEqual({});
		expect(await read(statementId)).toMatchObject({ [leaseId]: { pending: 1, superseded: false } });
		await act('deliver', { leaseId, deliveredOn: '2026-03-02' }, correction.id);
		expect(await read(correction.id)).toMatchObject({
			[leaseId]: { pending: 0, superseded: false }
		});
		expect(await read(statementId)).toMatchObject({ [leaseId]: { pending: 1, superseded: true } });
	});

	it('protects the owner’s repair link and rejects stale payment instructions before booking', async () => {
		const read = async (user = ownerA) => {
			const loaded = await outcome(() =>
				load(routeEvent(db, { params: { id: statementId }, user }))
			);
			return (loaded as { data: { view: StatementView } }).data.view;
		};
		await db.update(costItems).set({ amount: 300000 });
		const noBank = await read();
		const bank = {
			id: 'migrated-bank',
			accountId: 'a',
			name: 'Mieten',
			iban: 'DE89370400440532013000',
			holder: ''
		};
		await db.insert(bankAccounts).values(bank);
		const manual = await read();
		expect(manual.paymentPreviews[leaseId].destination).toEqual({
			kind: 'manual',
			issue: 'holder'
		});
		expect(manual.result.leases[0].paymentSource).toMatchObject({
			kind: 'single',
			bankId: bank.id
		});
		for (const user of [managerA, { ...managerA, role: 'viewer' as const }]) {
			expect(JSON.stringify(await read(user))).not.toContain(bank.id);
		}
		await db.update(bankAccounts).set({ holder: 'Klara Beispiel' });
		const first = await read();
		expect(first.paymentPreviews[leaseId].destination).toEqual({
			kind: 'transfer',
			holder: 'Klara Beispiel',
			iban: bank.iban
		});
		await db.update(bankAccounts).set({ holder: 'Erika Muster' });
		const renamed = await read();
		await db.update(bankAccounts).set({ iban: 'DE02120300000000202051' });
		for (const old of [noBank, manual, first, renamed]) {
			expect(await act('approve', { recipientVersion: old.recipientVersion! })).toMatchObject({
				fail: 400,
				data: { message: expect.stringContaining('Zahlungsangaben') }
			});
		}
		expect(await db.select().from(statementResults)).toEqual([]);
		expect(
			await db.select().from(rentCharges).where(eq(rentCharges.kind, 'statement_balance'))
		).toEqual([]);
		const current = await read();
		expect(await act('approve', { recipientVersion: current.recipientVersion! })).toEqual({
			data: { approved: true }
		});
		const [frozen] = await db.select().from(statementResults);
		expect(frozen.result).not.toContain(bank.id);
		expect(JSON.parse(frozen.result)).toMatchObject({
			paymentRoute: 'transfer',
			landlord: { paymentHolder: 'Erika Muster', iban: 'DE02120300000000202051' }
		});
	});

	it('marks the Hinweise the user closed', async () => {
		// Past the deadline of § 556 Abs. 3 BGB, which the draft names as a Hinweis.
		vi.setSystemTime(new Date('2027-02-01T10:00:00Z'));
		const hints = async (id = statementId) => {
			const loaded = await outcome(() => load(routeEvent(db, { params: { id } })));
			return (loaded as { data: { hints: Hint[] } }).data.hints;
		};
		const [late] = await hints();
		expect(late).toMatchObject({ code: 'deadline_passed', blocking: false, dismissed: false });
		await dismissHints(db, ownerA, [late.key]);
		expect(await hints()).toMatchObject([{ code: 'deadline_passed', dismissed: true }]);
		expect(await act('approve')).toEqual({ data: { approved: true } });
		expect(await hints()).toMatchObject([{ key: late.key, dismissed: true }]);
		const { redirect } = (await act('correct')) as { redirect: string };
		const corrected = redirect.split('/').at(-1)!;
		expect(corrected).not.toBe(statementId);
		expect(await hints(corrected)).toMatchObject([{ key: late.key, dismissed: true }]);
	});

	it('approves, prints, delivers and corrects a statement', async () => {
		expect(await pdf()).toMatchObject({ error: 404 });
		expect(await act('approve')).toEqual({ data: { approved: true } });
		expect(await act('approve')).toMatchObject({
			fail: 400,
			data: { message: expect.any(String) }
		});

		const printed = (await pdf()) as { data: Response };
		expect(printed.data.headers.get('Content-Type')).toBe('application/pdf');
		expect(new TextDecoder().decode((await printed.data.arrayBuffer()).slice(0, 5))).toBe('%PDF-');

		expect(await act('deliver', { leaseId, deliveredOn: '2026-03-02' })).toEqual({
			data: { delivered: leaseId, reversed: 0 }
		});
		expect(await act('deliver', { leaseId, deliveredOn: 'gestern' })).toMatchObject({ fail: 400 });
		// An approved statement is not a draft.
		expect(await act('delete')).toMatchObject({ fail: 400 });

		const corrected = await act('correct');
		expect(corrected).toEqual({
			redirect: expect.stringMatching(/^\/betriebskosten\/abrechnungen\//)
		});
		expect(corrected).not.toEqual({ redirect: `/betriebskosten/abrechnungen/${statementId}` });
	});

	it('shows and downloads a frozen PDF from before the address check and tenant roles', async () => {
		expect(await act('approve')).toEqual({ data: { approved: true } });
		const [row] = await db.select().from(statementResults);
		const legacy = JSON.parse(row.result) as LeaseStatement;
		delete legacy.namesOneTenant;
		delete legacy.endedOn;
		delete legacy.recipientConfirmed;
		legacy.tenants = ['Doğa', '李'].map((firstName) => ({
			firstName,
			lastName: 'Alt',
			salutation: null,
			street: null,
			postalCode: null,
			city: null
		}));
		await db
			.update(statementResults)
			.set({ result: JSON.stringify(legacy) })
			.where(eq(statementResults.id, row.id));
		const lines = ['Doğa Alt', '李 Alt', 'Lindenstraße 4', '10115 Berlin'];
		expect(
			await outcome(() => load(routeEvent(db, { params: { id: statementId } })))
		).toMatchObject({
			data: {
				view: {
					recipientVersion: null,
					recipients: {
						[leaseId]: {
							lines,
							reviewReason: null
						}
					}
				}
			}
		});
		const printed = (await pdf()) as { data: Response };
		expect(printed.data.headers.get('Content-Type')).toBe('application/pdf');
		const text = await pdfText(await printed.data.arrayBuffer());
		expect(text).toContain('Doga Alt\n? Alt\nLindenstraße 4\n10115 Berlin');
		expect(text).toContain(printedRecipient(lines).lines.join('\n'));
	});

	it('downloads the Belegpaket of a draft, 404 for another account', async () => {
		const receipts = (await outcome(() =>
			receiptsGET(routeEvent(db, { params: { id: statementId } }))
		)) as { data: Response };
		expect(receipts.data.headers.get('content-type')).toBe('application/zip');
		expect(receipts.data.headers.get('content-disposition')).toContain(
			'attachment; filename="Belege Betriebskostenabrechnung 2025 Haus.zip"'
		);
		const files = unzipSync(new Uint8Array(await receipts.data.arrayBuffer()));
		expect(Object.keys(files)).toEqual(['00 Belegübersicht.pdf']);
		const other = await seedStatement(contextB);
		expect(
			await outcome(() => receiptsGET(routeEvent(db, { params: { id: other.id } })))
		).toMatchObject({ error: 404 });
	});

	it('deletes a draft', async () => {
		expect(await act('delete')).toEqual({ redirect: '/betriebskosten' });
		expect(
			await outcome(() => load(routeEvent(db, { params: { id: statementId } })))
		).toMatchObject({ error: 404 });
	});

	it('asks for the reason when a late statement is declared not the landlord’s fault', async () => {
		vi.setSystemTime(new Date('2027-02-01T10:00:00Z'));
		expect(await act('approve', { lateApprovalJustified: 'on' })).toMatchObject({ fail: 400 });
		expect(
			await act('approve', { lateApprovalJustified: 'on', note: 'Belege kamen spät' })
		).toEqual({
			data: { approved: true }
		});
	});

	it('saves room evidence through the action and preserves typed inputs on error', async () => {
		const { allocationKeys, costCategories, costItems, costItemUnitAmounts } =
			await import('#lib/server/db/schema.ts');
		const { createLease } = await import('#lib/server/leases.ts');
		const { saveRoom } = await import('#lib/server/rooms.ts');
		const { saveRoomRule } = await import('#lib/server/room-plans.ts');
		const { getStatement } = await import('#lib/server/statements.ts');
		const { leaseInput } = await import('#lib/server/testing.ts');

		const { propertyId, unitId } = await seedUnit(db, 'a', { floorArea: 60 });
		const north = await saveRoom(db, contextA, unitId, {
			name: 'Nord',
			floorArea: 20,
			startDate: '2025-01-01',
			endDate: null
		});
		const south = await saveRoom(db, contextA, unitId, {
			name: 'Süd',
			floorArea: 20,
			startDate: '2025-01-01',
			endDate: null
		});
		if (!north.ok || !south.ok) throw new Error('setup');
		await createLease(db, contextA, leaseInput(unitId, { roomId: north.id }));
		const plan = new FormData();
		for (const [k, v] of Object.entries({
			rule: 'plan',
			validFrom: '2025-01-01',
			sharedKey: 'equal',
			costKey: 'area',
			vacancyPersons: '1'
		}))
			plan.set(k, v);
		await saveRoomRule(db, contextA, unitId, plan);
		await db
			.insert(allocationKeys)
			.values({ id: 'mess-act', accountId: 'a', name: 'Messdienst', kind: 'direct' });
		await db.insert(costCategories).values({
			id: 'heat-act',
			accountId: 'a',
			name: 'Heizung WG',
			betrkvItem: 4,
			consumptionBased: true
		});
		await db.insert(costItems).values({
			id: 'bill-act',
			accountId: 'a',
			propertyId,
			categoryId: 'heat-act',
			allocationKeyId: 'mess-act',
			amount: 15000,
			periodStart: '2025-01-01',
			periodEnd: '2025-12-31',
			description: 'Wärme'
		});
		await db
			.insert(costItemUnitAmounts)
			.values({ costItemId: 'bill-act', accountId: 'a', unitId, amount: 15000, leaseId: null });
		const wgDraft = await createStatement(db, contextA, {
			propertyId,
			periodStart: '2025-01-01',
			periodEnd: '2025-12-31'
		});
		if (!wgDraft.ok) throw new Error(wgDraft.message);
		const view = (await getStatement(db, 'a', wgDraft.id))!;
		const review = view.result.property.roomReviews![0];

		const badForm: Record<string, string> = {
			previous: '',
			key: review.key,
			basis: review.basis,
			method: 'external',
			note: 'Begründung bleibt erhalten'
		};
		review.rows.forEach((r, i) => (badForm['value-' + i] = r.leaseId ? '99,00' : '50,00'));
		expect(await act('roomEvidence', badForm, wgDraft.id)).toMatchObject({
			fail: 400,
			data: {
				message: expect.stringContaining('150,00'),
				evidence: { key: review.key, note: 'Begründung bleibt erhalten' }
			}
		});

		const okForm = { ...badForm };
		review.rows.forEach((r, i) => (okForm['value-' + i] = r.leaseId ? '100,00' : '50,00'));
		expect(await act('roomEvidence', okForm, wgDraft.id)).toEqual({
			redirect: `/betriebskosten/abrechnungen/${wgDraft.id}#zimmernachweise`
		});
		const updated = (await getStatement(db, 'a', wgDraft.id))!;
		expect(
			await act('approve', { roomEvidence: updated.statement.roomEvidence ?? '' }, wgDraft.id)
		).toEqual({ data: { approved: true } });
	});
});
