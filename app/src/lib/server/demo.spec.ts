import { isHttpError } from '@sveltejs/kit';
import { eq, isNull, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { listBankAccounts } from './bank/accounts';
import { openGuthaben } from './bank/contra-accounts';
import { handEntriesFor } from './bank/hand-entries';
import { assignTransaction, countUnmatched, listTransactions } from './bank/transactions';
import { costItemPayments, unbilledPayments } from './operating-costs/cost-item-payments';
import type { Database } from './db';
import { countUnassignedDocuments } from './documents';
import {
	associationStatements,
	auditLog,
	bankTransactions,
	co2CostSplits,
	serviceProviders,
	statementResults,
	costItems,
	depositSettlements,
	depositTransactions,
	documents,
	expenses,
	handoverProtocols,
	leaseUnits,
	leases,
	operatingCostStatements,
	paymentReminders,
	payments,
	properties,
	rentChanges,
	tasks,
	taxYears,
	tenantMeterReports,
	tenantPortals,
	tenants,
	units
} from './db/schema';
import { leaseTenantName } from '../domain/addressee';
import { deletionDate } from '../domain/applicants';
import { deleteExpired, listApplicants, listLettings } from './lettings';
import type { LeaseStatement } from '../domain/statement';
import { createDemoData, DEMO_DESCRIPTION, isEmptyAccount } from './demo';
import { statementHintScope, withDismissals } from './hints';
import { getStatement } from './statements';
import { addDays, today } from '../dates';
import { listDeadlines } from './deadlines';
import { addressKey } from './geocoding';
import { listLeases, termsOverlap } from './leases';
import { listBalances } from './ledger';
import { QUOTAS } from './quotas';
import { createReminder, reminderState } from './reminders';
import {
	contextA,
	contextB,
	integrityProblems,
	memoryStorage,
	seedUnit,
	testDatabase
} from './testing';

let db: Database;
let storage: ReturnType<typeof memoryStorage>;

beforeEach(async () => {
	db = await testDatabase();
	storage = memoryStorage();
});

describe('createDemoData', () => {
	it('keeps the first advance of January out of the previous gas bill', async () => {
		vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-31T23:00:00Z') });
		try {
			await createDemoData(db, contextA);
			const advances = await db
				.select()
				.from(expenses)
				.where(eq(expenses.description, 'Abschlag Erdgas'));
			expect(advances.filter((row) => row.date.startsWith('2026-'))).toHaveLength(12);
			expect(advances.filter((row) => row.date >= '2027-01-01')).toMatchObject([
				{ date: '2027-01-01', costItemId: null }
			]);
		} finally {
			vi.useRealTimers();
		}
	});

	it('checks both unassigned rents and the early payout before writing a reminder', async ({
		onTestFinished
	}) => {
		vi.useFakeTimers({ toFake: ['Date'] });
		onTestFinished(() => {
			vi.useRealTimers();
		});
		vi.setSystemTime(new Date('2026-12-24T12:00:00Z'));
		await createDemoData(db, contextA);
		const arrears = async () => (await listBalances(db, 'a')).filter((row) => row.overdue > 0);
		const before = await arrears();
		expect(before).toHaveLength(4);
		expect(before.reduce((sum, row) => sum + row.overdue, 0)).toBe(463555);

		const letter = { level: 1 as const, date: today(), paymentDeadline: addDays(today(), 14) };
		const open = (await listTransactions(db, 'a', { status: 'unmatched' })).rows;
		const [[leaseId, [credit]]] = await openGuthaben(db, 'a', today());
		expect(credit).toBe(-654);
		const payout = open.find((row) => row.amount === credit)!;
		let checked = 0;
		for (const balance of before) {
			const state = await reminderState(db, 'a', balance.leaseId);
			if (!state.pendingPayments.length) continue;
			expect(state.pendingPayments).toHaveLength(1);
			const [payment] = state.pendingPayments;
			expect(payment.source).toBe('iban');
			expect(state.overdue).toBe(balance.overdue);
			expect(await createReminder(db, contextA, balance.leaseId, letter)).toMatchObject({
				ok: false
			});
			expect(
				await assignTransaction(db, contextA, payment.transactionId, {
					target: 'rent',
					parts: [{ leaseId: balance.leaseId, amount: payment.amount }]
				})
			).toBe('assigned');
			checked++;
		}
		expect(checked).toBe(2);
		expect(await arrears()).toHaveLength(2);
		expect(
			await assignTransaction(db, contextA, payout.id, {
				target: 'rent',
				parts: [{ leaseId, amount: credit }]
			})
		).toBe('assigned');
		expect((await listBalances(db, 'a', { leaseIds: [leaseId] }))[0]).toMatchObject({
			balance: 0,
			overdue: 0,
			openSinceDate: null
		});
		expect(await reminderState(db, 'a', leaseId)).toMatchObject({
			items: [],
			overdue: 0
		});
	});

	it('fills an empty account with properties, leases, history, letters and tasks', async () => {
		expect(await isEmptyAccount(db, 'a')).toBe(true);
		const result = await createDemoData(db, contextA, { storage });
		expect(result).toEqual({ ok: true, leases: 12, statementId: expect.any(String) });
		// The demo is the canary of every migration (it is migrated before production), so its
		// data must pass the checker the hosted databases are checked with every night.
		expect(await integrityProblems(db)).toEqual([]);
		// Every line the owner wrote names them, and a removed Mitverwalterin is still named.
		const log = await db.select().from(auditLog).where(eq(auditLog.accountId, 'a'));
		expect(
			log.filter((row) => row.userId === 'user-a' && row.actorName !== 'a@example.org')
		).toEqual([]);
		expect(log.filter((row) => row.actorName === 'Petra Lindner')).toHaveLength(3);

		const rows = async (table: typeof properties | typeof units | typeof tenants | typeof tasks) =>
			db.select().from(table).where(eq(table.accountId, 'a'));
		const propertyRows = await db.select().from(properties).where(eq(properties.accountId, 'a'));
		expect(propertyRows.map((row) => [row.kind, row.state])).toEqual([
			['building', 'BE'],
			['condominium', 'BB'],
			['condominium', 'BY']
		]);
		// Placed on the map without asking the geocoder.
		for (const row of propertyRows) {
			expect(row.latitude).toBeTypeOf('number');
			expect(row.geocodedAddress).toBe(addressKey(row));
		}
		expect(await rows(units)).toHaveLength(7);
		// Every flat changed tenants in the history; the former tenants are archived with the
		// address they moved to, their deposits paid back. Nowak has given notice, and Krüger's
		// lease for the same flat starts the day after his ends. Clara Brandt is new and still waits
		// for her lease, with letters to her current flat.
		const tenantRows = await db.select().from(tenants).where(eq(tenants.accountId, 'a'));
		expect(tenantRows).toHaveLength(16);
		// One tenant is a company: the Stellplatz of an electrician's shop, its owner the contact.
		expect(tenantRows.filter((row) => row.companyName)).toMatchObject([
			{ companyName: 'Elektro Hartwig GmbH', firstName: 'Uwe', lastName: 'Hartwig' }
		]);
		const former = tenantRows.filter((row) => row.archivedAt);
		expect(former).toHaveLength(7);
		const leaseTenantIds = new Set(
			(await listLeases(db, 'a')).flatMap((lease) => lease.parties.map((party) => party.tenant.id))
		);
		expect(
			tenantRows.filter((row) => !leaseTenantIds.has(row.id)).map((row) => row.lastName)
		).toEqual(['Brandt']);
		// On the Weber lease Jonas Albrecht took Sophie Weber's place by a Nachtrag.
		const weber = (await listLeases(db, 'a')).find((lease) => lease.unit.name === 'Wohnung 9')!;
		expect(
			weber.parties.map((party) => [party.tenant.firstName, !!party.joinedOn, !!party.leftOn])
		).toEqual([
			['Julia', false, false],
			['Jonas', true, false],
			['Sophie', false, true]
		]);
		// Julia Weber is the main tenant; the letters name only her, the last names differ now.
		expect(weber.tenants.map((tenant) => tenant.firstName)).toEqual(['Julia', 'Jonas']);
		expect(leaseTenantName(weber.tenants)).toBe('Julia Weber');
		const schulze = (await listLeases(db, 'a')).find((lease) =>
			lease.tenants.some((tenant) => tenant.lastName === 'Schulze')
		)!;
		expect(leaseTenantName(schulze.tenants)).toBe('Familie Schulze');
		expect(former.every((row) => row.city)).toBe(true);
		const deposits = await db
			.select()
			.from(depositTransactions)
			.where(eq(depositTransactions.accountId, 'a'));
		expect(deposits.filter((row) => row.kind === 'returned')).toHaveLength(5);
		// Each former tenant's deposit settled with a letter; its bookings bring the deposit to zero.
		const settlements = await db
			.select()
			.from(depositSettlements)
			.where(eq(depositSettlements.accountId, 'a'));
		expect(settlements).toHaveLength(5);
		// An Übergabeprotokoll for each move-out, the withheld damage marked in its room.
		const handovers = await db
			.select()
			.from(handoverProtocols)
			.where(eq(handoverProtocols.accountId, 'a'));
		const moveOuts = handovers.filter((row) => row.kind === 'move_out');
		expect(moveOuts).toHaveLength(5);
		expect(
			moveOuts.flatMap((row) => row.rooms).filter((room) => room.condition === 'damaged')
		).toHaveLength(3);
		expect(handovers.filter((row) => row.kind === 'move_in').length).toBeGreaterThan(3);
		expect(settlements.every((row) => row.letterText.includes('Mietsicherheit'))).toBe(true);
		for (const settlement of settlements) {
			const held = deposits
				.filter((row) => row.leaseId === settlement.leaseId)
				.reduce((sum, row) => sum + row.amount, 0);
			expect(held).toBe(0);
		}
		const leaseRows = await db.select().from(leases).where(eq(leases.accountId, 'a'));
		const terminated = leaseRows.filter((row) => row.endDate && row.endDate > today());
		expect(terminated).toHaveLength(1);
		const [nowak] = terminated;
		expect(nowak.terminatedBy).toBe('tenant');
		expect(leaseRows.filter((row) => row.startDate > today())).toEqual([
			expect.objectContaining({ unitId: nowak.unitId, startDate: addDays(nowak.endDate!, 1) })
		]);
		expect(leaseRows).toHaveLength(12);
		expect(DEMO_DESCRIPTION).toContain(`${leaseRows.length} Mietverträge`);
		const currentYear = today().slice(0, 4);
		const paymentYears = await db
			.selectDistinct({ year: sql<string>`substr(${payments.date}, 1, 4)` })
			.from(payments)
			.where(eq(payments.accountId, 'a'));
		const pastYears = paymentYears.filter(({ year }) => year < currentYear);
		expect(DEMO_DESCRIPTION).toContain(`aus den letzten ${pastYears.length} Jahren`);
		// One lease per unit at a time, extra units included, as createLease demands.
		const extra = await db.select().from(leaseUnits).where(eq(leaseUnits.accountId, 'a'));
		const holders = leaseRows.flatMap((lease) => [
			{ unitId: lease.unitId, lease },
			...extra
				.filter((row) => row.leaseId === lease.id)
				.map((row) => ({ unitId: row.unitId, lease }))
		]);
		const overlapping = holders.filter((a) =>
			holders.some(
				(b) => a.unitId === b.unitId && a.lease.id !== b.lease.id && termsOverlap(a.lease, b.lease)
			)
		);
		expect(overlapping).toEqual([]);
		expect(await rows(tasks)).toHaveLength(20);
		// The Mieterportal of the Lindenstraße: three links, the Schadensmeldungen of their tenants,
		// one still open, Schmidt's heat meter reading waiting, and Berger's shared documents.
		const ofA = <T extends typeof tenantPortals | typeof tenantMeterReports | typeof documents>(
			table: T
		) => db.select().from(table).where(eq(table.accountId, 'a'));
		expect(await ofA(tenantPortals)).toHaveLength(3);
		const reportedTasks = (await rows(tasks)).filter(
			(task) => 'reportedByTenant' in task && task.reportedByTenant
		);
		expect(reportedTasks).toHaveLength(3);
		expect(await ofA(tenantMeterReports)).toHaveLength(1);
		const shared = (await db.select().from(documents).where(eq(documents.sharedWithTenant, true)))
			.map((document) => document.name)
			.sort();
		expect(shared).toEqual([
			'Mietvertrag Berger (unterschrieben).pdf',
			'Übergabeprotokoll Einzug Berger.pdf'
		]);
		// The Neuvermietung of Wohnung 14 after Nowak's notice: Miriam Krüger got the Zusage and is
		// the tenant of the lease that follows; the others got the Absage, all of it deleted three
		// months on. Earlier lettings left only their lines in the Protokoll.
		const [letting] = await listLettings(db, 'a');
		expect(letting).toMatchObject({
			unit: { name: 'Wohnung 14' },
			closedAt: expect.any(String),
			total: 6,
			counts: { accepted: 1, rejected: 4, withdrawn: 1 }
		});
		const people = await listApplicants(db, 'a', letting.id);
		const krueger = people.find((row) => row.status === 'accepted')!;
		expect(krueger.lastName).toBe('Krüger');
		const kruegerTenant = (
			await db.select().from(tenants).where(eq(tenants.id, krueger.tenantId!))
		)[0];
		expect(kruegerTenant.lastName).toBe('Krüger');
		expect(people.every((row) => row.decidedOn && row.decidedOn <= today())).toBe(true);
		expect(await deleteExpired(db)).toBe(0);
		expect(await deleteExpired(db, deletionDate(letting.closedAt!))).toBe(6);
		const deletions = (await db.select().from(auditLog).where(eq(auditLog.accountId, 'a'))).filter(
			(row) => row.summary.includes('nach Ablauf der Frist gelöscht')
		);
		expect(deletions.length).toBeGreaterThanOrEqual(6);
		// Nine Dienstleister, among them the Hausmeisterdienst and the Schornsteinfeger; six
		// Reparaturen done and paid for, two still open.
		const providers = await db
			.select()
			.from(serviceProviders)
			.where(eq(serviceProviders.accountId, 'a'));
		expect(providers.map((row) => row.service)).toEqual(
			expect.arrayContaining(['Hausmeisterdienst', 'Schornsteinfeger'])
		);
		expect(providers).toHaveLength(9);
		const repairs = (await db.select().from(tasks).where(eq(tasks.accountId, 'a'))).filter(
			(row) => row.category === 'repair'
		);
		// With the three the tenants reported in the Mieterportal, two of them done.
		expect(repairs.filter((row) => row.done)).toHaveLength(9);
		expect(repairs.filter((row) => !row.done)).toHaveLength(3);
		const paid = (await db.select().from(expenses).where(eq(expenses.accountId, 'a'))).filter(
			(row) => row.taskId
		);
		expect(paid).toHaveLength(8);
		expect(paid.every((row) => repairs.some((task) => task.id === row.taskId))).toBe(true);
		expect(paid.every((row) => row.category === 'maintenance')).toBe(true);
		// A Reparatur's bills name its Dienstleister; the expenses of every history year name some,
		// and leave others unknown.
		expect(
			paid.every(
				(row) =>
					row.serviceProviderId ===
					repairs.find((task) => task.id === row.taskId)!.serviceProviderId
			)
		).toBe(true);
		const allExpenses = await db.select().from(expenses).where(eq(expenses.accountId, 'a'));
		const caretakerId = providers.find((row) => row.service === 'Hausmeisterdienst')!.id;
		expect(
			allExpenses.filter((row) => row.serviceProviderId === caretakerId).length
		).toBeGreaterThanOrEqual(7);
		expect(allExpenses.some((row) => row.serviceProviderId === null)).toBe(true);
		// Schmidt's and Yılmaz's rent, the GASAG Abschlag, the Hausordnung paid to Schmidt and the
		// Einkommensteuer, and the Guthaben of last year's Lindenstraße statement transferred back,
		// which the Umsätze offer to its lease.
		expect(await countUnmatched(db, 'a')).toBe(6);
		const guthaben = await openGuthaben(db, 'a', today());
		const payouts = (await db.select().from(bankTransactions)).filter((row) =>
			row.purpose.startsWith('Guthaben Betriebskostenabrechnung')
		);
		expect(payouts).toHaveLength(1);
		expect(payouts[0].status).toBe('unmatched');
		expect([...guthaben.values()].flat()).toEqual([payouts[0].amount]);

		// Every history year but the last is settled: three properties over seven years, each
		// statement approved, and last year's of the Lindenstraße; the WEG figures and the
		// Zinsbescheinigungen cover all eight years.
		const statements = await db
			.select()
			.from(operatingCostStatements)
			.where(eq(operatingCostStatements.accountId, 'a'));
		expect(statements).toHaveLength(22);
		expect(statements.every((row) => row.status === 'approved')).toBe(true);
		// The tenants of the Etagenheizung in Rosenheim buy their gas themselves: their statements
		// say so and pass on only the Wartung, as an operating cost.
		const ownHeating = (
			await db.select().from(statementResults).where(eq(statementResults.accountId, 'a'))
		)
			.map((row) => JSON.parse(row.result) as LeaseStatement)
			.filter((result) => result.ownHeatingContract);
		expect(ownHeating.length).toBeGreaterThanOrEqual(6);
		for (const result of ownHeating) {
			expect(result.excluded).toEqual([]);
			expect(result.lines.some((line) => line.heating)).toBe(false);
			expect(result.lines.map((line) => line.description)).toContainEqual(
				expect.stringMatching(/^Wartung Gastherme \d{4}$/)
			);
			expect(result.warnings.filter((warning) => warning.code === 'own_heating_share')).toEqual([]);
		}
		// One Hinweis of an early statement was closed back then; last year's still show theirs.
		const hintsOf = async (id: string) => {
			const view = (await getStatement(db, 'a', id))!;
			return withDismissals(
				db,
				contextA.userId,
				statementHintScope(view.property.id, view.statement.periodStart),
				view.result.property.warnings
			);
		};
		const byYear = [...statements].sort((a, b) => a.periodStart.localeCompare(b.periodStart));
		const closed = [];
		for (const statement of byYear) {
			for (const hint of await hintsOf(statement.id)) if (hint.dismissed) closed.push(statement);
		}
		expect(closed).toHaveLength(1);
		expect(closed[0].periodStart < byYear.at(-1)!.periodStart).toBe(true);
		expect(
			(await hintsOf(result.ok ? result.statementId : '')).some((hint) => !hint.dismissed)
		).toBe(true);
		expect(
			await db.select().from(associationStatements).where(eq(associationStatements.accountId, 'a'))
		).toHaveLength(16);
		expect(await db.select().from(taxYears).where(eq(taxYears.accountId, 'a'))).toHaveLength(24);
		expect(
			(await db.select().from(costItems).where(eq(costItems.accountId, 'a'))).length
		).toBeGreaterThan(100);
		const reminders = await db
			.select()
			.from(paymentReminders)
			.where(eq(paymentReminders.accountId, 'a'));
		expect(reminders.map((row) => row.level).sort()).toEqual([1, 2]);
		expect(reminders.every((row) => row.paymentIban === 'DE63100500006600099110')).toBe(true);
		// The Mahnung carries a line the landlord added on its sheet.
		expect(reminders.find((row) => row.level === 2)?.letterText).toContain('in zwei Raten');
		// Berlin, Potsdam and Munich apply the 15 % Kappungsgrenze.
		expect(
			(await db.select().from(properties).where(eq(properties.accountId, 'a'))).every(
				(row) => row.cappingPercent === 15
			)
		).toBe(true);
		// Eight § 558 increases with their letters and consent, and Schmidt's demand still open.
		const comparative = (
			await db.select().from(rentChanges).where(eq(rentChanges.accountId, 'a'))
		).filter((row) => row.reason === 'comparative');
		expect(comparative).toHaveLength(9);
		expect(comparative.every((row) => row.letterText?.includes('§ 558 BGB'))).toBe(true);
		const pending = comparative.filter((row) => row.status === 'proposed');
		expect(pending).toEqual([
			expect.objectContaining({ baseRent: 82500, consentedOn: null, cappingPercent: 15 })
		]);
		expect(comparative.filter((row) => row.consentedOn)).toHaveLength(8);
		const deadlines = await listDeadlines(db, 'a');
		expect(deadlines.map((deadline) => deadline.kind)).toContain('comparative_consent');
		// The leases from before the booked history keep their books from its first month; nothing
		// of theirs that fell due earlier shows up as a deadline.
		expect(leaseRows.filter((row) => row.ledgerStart !== null)).toHaveLength(5);
		for (const deadline of deadlines.filter((row) => row.leaseId)) {
			const lease = leaseRows.find((row) => row.id === deadline.leaseId)!;
			expect(deadline.date >= (lease.ledgerStart ?? lease.startDate)).toBe(true);
		}
		expect(
			await db.select().from(co2CostSplits).where(eq(co2CostSplits.accountId, 'a'))
		).toHaveLength(1);
		// Berger's Mietvertrag and Übergabeprotokoll, a Grundsteuerbescheid and a gas bill per past
		// year, the craftsmen's invoices of the Ausgaben and two letters in the inbox.
		const files = await db.select().from(documents).where(eq(documents.accountId, 'a'));
		const receipts = files.filter((row) => row.expenseId);
		expect(files.every((row) => row.mimeType === 'application/pdf')).toBe(true);
		expect(files.filter((row) => row.costItemId)).toHaveLength(16);
		expect(receipts.length).toBeGreaterThanOrEqual(5);
		// Dated over several years: the year closes the name, e.g. „… 14.07.2021.pdf“.
		expect(new Set(receipts.map((row) => row.name.slice(-8, -4))).size).toBeGreaterThan(3);
		expect(await countUnassignedDocuments(db, 'a')).toBe(2);
		expect(files).toHaveLength(2 + 16 + receipts.length + 2);
		expect(storage.files.size).toBe(files.length);

		// Each bank account shows its newest booking and when its statements were last imported:
		// the Mietkonto days ago, the Rücklagenkonto about two months ago, so the tasks ask for it.
		const [rentAccount, reserve] = await listBankAccounts(db, 'a');
		expect(rentAccount.lastImportAt).toBeInstanceOf(Date);
		expect(rentAccount.lastBookingDate! > addDays(today(), -40)).toBe(true);
		expect(reserve.name).toBe('Rücklagenkonto DKB');
		expect(reserve.lastImportAt!.getTime()).toBeLessThan(Date.now() - 25 * 86_400_000);
		// Its last statement is the one of the month before last, imported a day or two after its
		// last booking (the 5th or a quarter's end): 30 to about 85 days ago, by the day of the month.
		expect(reserve.lastImportAt!.getTime()).toBeGreaterThan(Date.now() - 90 * 86_400_000);
		const unimported = await db
			.select()
			.from(bankTransactions)
			.where(isNull(bankTransactions.importId));
		expect(unimported).toEqual([]);

		// Only Berger is in arrears, by the two unpaid months before the current one plus the
		// current month; Schmidt, Yılmaz and Elektro Hartwig owe this month (open on the bank account), the CO₂
		// share is a credit to Weber and Albrecht, everyone else is settled. (Yılmaz's Guthaben from
		// last year's statement, transferred but not assigned yet, lowers what he owes this month.)
		const balances = await listBalances(db, 'a');
		const berger = balances.reduce((max, balance) =>
			balance.balance > max.balance ? balance : max
		);
		// In January and February the demo's annual settlement already paid the
		// outstanding advances of the missed months in the preceding year.
		const missedLastYear = Math.max(0, 3 - Number(today().slice(5, 7)));
		expect(berger.balance).toBe(3 * 92000 + (3 - missedLastYear) * (16500 + 12500));
		expect(balances.filter((balance) => balance.balance > 0)).toHaveLength(4);
		expect(balances.filter((balance) => balance.balance < 0)).toHaveLength(1);

		// Last year's gas bill is paid by its twelve Abschläge and the Nachzahlung in February,
		// unless that February is still to come; the Grundsteuer of last year by its four
		// instalments. This month's Abschlag, entered by hand, waits under Bank to be matched.
		const lastYear = Number(today().slice(0, 4)) - 1;
		const items = await db.select().from(costItems).where(eq(costItems.accountId, 'a'));
		const gas = items.find((item) => item.description === `Erdgas ${lastYear}`)!;
		const gasPayments = await costItemPayments(db, 'a', gas);
		expect(gasPayments.payments.length).toBe(today().slice(5) < '02-20' ? 12 : 13);
		if (gasPayments.payments.length === 13) expect(gasPayments.open).toBe(0);
		const taxes = items.filter((item) => item.description === `Grundsteuer ${lastYear}`);
		for (const tax of taxes) {
			expect(await costItemPayments(db, 'a', tax)).toMatchObject({ open: 0 });
		}
		const open = (await listTransactions(db, 'a', { status: 'unmatched' })).rows;
		const entries = await handEntriesFor(db, 'a', open);
		expect([...entries.values()].flat().map((entry) => entry.description)).toContain(
			'Abschlag Erdgas'
		);

		// Schmidt's Hausordnung is paid every month but never billed: the Belege of last year say so.
		expect(
			(await unbilledPayments(db, 'a', { from: `${lastYear}-01-01`, to: `${lastYear}-12-31` })).map(
				(group) => group.label
			)
		).toContain('Hausordnung + Winterdienst');

		expect(await isEmptyAccount(db, 'b')).toBe(true);
	});

	it('writes in one batch: a failure part-way leaves the account empty, so the demo can be retried', async () => {
		// The database refuses the task rows, which come late in the batch.
		await db.run(
			sql`create trigger refuse_tasks before insert on tasks begin select raise(abort, 'D1 down'); end`
		);
		await expect(createDemoData(db, contextA, { storage })).rejects.toThrow('D1 down');
		expect(await isEmptyAccount(db, 'a')).toBe(true);
		for (const table of [properties, units, tenants, leases, payments, costItems]) {
			expect(await db.select().from(table).where(eq(table.accountId, 'a'))).toEqual([]);
		}

		await db.run(sql`drop trigger refuse_tasks`);
		expect(await createDemoData(db, contextA, { storage })).toEqual({
			ok: true,
			leases: 12,
			statementId: expect.any(String)
		});
		expect(await db.select().from(tasks).where(eq(tasks.accountId, 'a'))).toHaveLength(20);
	});

	it('takes its rows out again when a later step fails, keeping what the account held', async () => {
		const [own] = await db
			.insert(tenants)
			.values({ accountId: 'a', firstName: 'Eva', lastName: 'Vorher' })
			.returning();
		// The letters to the tenant in arrears come after the batch.
		await db.run(
			sql`create trigger refuse_reminders before insert on payment_reminders begin select raise(abort, 'D1 down'); end`
		);
		await expect(createDemoData(db, contextA, { storage })).rejects.toThrow('D1 down');
		expect(await isEmptyAccount(db, 'a')).toBe(true);
		expect(await db.select().from(tenants).where(eq(tenants.accountId, 'a'))).toEqual([own]);
		for (const table of [leases, payments, costItems, operatingCostStatements, tasks]) {
			expect(await db.select().from(table).where(eq(table.accountId, 'a'))).toEqual([]);
		}

		await db.run(sql`drop trigger refuse_reminders`);

		// The documents come last; their files go with their rows.
		await db.run(
			sql`create trigger refuse_documents before insert on documents when (select count(*) from documents) >= 3 begin select raise(abort, 'D1 down'); end`
		);
		await expect(createDemoData(db, contextA, { storage })).rejects.toThrow('D1 down');
		expect(await isEmptyAccount(db, 'a')).toBe(true);
		expect(await db.select().from(documents).where(eq(documents.accountId, 'a'))).toEqual([]);
		expect(storage.files.size).toBe(0);
		await db.run(sql`drop trigger refuse_documents`);
		expect(await createDemoData(db, contextA, { storage })).toEqual({
			ok: true,
			leases: 12,
			statementId: expect.any(String)
		});
	});

	it('creates the demo once when the button is pressed twice at the same time', async () => {
		const results = await Promise.all([
			createDemoData(db, contextA, { storage }),
			createDemoData(db, contextA, { storage })
		]);
		expect(results).toContainEqual({ ok: true, leases: 12, statementId: expect.any(String) });
		expect(results).toContainEqual({ ok: false, reason: 'not-empty' });
		expect(await db.select().from(properties).where(eq(properties.accountId, 'a'))).toHaveLength(3);
		expect(await db.select().from(leases).where(eq(leases.accountId, 'a'))).toHaveLength(12);
		const audit = await db.select().from(auditLog).where(eq(auditLog.accountId, 'a'));
		expect(audit.filter((entry) => entry.summary === 'Demodaten angelegt')).toHaveLength(1);
	});

	it('refuses with 409 when the account has no room for the tasks', async () => {
		const limit = QUOTAS.tasks.max;
		QUOTAS.tasks.max = 1;
		try {
			const refusal = await createDemoData(db, contextA, { storage }).catch((e) => e);
			expect(isHttpError(refusal, 409)).toBe(true);
		} finally {
			QUOTAS.tasks.max = limit;
		}
		expect(await isEmptyAccount(db, 'a')).toBe(true);
	});

	it('refuses an account that already has a property', async () => {
		await seedUnit(db, 'a');
		expect(await createDemoData(db, contextA, { storage })).toEqual({
			ok: false,
			reason: 'not-empty'
		});
		expect(await createDemoData(db, contextB, { storage })).toMatchObject({ ok: true });
	});
});
