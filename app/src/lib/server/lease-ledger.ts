import type { SQLiteTable } from 'drizzle-orm/sqlite-core';
import { and, desc, eq, sql, or, not, type SQL } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import type { IsoDate } from '../dates';
import { sha256Hex } from '../encoding';
import type { Database } from './db';
import { chunk, runBatch } from './db/batch';
import { instalmentAgreements, leases, payments, rentCharges, rentChanges } from './db/schema';
import { chargeLabel, ensureCharges, ledgerOpenItems, loadChargeLeases } from './ledger';

export const ledgerChanged =
	'Das Mietkonto hat sich geändert. Prüfe den Rückstand und die Ratenvereinbarung erneut.';

/**
 * D1 cannot hold a transaction open between reading FIFO and writing a letter or agreement.
 * The count catches inserts. An indexed lookup of each key catches edits, deletes and
 * substitutions, including a change of designation. Pass only compact allocation fields,
 * never notes or a whole lease in one D1 value. Even zero agreements need the count guard.
 */
function changedRows(table: SQLiteTable, tuple: SQL, rows: unknown[][], history = false) {
	const scope = sql`lease_id=leases.id and account_id=leases.account_id ${history ? sql`and status='approved'` : sql``}`;
	const key = history ? sql`valid_from` : sql`id`;
	return [
		sql`(select count(*) from ${table} where ${scope}) <> ${rows.length}`,
		...chunk(rows, 1000).map(
			(part) => sql`exists (
   select 1 from json_each(${JSON.stringify(part)}) expected where not exists (
    select 1 from ${table} where ${scope}
     and ${key}=json_extract(expected.value, '$[0]')
     and json_array(${tuple})=expected.value
   )
  )`
		)
	];
}

export async function leaseLedger(db: Database, accountId: string, leaseId: string, date: IsoDate) {
	await ensureCharges(db, accountId, [leaseId]);
	const [chargeRows, paymentRows, agreements] = await Promise.all([
		db
			.select({
				id: rentCharges.id,
				referenceId: rentCharges.referenceId,
				reversesChargeId: rentCharges.reversesChargeId,
				kind: rentCharges.kind,
				period: rentCharges.period,
				note: rentCharges.note,
				dueDate: rentCharges.dueDate,
				amount: rentCharges.amount
			})
			.from(rentCharges)
			.where(and(eq(rentCharges.accountId, accountId), eq(rentCharges.leaseId, leaseId))),
		db
			.select({
				id: payments.id,
				date: payments.date,
				createdAt: payments.createdAt,
				amount: payments.amount,
				note: payments.note,
				rentPeriod: payments.rentPeriod
			})
			.from(payments)
			.where(and(eq(payments.accountId, accountId), eq(payments.leaseId, leaseId))),
		db
			.select()
			.from(instalmentAgreements)
			.where(
				and(
					eq(instalmentAgreements.accountId, accountId),
					eq(instalmentAgreements.leaseId, leaseId)
				)
			)
			.orderBy(desc(instalmentAgreements.createdAt))
	]);
	// Only an advance payment for a month outside the synced ledger needs the contract.
	const months = new Set(chargeRows.filter((row) => row.kind === 'rent').map((row) => row.period));
	const [lease] = paymentRows.some((row) => row.rentPeriod && !months.has(row.rentPeriod))
		? await loadChargeLeases(db, accountId, [leaseId])
		: [];
	const charges = chargeRows.map((row) => ({ ...row, label: chargeLabel(row) }));
	const rent = chargeRows.map((r) => [
		r.id,
		r.kind,
		r.period,
		r.amount,
		r.dueDate,
		r.referenceId,
		r.reversesChargeId
	]);
	const paid = paymentRows.map((p) => [
		p.id,
		p.date,
		p.amount,
		p.rentPeriod,
		p.createdAt.getTime()
	]);
	// Agreements are immutable except for the end date.
	const plans = agreements.map((a) => [a.id, a.endDate]);
	const history =
		lease?.changes.map((c) => [
			c.validFrom,
			c.baseRent,
			c.parkingRent,
			c.operatingCostPrepayment,
			c.heatingCostPrepayment
		]) ?? [];
	return {
		agreements,
		revision: await sha256Hex(JSON.stringify([accountId, leaseId, date, rent, paid, plans, lease])),
		at: (asOf: IsoDate) => ledgerOpenItems(charges, paymentRows, asOf, lease, agreements),
		async commit(statements: BatchItem<'sqlite'>[]) {
			const differences = [
				...changedRows(
					rentCharges,
					sql`id, kind, period, amount, due_date, reference_id, reverses_charge_id`,
					rent
				),
				...changedRows(payments, sql`id, date, amount, rent_period, created_at`, paid),
				...changedRows(instalmentAgreements, sql`id, end_date`, plans)
			];
			if (lease) {
				differences.push(
					sql`start_date is not ${lease.startDate} or end_date is not ${lease.endDate} or ledger_start is not ${lease.ledgerStart}`,
					...changedRows(
						rentChanges,
						sql`valid_from, base_rent, parking_rent, operating_cost_prepayment, heating_cost_prepayment`,
						history,
						true
					)
				);
			}
			const own = and(eq(leases.accountId, accountId), eq(leases.id, leaseId));
			// Same primary-key guard as lease deletion, bounded below D1's 100 parameters.
			const checks = chunk(differences, 40).map((group) => or(...group)!);
			const guards = checks.map((changed) =>
				db.insert(leases).select(db.select().from(leases).where(and(own, changed)))
			);
			try {
				await runBatch(db, [...guards, ...statements]);
				return true;
			} catch (cause) {
				for (const changed of checks) {
					const [current] = await db
						.select({ id: leases.id })
						.from(leases)
						.where(and(own, not(changed)));
					if (!current) return false;
				}
				throw cause;
			}
		}
	};
}
