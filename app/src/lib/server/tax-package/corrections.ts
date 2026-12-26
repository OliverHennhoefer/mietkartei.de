import { and, asc, eq, gte, inArray, isNotNull, lte, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import type { Database } from '../db';
import { auditLog, bankTransactions, leases, properties, rentCharges, units } from '../db/schema';

// The export reflects today's state. Include the history of reversed entries separately:
// a cancelled charge is not a movement of money, and an undone assignment may be booked again.
export async function corrections(db: Database, accountId: string, from: string, to: string) {
	const original = alias(rentCharges, 'original');
	// Without a due date only the original posting month is known.
	const effective = sql<string>`coalesce(${rentCharges.dueDate}, ${rentCharges.period})`;
	const [charges, history] = await Promise.all([
		db
			.select({
				id: rentCharges.id,
				date: effective,
				originalId: original.id,
				originalAmount: original.amount,
				amount: rentCharges.amount,
				note: rentCharges.note,
				at: rentCharges.createdAt,
				property: properties.name,
				unit: units.name,
				originalStatement: original.referenceId,
				statement: rentCharges.referenceId
			})
			.from(rentCharges)
			.innerJoin(
				original,
				and(eq(original.id, rentCharges.reversesChargeId), eq(original.accountId, accountId))
			)
			.innerJoin(leases, and(eq(leases.id, rentCharges.leaseId), eq(leases.accountId, accountId)))
			.innerJoin(units, and(eq(units.id, leases.unitId), eq(units.accountId, accountId)))
			.innerJoin(
				properties,
				and(eq(properties.id, units.propertyId), eq(properties.accountId, accountId))
			)
			.where(
				and(
					eq(rentCharges.accountId, accountId),
					isNotNull(rentCharges.reversesChargeId),
					gte(effective, from.slice(0, 7)),
					lte(effective, to)
				)
			)
			.orderBy(asc(rentCharges.createdAt), asc(rentCharges.id)),
		db
			.select({
				id: bankTransactions.id,
				eventId: auditLog.id,
				date: bankTransactions.bookingDate,
				amount: bankTransactions.amount,
				at: auditLog.at,
				action: auditLog.action,
				summary: auditLog.summary,
				status: bankTransactions.status
			})
			.from(auditLog)
			.innerJoin(
				bankTransactions,
				and(eq(bankTransactions.id, auditLog.entityId), eq(bankTransactions.accountId, accountId))
			)
			.where(
				and(
					eq(auditLog.accountId, accountId),
					eq(auditLog.entity, 'bankTransaction'),
					inArray(auditLog.action, ['assign', 'undo']),
					gte(bankTransactions.bookingDate, from),
					lte(bankTransactions.bookingDate, to)
				)
			)
			.orderBy(asc(auditLog.at), sql`"audit_log"."rowid"`)
	]);
	const undone = history.filter((row) => row.action === 'undo');
	const ids = new Set(undone.map((row) => row.id));
	const bank = history.filter((row) => ids.has(row.id));
	// Rent import rules log the initial assignment on the lease, without a transaction ID.
	const seen = new Set<string>();
	for (const row of bank) {
		if (row.action === 'undo' && !seen.has(row.id))
			row.summary += '. Die ursprüngliche Zuordnung fehlt im Umsatzprotokoll.';
		seen.add(row.id);
	}
	return { count: charges.length + undone.length, charges, bank };
}
