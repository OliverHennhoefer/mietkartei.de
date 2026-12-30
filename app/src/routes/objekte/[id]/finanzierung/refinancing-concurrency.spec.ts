import { expect, it, vi } from 'vitest';
import * as batch from '#lib/server/db/batch.ts';
import { loanTotals } from '#lib/domain/loans.ts';
import { listLoans } from '#lib/server/loans.ts';
import {
	integrityProblems,
	outcome,
	routeEvent,
	seedUnit,
	testDatabase
} from '#lib/server/testing.ts';
import { actions } from './+page.server';

function terms(bank: string, year: number, replacesLoanId = '') {
	return {
		bank,
		principal: '100.000,00',
		annualRate: '3,0',
		payment: '600',
		disbursementDate: `${year}-01-01`,
		fixedUntilDate: `${year + 10}-01-01`,
		leadMonths: '6',
		replacesLoanId
	};
}

// A -> B -> C and an independent loan D. Neither serial order permits C to end up replacing A.
it.each(['edit first', 'delete first', 'C saved between B read and B delete'])(
	'preserves a confirmed reassignment of C to D when B is removed (%s)',
	async (order) => {
		const db = await testDatabase();
		const { propertyId: id } = await seedUnit(db, 'a');
		const rows = () => listLoans(db, 'a', id);
		const save = (form: Record<string, string>) =>
			outcome(() => actions.save(routeEvent(db, { params: { id }, form })));
		const success = { redirect: `/objekte/${id}/finanzierung` };
		const add = async (bank: string, year: number, predecessor?: string) => {
			expect(await save(terms(bank, year, predecessor))).toEqual(success);
			return (await rows()).find((loan) => loan.bank === bank)!.id;
		};
		const a = await add('A', 2018);
		const b = await add('B', 2021, a);
		const c = await add('C', 2025, b);
		const d = await add('D', 2019);
		const reassignC = () => save({ ...terms('C', 2025, d), id: c });
		const deleteB = () =>
			outcome(() => actions.delete(routeEvent(db, { params: { id }, form: { id: b } })));
		if (order === 'edit first') {
			expect(await reassignC()).toEqual(success);
			expect(await deleteB()).toEqual(success);
		} else if (order === 'delete first') {
			expect(await deleteB()).toEqual(success);
			expect(await reassignC()).toEqual(success);
		} else {
			// Pause after the delete has read the chain. Run both real batches against SQLite.
			const run = batch.runBatch;
			const pause = vi.spyOn(batch, 'runBatch').mockImplementationOnce(async (...args) => {
				expect(await reassignC()).toEqual(success);
				await run(...args);
			});
			try {
				expect(await deleteB()).toEqual(success);
				expect(pause).toHaveBeenCalledTimes(2);
			} finally {
				pause.mockRestore();
			}
		}
		expect(await integrityProblems(db)).toEqual([]);
		const remaining = await rows();
		expect(remaining.some((loan) => loan.id === b)).toBe(false);
		const total = loanTotals(remaining, '2026-12-30').remaining;
		expect.soft(total).toBe(14_884_868);
		expect(remaining.find((loan) => loan.id === c)?.replacesLoanId).toBe(d);
	}
);
