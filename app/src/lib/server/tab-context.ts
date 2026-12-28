import { and, eq, exists, isNotNull } from 'drizzle-orm';
import type { Database } from './db';
import {
	accounts,
	associationStatements,
	bankAccounts,
	billingCircles,
	co2CostSplits,
	contraAccounts,
	costItems,
	depositSettlements,
	depositTransactions,
	documents,
	equipment,
	insurancePolicies,
	loans,
	leases,
	letterTemplates,
	meters,
	properties,
	propertyShares,
	units
} from './db/schema';

// One query per layout, regardless of the number of tabs. Keep historical records in view
// even if the property type or the terms of a lease have since changed.
export async function propertyContext(db: Database, accountId: string, propertyId: string) {
	function has(
		table:
			| typeof meters
			| typeof equipment
			| typeof billingCircles
			| typeof insurancePolicies
			| typeof loans
			| typeof associationStatements
			| typeof costItems
			| typeof propertyShares
			| typeof units,
		skip = 0
	) {
		return exists(
			db
				.select({ id: table.id })
				.from(table)
				.where(and(eq(table.accountId, accountId), eq(table.propertyId, propertyId)))
				.limit(1)
				.offset(skip)
		).mapWith(Boolean);
	}
	const [row] = await db
		.select({
			property: properties,
			hasLetters: exists(
				db
					.select({ id: documents.id })
					.from(documents)
					.where(
						and(
							eq(documents.accountId, accountId),
							eq(documents.propertyId, propertyId),
							isNotNull(documents.letterBatchId)
						)
					)
			).mapWith(Boolean),
			hasTemplates: exists(
				db
					.select({ id: letterTemplates.id })
					.from(letterTemplates)
					.where(eq(letterTemplates.accountId, accountId))
			).mapWith(Boolean),
			hasMeters: has(meters),
			hasEquipment: has(equipment),
			hasCircles: has(billingCircles),
			multipleUnits: has(units, 1),
			hasPolicies: has(insurancePolicies),
			hasLoans: has(loans),
			hasAssociationStatements: has(associationStatements),
			hasCostItems: has(costItems),
			hasShares: has(propertyShares)
		})
		.from(properties)
		.where(and(eq(properties.accountId, accountId), eq(properties.id, propertyId)));
	if (!row) return undefined;
	const { hasLetters, hasTemplates, ...context } = row;
	return { ...context, hasCorrespondence: hasLetters || hasTemplates };
}

export async function leaseContext(db: Database, accountId: string, leaseId: string) {
	function has(
		table: typeof depositTransactions | typeof depositSettlements | typeof co2CostSplits
	) {
		return exists(
			db
				.select({ id: table.id })
				.from(table)
				.where(and(eq(table.accountId, accountId), eq(table.leaseId, leaseId)))
		).mapWith(Boolean);
	}
	const [row] = await db
		.select({
			hasMovements: has(depositTransactions),
			hasSettlement: has(depositSettlements),
			hasSplits: has(co2CostSplits)
		})
		.from(leases)
		.where(and(eq(leases.accountId, accountId), eq(leases.id, leaseId)));
	return row;
}

/** A chart of accounts or DATEV setup, independent of how the user types amounts. */
export async function usesBookkeeping(db: Database, accountId: string) {
	const [row] = await db
		.select({
			advisor: isNotNull(accounts.datevAdvisorNumber).mapWith(Boolean),
			client: isNotNull(accounts.datevClientNumber).mapWith(Boolean),
			ledger: exists(
				db
					.select({ id: bankAccounts.id })
					.from(bankAccounts)
					.where(and(eq(bankAccounts.accountId, accountId), isNotNull(bankAccounts.ledgerNumber)))
			).mapWith(Boolean),
			contra: exists(
				db
					.select({ id: contraAccounts.id })
					.from(contraAccounts)
					.where(eq(contraAccounts.accountId, accountId))
			).mapWith(Boolean)
		})
		.from(accounts)
		.where(eq(accounts.id, accountId));
	if (!row) return false;
	return row.advisor || row.client || row.ledger || row.contra;
}
