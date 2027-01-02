import { getTableColumns, inArray, type SQL } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import type { SQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core';
import type { Database } from './index';
import {
	allocationKeyShares,
	allocationKeys,
	apiKeys,
	applicants,
	appointmentBookings,
	appointmentSlots,
	appointments,
	associationKeys,
	associationStatementLines,
	associationStatements,
	auditLog,
	bankAccounts,
	bankConnections,
	bankImports,
	bankTransactions,
	billingCircleUnits,
	billingCircles,
	calendarFeeds,
	co2CostSplits,
	contraAccounts,
	costCategories,
	costItemUnitAmounts,
	costItems,
	depositSettlements,
	deadlineReminders,
	depositTransactions,
	dismissedHints,
	documentCostItems,
	documentTexts,
	documents,
	paperlessImports,
	equipment,
	emailChanges,
	expenses,
	handoverProtocols,
	inboundEmailInboxes,
	insurancePolicies,
	loans,
	invitations,
	leasePersons,
	leaseTenants,
	leaseUnits,
	leases,
	lettings,
	matchingRules,
	memberships,
	meterReadings,
	meters,
	notificationChannels,
	notificationDeliveries,
	notificationStates,
	oauthClients,
	oauthCodes,
	operatingCostStatements,
	otherBookings,
	passwordResets,
	paymentReminders,
	payments,
	properties,
	propertyShares,
	rentChanges,
	rentCharges,
	sessions,
	userFactors,
	statementInquiries,
	statementInquiryMessages,
	statementReceiptShares,
	statementResults,
	tasks,
	taxSelfUse,
	taxYears,
	tenantMeterReports,
	tenantPortals,
	tenants,
	roomPlans,
	roomAgreements,
	unitRooms,
	units,
	users,
	viewingSlots
} from './schema';

// The schema declares no delete action on any foreign key: SQLite rebuilds a table to change it,
// and dropping a table runs the cascades of every table pointing at it, so one rebuild could
// silently delete the rows of its children (see .github/MIGRATIONS.md). What deleting a row does
// to the rows pointing at it lives here instead: `delete` takes them along, `clear` sets the
// column to null. A key not listed here keeps the row from being deleted while it is referenced.
// Accounts are deleted table by table (accounts.ts), so their keys are not listed.

export type DependentAction = 'delete' | 'clear';

export const dependents = new Map<SQLiteTable, (readonly [SQLiteColumn, DependentAction])[]>([
	[
		allocationKeys,
		[
			[allocationKeyShares.keyId, 'delete'],
			[costCategories.allocationKeyId, 'clear']
		]
	],
	[
		bankAccounts,
		[
			[bankConnections.bankAccountId, 'delete'],
			[bankImports.bankAccountId, 'delete'],
			[bankTransactions.bankAccountId, 'delete']
		]
	],
	[bankImports, [[bankTransactions.importId, 'clear']]],
	[
		billingCircles,
		[
			[billingCircleUnits.circleId, 'delete'],
			[costCategories.billingCircleId, 'clear'],
			[costItems.billingCircleId, 'clear']
		]
	],
	[contraAccounts, [[matchingRules.contraAccountId, 'delete']]],
	[associationStatements, [[associationStatementLines.statementId, 'delete']]],
	[costCategories, [[roomAgreements.categoryId, 'delete']]],
	[
		costItems,
		[
			[costItemUnitAmounts.costItemId, 'delete'],
			[documentCostItems.costItemId, 'delete'],
			[statementReceiptShares.costItemId, 'delete'],
			[associationStatementLines.costItemId, 'clear'],
			[documents.costItemId, 'clear'],
			[expenses.costItemId, 'clear']
		]
	],
	[
		documents,
		[
			[documentCostItems.documentId, 'delete'],
			[documentTexts.documentId, 'delete'],
			[paperlessImports.documentId, 'delete'],
			[tenantMeterReports.documentId, 'clear'],
			[statementReceiptShares.documentId, 'delete'],
			[associationStatements.documentId, 'clear']
		]
	],
	[
		statementResults,
		[
			[statementInquiries.resultId, 'delete'],
			[statementReceiptShares.resultId, 'delete']
		]
	],
	[statementInquiries, [[statementInquiryMessages.inquiryId, 'delete']]],
	[
		equipment,
		[
			[tasks.equipmentId, 'clear'],
			[documents.equipmentId, 'clear']
		]
	],
	[expenses, [[documents.expenseId, 'clear']]],
	[handoverProtocols, [[documents.handoverId, 'clear']]],
	[insurancePolicies, [[costItems.insurancePolicyId, 'clear']]],
	[
		leases,
		[
			[co2CostSplits.leaseId, 'delete'],
			[costItemUnitAmounts.leaseId, 'delete'],
			[depositSettlements.leaseId, 'delete'],
			[depositTransactions.leaseId, 'delete'],
			[documents.leaseId, 'clear'],
			[handoverProtocols.leaseId, 'delete'],
			[leasePersons.leaseId, 'delete'],
			[leaseTenants.leaseId, 'delete'],
			[leaseUnits.leaseId, 'delete'],
			[roomAgreements.leaseId, 'delete'],
			[matchingRules.leaseId, 'delete'],
			[paymentReminders.leaseId, 'delete'],
			[payments.leaseId, 'delete'],
			[rentChanges.leaseId, 'delete'],
			[rentCharges.leaseId, 'delete'],
			[deadlineReminders.leaseId, 'delete'],
			[tasks.leaseId, 'clear'],
			[tenantMeterReports.leaseId, 'delete'],
			[tenantPortals.leaseId, 'delete']
		]
	],
	[
		lettings,
		[
			[applicants.lettingId, 'delete'],
			[viewingSlots.lettingId, 'delete']
		]
	],
	[loans, [[loans.replacesLoanId, 'clear']]],
	[
		meters,
		[
			[meterReadings.meterId, 'delete'],
			[tenantMeterReports.meterId, 'delete']
		]
	],
	[notificationChannels, [[notificationDeliveries.channelId, 'delete']]],
	[
		oauthClients,
		[
			[apiKeys.clientId, 'delete'],
			[oauthCodes.clientId, 'delete']
		]
	],
	[
		operatingCostStatements,
		[
			[statementResults.statementId, 'delete'],
			[operatingCostStatements.correctsId, 'clear']
		]
	],
	[
		properties,
		[
			[allocationKeys.propertyId, 'delete'],
			[appointments.propertyId, 'clear'],
			[associationKeys.propertyId, 'delete'],
			[associationStatements.propertyId, 'delete'],
			[billingCircles.propertyId, 'delete'],
			[contraAccounts.propertyId, 'clear'],
			[costItems.propertyId, 'delete'],
			[documents.propertyId, 'clear'],
			[equipment.propertyId, 'delete'],
			[expenses.propertyId, 'clear'],
			[inboundEmailInboxes.defaultPropertyId, 'clear'],
			[insurancePolicies.propertyId, 'delete'],
			[loans.propertyId, 'delete'],
			[meters.propertyId, 'delete'],
			[operatingCostStatements.propertyId, 'delete'],
			[otherBookings.propertyId, 'clear'],
			[deadlineReminders.propertyId, 'delete'],
			[tasks.propertyId, 'clear'],
			[taxYears.propertyId, 'delete'],
			[propertyShares.propertyId, 'delete'],
			[units.propertyId, 'delete']
		]
	],
	[
		appointments,
		[
			[appointmentBookings.appointmentId, 'delete'],
			[appointmentSlots.appointmentId, 'delete']
		]
	],
	[appointmentSlots, [[appointmentBookings.slotId, 'clear']]],
	// A reversal goes with the charge it reverses; reversals are never reversed themselves.
	[rentCharges, [[rentCharges.reversesChargeId, 'delete']]],
	[
		tenants,
		[
			[applicants.tenantId, 'clear'],
			[documents.tenantId, 'clear'],
			[leases.mainTenantId, 'clear']
		]
	],
	// A repeating task done leaves a copy behind; deleting the copy unlinks the task it came from.
	[tasks, [[tasks.followUpId, 'clear']]],
	[
		units,
		[
			[unitRooms.unitId, 'delete'],
			[roomPlans.unitId, 'delete'],
			[allocationKeyShares.unitId, 'delete'],
			[billingCircleUnits.unitId, 'delete'],
			[costItemUnitAmounts.unitId, 'delete'],
			[documents.unitId, 'clear'],
			[equipment.unitId, 'clear'],
			[expenses.unitId, 'clear'],
			[lettings.unitId, 'delete'],
			[taxSelfUse.unitId, 'delete'],
			[meters.unitId, 'delete']
		]
	],
	[
		users,
		[
			[apiKeys.userId, 'delete'],
			[auditLog.userId, 'clear'],
			[bankImports.importedBy, 'clear'],
			[calendarFeeds.userId, 'delete'],
			[co2CostSplits.createdBy, 'clear'],
			[dismissedHints.userId, 'delete'],
			[documents.uploadedBy, 'clear'],
			[emailChanges.userId, 'delete'],
			[invitations.invitedBy, 'clear'],
			[memberships.userId, 'delete'],
			[notificationChannels.userId, 'delete'],
			[notificationDeliveries.userId, 'delete'],
			[notificationStates.userId, 'delete'],
			[oauthCodes.userId, 'delete'],
			[operatingCostStatements.approvedBy, 'clear'],
			[passwordResets.userId, 'delete'],
			[rentChanges.createdBy, 'clear'],
			[sessions.userId, 'delete'],
			[userFactors.userId, 'delete']
		]
	],
	[viewingSlots, [[applicants.viewingSlotId, 'clear']]]
]);

type Statement = BatchItem<'sqlite'>;

function columnKey(table: SQLiteTable, column: SQLiteColumn): string {
	const entry = Object.entries(getTableColumns(table)).find(([, value]) => value === column);
	if (!entry) throw new Error(`Column ${column.name} is not a column of its table`);
	return entry[0];
}

function idColumn(table: SQLiteTable): SQLiteColumn {
	const id = (getTableColumns(table) as Record<string, SQLiteColumn>).id;
	if (!id) throw new Error('A table with dependents needs an id column');
	return id;
}

/**
 * The statements that delete the rows of `table` matching `where` together with what goes with
 * them (see `dependents`), the rows pointing at them first. Run them in one batch: runBatch
 * defers the foreign key checks to its end, so the order of siblings does not matter. `where`
 * is required: `and()` of nothing would otherwise delete every row of the table.
 */
export function deleteWithDependents(
	db: Database,
	table: SQLiteTable,
	where: SQL | undefined
): Statement[] {
	if (!where) throw new Error('deleteWithDependents needs a condition');
	const list = dependents.get(table);
	if (!list) return [db.delete(table).where(where)];
	const ids = db
		.select({ id: idColumn(table) })
		.from(table)
		.where(where);
	const statements: Statement[] = [];
	for (const [column, action] of list) {
		const child = column.table as SQLiteTable;
		const matches = inArray(column, ids);
		if (action === 'clear') {
			statements.push(
				db
					.update(child)
					.set({ [columnKey(child, column)]: null })
					.where(matches)
			);
		} else if (child === table) {
			statements.push(db.delete(child).where(matches));
		} else {
			statements.push(...deleteWithDependents(db, child, matches));
		}
	}
	statements.push(db.delete(table).where(where));
	return statements;
}
