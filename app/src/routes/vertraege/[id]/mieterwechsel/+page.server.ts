import { redirect } from '@sveltejs/kit';
import { and, eq, inArray } from 'drizzle-orm';
import { addDays, today } from '#lib/dates.ts';
import { leaseEndDeadlines } from '#lib/domain/lease-end.ts';
import { partiesOn } from '#lib/domain/lease-parties.ts';
import { statementRecipient } from '#lib/domain/statement-recipient.ts';
import { landlordAddress } from '#lib/server/accounts.ts';
import { selectInChunks } from '#lib/server/db/batch.ts';
import { properties } from '#lib/server/db/schema.ts';
import { getSettlement } from '#lib/server/deposit-settlements.ts';
import { depositSummary, listDepositMovements } from '#lib/server/deposits.ts';
import { handoverConflicts, handoverPhotos, listHandovers } from '#lib/server/handovers.ts';
import { listBalances } from '#lib/server/ledger.ts';
import { openLettingOfUnit } from '#lib/server/lettings.ts';
import { requireAccount } from '#lib/server/session.ts';
import { leaseEndChecks, nextTenancy } from '#lib/server/tenant-turnover.ts';
import type { PageServerLoad } from './$types';

// Each tab visit reflects the underlying records, including undone bookings, deleted
// protocols and corrected statements. There are no separate check marks to maintain.
export const load: PageServerLoad = async ({ locals, parent }) => {
	const accountId = requireAccount(locals);
	const { lease } = await parent();
	const end = lease.endDate;
	if (!end) redirect(303, `/vertraege/${lease.id}`);
	const { db } = locals;
	const date = today();
	const [
		next,
		lettingId,
		protocols,
		photos,
		{ meters, statements },
		movements,
		settlement,
		[ledger],
		landlord
	] = await Promise.all([
		nextTenancy(db, accountId, lease.unitId, end, lease.roomId),
		openLettingOfUnit(db, accountId, lease.unitId),
		listHandovers(db, accountId, lease.id),
		handoverPhotos(db, accountId, lease.id),
		leaseEndChecks(db, accountId, lease),
		listDepositMovements(db, accountId, lease.id),
		getSettlement(db, accountId, lease.id),
		listBalances(db, accountId, { leaseIds: [lease.id], asOf: date }),
		landlordAddress(db, accountId, lease.property.id)
	]);
	const out = protocols.move_out;
	const deposit = depositSummary(movements, lease.securityDeposit);
	// Preview the parties on the last day, even when a change is still ahead. Each
	// property supplies its own fallback address, including a separately billed garage.
	const tenants = partiesOn(lease.parties, end);
	const extraIds = statements
		.filter((item) => item.propertyId !== lease.property.id && item.latest?.status !== 'approved')
		.map((item) => item.propertyId);
	const extra = await selectInChunks(extraIds, (ids) =>
		db
			.select()
			.from(properties)
			.where(and(eq(properties.accountId, accountId), inArray(properties.id, ids)))
	);
	const addresses = [lease.property, ...extra];
	return {
		today: date,
		end,
		freeFrom: addDays(end, 1),
		landlordComplete: landlord.complete,
		next,
		lettingId: next ? null : (lettingId ?? null),
		moveOut: out
			? {
					date: out.date,
					conflicts: await handoverConflicts(db, accountId, out),
					damage: out.rooms.filter((room) => room.condition === 'damaged').map((room) => room.name),
					photos: photos.filter((photo) => photo.handoverId === out.id).length,
					keys: out.keys.reduce((total, key) => total + key.count, 0)
				}
			: null,
		meters,
		statements: statements.map((item) => {
			const property = addresses.find((row) => row.id === item.propertyId);
			// Approved letters keep their own frozen recipient, even before delivery.
			const recipient =
				property && item.latest?.status !== 'approved'
					? statementRecipient({
							leaseId: lease.id,
							tenants,
							namesOneTenant: true,
							property,
							endedOn: end,
							approvedOn: null
						})
					: null;
			return { ...item, recipient };
		}),
		balance: ledger.balance,
		instalmentReview: !!ledger.instalmentReview,
		deposit:
			lease.securityDeposit || movements.length || settlement
				? {
						held: deposit.held,
						settledOn: settlement?.date ?? null,
						payout: settlement?.payout ?? null,
						balanced: movements.length > 0 && deposit.held === 0,
						reviewBy: leaseEndDeadlines(end).settleDeposit
					}
				: null
	};
};
