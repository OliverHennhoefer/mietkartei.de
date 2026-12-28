import { expect, it } from 'vitest';
import { listDeadlines } from '#lib/server/deadlines.ts';
import { listLoans } from '#lib/server/loans.ts';
import { loadReturns, saveFinancing } from '#lib/server/returns.ts';
import { contextA, outcome, routeEvent, seedUnit, testDatabase } from '#lib/server/testing.ts';
import { actions, load } from './+page.server';

const form = {
	bank: 'Regionalbank',
	principal: '100.000,00',
	annualRate: '3,0',
	payment: '600',
	disbursementDate: '2024-01-01',
	fixedUntilDate: '2034-01-01',
	leadMonths: '6'
};
it('creates, edits and removes a plan within the property and keeps actuals and the legacy value intact', async () => {
	const db = await testDatabase();
	const { propertyId: id } = await seedUnit(db, 'a');
	const other = await seedUnit(db, 'a');
	const foreign = await seedUnit(db, 'b');
	const run = (
		action: (event: never) => unknown,
		fields: Record<string, string>,
		propertyId = id
	) => outcome(() => action(routeEvent(db, { params: { id: propertyId }, form: fields })));
	const returns = () =>
		loadReturns(db, 'a', { propertyId: id, today: '2024-02-01', window: 'last12' });
	const reminders = async (date: string) =>
		(await listDeadlines(db, 'a', { today: date })).filter((d) => d.kind === 'loan_review');
	await saveFinancing(db, contextA, id, { acquisitionCost: 20000000, loanAmount: 5000000 });
	expect(await run(actions.save, form, foreign.propertyId)).toMatchObject({ error: 404 });
	expect(await run(actions.save, form)).toEqual({ redirect: `/objekte/${id}/finanzierung` });
	const [loan] = await listLoans(db, 'a', id);
	expect(await load(routeEvent(db, { params: { id } }))).toMatchObject({
		loans: [{ bank: 'Regionalbank', principal: 10000000, atEnd: expect.any(Number) }]
	});
	expect((await returns()).properties[0]).toMatchObject({
		loanAmount: 10000000,
		ownCapital: 10000000,
		cashflow: 0,
		interest: 0,
		repayment: 0
	});
	expect((await returns()).loanPlans[id]).toEqual({
		principal: 10000000,
		remaining: 9965000,
		repaid: 35000
	});
	expect(await reminders('2033-06-01')).toMatchObject([{ date: '2033-07-01', propertyId: id }]);
	expect(await reminders('2034-01-02')).toEqual([]);
	const edit = { ...form, id: loan.id, bank: 'Bank B', leadMonths: '12' };
	expect(await run(actions.save, edit, other.propertyId)).toMatchObject({ error: 404 });
	expect(await run(actions.save, edit)).toMatchObject({ redirect: expect.any(String) });
	expect(await reminders('2032-01-01')).toMatchObject([
		{ date: '2033-01-01', detail: expect.stringContaining('Bank B') }
	]);
	await saveFinancing(db, contextA, id, { acquisitionCost: 25000000, loanAmount: null });
	expect(await run(actions.delete, { id: loan.id }, foreign.propertyId)).toMatchObject({
		error: 404
	});
	expect(await run(actions.delete, { id: loan.id })).toMatchObject({
		redirect: expect.any(String)
	});
	expect((await returns()).properties[0]).toMatchObject({
		loanAmount: 5000000,
		ownCapital: 20000000
	});
	expect(await reminders('2032-01-01')).toEqual([]);
});
it('rejects invalid limits, dates and negative amortisation', async () => {
	const db = await testDatabase();
	const save = (extra: Record<string, string>) =>
		outcome(() =>
			actions.save(routeEvent(db, { params: { id: 'unknown' }, form: { ...form, ...extra } }))
		);
	expect(
		await save({ payment: '249,99', fixedUntilDate: form.disbursementDate, leadMonths: '0' })
	).toMatchObject({
		fail: 400,
		data: {
			errors: {
				payment: expect.any(String),
				fixedUntilDate: expect.any(String),
				leadMonths: expect.any(String)
			}
		}
	});
	expect(await save({ annualRate: '-0,1', principal: '0', bank: '' })).toMatchObject({ fail: 400 });
});
