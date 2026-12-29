import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { printedRecipient } from '#lib/domain/statement-recipient.ts';
import type { LeaseStatement } from '#lib/domain/statement.ts';
import type { Database } from '#lib/server/db/index.ts';
import { bankAccounts, costItems, rentCharges, statementResults } from '#lib/server/db/schema.ts';
import { dismissHints } from '#lib/server/hints.ts';
import { createStatement, type StatementView } from '#lib/server/statements.ts';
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
		for (const action of ['approve', 'delete', 'correct', 'deliver'] as const) {
			expect(await act(action, {}, other.id), action).toMatchObject({ error: 404 });
		}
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
		const hints = async () => {
			const loaded = await outcome(() => load(routeEvent(db, { params: { id: statementId } })));
			return (loaded as { data: { hints: Hint[] } }).data.hints;
		};
		const [late] = await hints();
		expect(late).toMatchObject({ code: 'deadline_passed', blocking: false, dismissed: false });
		await dismissHints(db, ownerA, [late.key]);
		expect(await hints()).toMatchObject([{ code: 'deadline_passed', dismissed: true }]);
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
});
