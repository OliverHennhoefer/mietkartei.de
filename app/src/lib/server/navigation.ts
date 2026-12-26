import { and, eq, exists, isNotNull, isNull, or } from 'drizzle-orm';
import { today } from '../dates';
import type { NavigationContext } from '../navigation';
import type { Database } from './db';
import {
	accounts,
	bankAccounts,
	contraAccounts,
	costItems,
	documents,
	expenses,
	leases,
	lettings,
	operatingCostStatements,
	properties,
	serviceProviders
} from './db/schema';
import { availableUnits } from './letting-availability';

/** One account-scoped query for the whole sidebar. No names, amounts or counts go to the client. */
export async function navigationContext(
	db: Database,
	accountId: string
): Promise<NavigationContext> {
	function has(
		table:
			| typeof bankAccounts
			| typeof contraAccounts
			| typeof costItems
			| typeof documents
			| typeof expenses
			| typeof leases
			| typeof operatingCostStatements
			| typeof serviceProviders
	) {
		return exists(db.select({ id: table.id }).from(table).where(eq(table.accountId, accountId)));
	}
	const openLetting = db
		.select({ id: lettings.id })
		.from(lettings)
		.where(and(eq(lettings.accountId, accountId), isNull(lettings.closedAt)));
	const activeProperty = db
		.select({ id: properties.id })
		.from(properties)
		.where(and(eq(properties.accountId, accountId), isNull(properties.archivedAt)));
	const [context] = await db
		.select({
			analysis: or(has(leases), has(expenses))!.mapWith(Boolean),
			letting: or(exists(openLetting), exists(availableUnits(db, accountId, today())))!.mapWith(
				Boolean
			),
			providers: has(serviceProviders).mapWith(Boolean),
			bank: or(
				has(bankAccounts),
				has(contraAccounts),
				isNotNull(accounts.datevAdvisorNumber),
				isNotNull(accounts.datevClientNumber)
			)!.mapWith(Boolean),
			costs: or(exists(activeProperty), has(costItems), has(operatingCostStatements))!.mapWith(
				Boolean
			),
			documents: has(documents).mapWith(Boolean)
		})
		.from(accounts)
		.where(eq(accounts.id, accountId));
	return context;
}
