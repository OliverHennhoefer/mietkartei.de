import { expect, it } from 'vitest';
import { isConflictError } from '#lib/server/db/errors.ts';
import { listDeadlines } from '#lib/server/deadlines.ts';
import { createLoan, listLoans } from '#lib/server/loans.ts';
import { loadReturns, saveFinancing } from '#lib/server/returns.ts';
import {
	contextA,
	integrityProblems,
	outcome,
	routeEvent,
	seedUnit,
	testDatabase
} from '#lib/server/testing.ts';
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
		currentPrincipal: 10000000,
		refinancingPrincipal: 0,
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

it('links Anschlussfinanzierungen across periods, updates returns and deadlines, and keeps chains valid on delete', async () => {
	const db = await testDatabase();
	const { propertyId: id } = await seedUnit(db, 'a');
	const other = await seedUnit(db, 'a');
	const run = (
		action: (event: never) => unknown,
		fields: Record<string, string>,
		propertyId = id
	) => outcome(() => action(routeEvent(db, { params: { id: propertyId }, form: fields })));
	const reminders = async (date: string) =>
		(await listDeadlines(db, 'a', { today: date })).filter((d) => d.kind === 'loan_review');

	await saveFinancing(db, contextA, id, { acquisitionCost: 20000000, loanAmount: null });
	const firstForm = {
		bank: 'Sparkasse',
		principal: '150.000,00',
		annualRate: '1,55',
		payment: '463,00',
		disbursementDate: '2016-01-01',
		fixedUntilDate: '2026-01-01',
		leadMonths: '6'
	};
	expect(await run(actions.save, firstForm)).toEqual({ redirect: `/objekte/${id}/finanzierung` });
	const [first] = await listLoans(db, 'a', id);

	// Before adding the Anschlussfinanzierung, the reminder for the first loan is active.
	expect(await reminders('2025-06-01')).toMatchObject([{ date: '2025-07-01', propertyId: id }]);

	const followupForm = {
		bank: 'ING',
		principal: '115.000,00',
		annualRate: '3,26',
		payment: '600,00',
		disbursementDate: '2026-01-01',
		fixedUntilDate: '2031-01-01',
		leadMonths: '6',
		replacesLoanId: first.id
	};
	expect(await run(actions.save, followupForm)).toEqual({
		redirect: `/objekte/${id}/finanzierung`
	});
	const second = (await listLoans(db, 'a', id)).find((row) => row.replacesLoanId === first.id)!;

	// The reminder for the superseded loan disappears even before its fixation ends; only the new loan reminds.
	expect(await reminders('2025-06-01')).toMatchObject([
		{ date: '2030-07-01', detail: expect.stringContaining('ING') }
	]);

	// Returns in 2026 do not double-count principal (150k, not 265k) and compute remaining balance.
	const ret2026 = await loadReturns(db, 'a', {
		propertyId: id,
		today: '2026-01-01',
		window: 'last12'
	});
	expect(ret2026.properties[0]).toMatchObject({
		loanAmount: 15000000,
		ownCapital: 5000000
	});
	expect(ret2026.loanPlans[id]).toEqual({
		principal: 15000000,
		currentPrincipal: 11500000,
		refinancingPrincipal: 11500000,
		remaining: 11500000,
		repaid: 3500000
	});

	// Historical year 2022 evaluates the original period cleanly.
	const ret2022 = await loadReturns(db, 'a', {
		propertyId: id,
		today: '2026-06-01',
		window: 2022
	});
	expect(ret2022.loanPlans[id].principal).toBe(15000000);
	expect(ret2022.loanPlans[id].currentPrincipal).toBe(15000000);
	expect(ret2022.loanPlans[id].remaining).toBeGreaterThan(11500000);

	// Load returns the chain in chronological order with derived refinanced status and successor metadata.
	expect(await load(routeEvent(db, { params: { id } }))).toMatchObject({
		loans: [
			{
				id: first.id,
				periodIndex: 0,
				status: 'refinanced',
				balance: null,
				successorId: second.id,
				successorDate: '2026-01-01',
				successorBank: 'ING'
			},
			{
				id: second.id,
				periodIndex: 1,
				status: 'active',
				successorId: null
			}
		]
	});

	// Duplicate successor, cross-property link, self-link, date order, and settlement conflicts are rejected.
	expect(
		await run(actions.save, {
			...followupForm,
			bank: 'Dritte Bank',
			disbursementDate: '2026-02-01'
		})
	).toMatchObject({ fail: 400, data: { errors: { replacesLoanId: expect.any(String) } } });
	expect(await run(actions.save, followupForm, other.propertyId)).toMatchObject({
		fail: 400,
		data: { errors: { replacesLoanId: expect.any(String) } }
	});
	expect(
		await run(actions.save, { ...firstForm, id: first.id, replacesLoanId: first.id })
	).toMatchObject({ fail: 400, data: { errors: { replacesLoanId: expect.any(String) } } });
	expect(
		await run(actions.save, {
			...followupForm,
			id: second.id,
			disbursementDate: '2016-01-01'
		})
	).toMatchObject({ fail: 400, data: { errors: { disbursementDate: expect.any(String) } } });
	expect(
		await run(actions.save, { ...firstForm, id: first.id, settledDate: '2024-01-01' })
	).toMatchObject({ fail: 400, data: { errors: { settledDate: expect.any(String) } } });
	expect(
		await run(actions.save, {
			...firstForm,
			id: first.id,
			disbursementDate: '2026-01-01',
			fixedUntilDate: '2030-01-01'
		})
	).toMatchObject({ fail: 400, data: { errors: { disbursementDate: expect.any(String) } } });

	// Add a third period, reject turning the chain into a cycle, then delete the middle period.
	expect(
		await run(actions.save, {
			bank: 'Commerzbank',
			principal: '90.000,00',
			annualRate: '3,5',
			payment: '650,00',
			disbursementDate: '2031-01-01',
			fixedUntilDate: '2036-01-01',
			leadMonths: '6',
			replacesLoanId: second.id
		})
	).toEqual({ redirect: `/objekte/${id}/finanzierung` });
	const third = (await listLoans(db, 'a', id)).find((row) => row.replacesLoanId === second.id)!;
	expect(
		await run(actions.save, {
			...firstForm,
			id: first.id,
			disbursementDate: '2032-01-01',
			fixedUntilDate: '2037-01-01',
			replacesLoanId: third.id
		})
	).toMatchObject({ fail: 400, data: { errors: { replacesLoanId: expect.any(String) } } });
	expect(await run(actions.delete, {})).toMatchObject({ error: 404 });
	expect(await run(actions.delete, { id: second.id })).toEqual({
		redirect: `/objekte/${id}/finanzierung`
	});
	expect(await listLoans(db, 'a', id)).toMatchObject([
		{ id: first.id, replacesLoanId: null },
		{ id: third.id, replacesLoanId: first.id }
	]);
	expect(await integrityProblems(db)).toEqual([]);

	// Deleting the root unlinks its successor cleanly.
	expect(await run(actions.delete, { id: first.id })).toEqual({
		redirect: `/objekte/${id}/finanzierung`
	});
	expect(await listLoans(db, 'a', id)).toMatchObject([{ id: third.id, replacesLoanId: null }]);
	expect(await integrityProblems(db)).toEqual([]);
});

it('supports early settlement without follow-up loan and suppresses reminders', async () => {
	const db = await testDatabase();
	const { propertyId: id } = await seedUnit(db, 'a');
	const run = (action: (event: never) => unknown, fields: Record<string, string>) =>
		outcome(() => action(routeEvent(db, { params: { id }, form: fields })));

	expect(await run(actions.save, { ...form, settledDate: '2026-06-01' })).toEqual({
		redirect: `/objekte/${id}/finanzierung`
	});
	const [loan] = await listLoans(db, 'a', id);
	expect(
		(await listDeadlines(db, 'a', { today: '2025-01-01' })).filter((d) => d.kind === 'loan_review')
	).toEqual([]);
	const after = await loadReturns(db, 'a', {
		propertyId: id,
		today: '2026-06-01',
		window: 'last12'
	});
	expect(after.loanPlans[id]).toEqual({
		principal: 10000000,
		currentPrincipal: 0,
		refinancingPrincipal: 0,
		remaining: 0,
		repaid: 10000000
	});
	// Cannot attach an Anschlussfinanzierung to a prematurely settled loan.
	expect(
		await run(actions.save, {
			...form,
			disbursementDate: '2026-06-01',
			fixedUntilDate: '2036-06-01',
			replacesLoanId: loan.id
		})
	).toMatchObject({ fail: 400, data: { errors: { replacesLoanId: expect.any(String) } } });
	expect(
		await createLoan(db, contextA, id, {
			bank: 'Regionalbank',
			principal: 10000000,
			annualRate: 3,
			payment: 60000,
			disbursementDate: '2024-01-01',
			fixedUntilDate: '2034-01-01',
			leadMonths: 6,
			settledDate: '2023-12-31'
		})
	).toMatchObject({ ok: false, reason: 'invalid', field: 'settledDate' });
	expect(await integrityProblems(db)).toEqual([]);
});

it('rolls back a concurrent settlement and refinancing of the same loan', async () => {
	const db = await testDatabase();
	const { propertyId: id } = await seedUnit(db, 'a');
	const save = (fields: Record<string, string>) =>
		outcome(() => actions.save(routeEvent(db, { params: { id }, form: fields })));
	const next = { ...form, disbursementDate: '2034-01-01', fixedUntilDate: '2044-01-01' };
	await save(form);
	await save(next);
	const [first, second] = await listLoans(db, 'a', id);
	const results = await Promise.allSettled([
		save({ ...form, id: first.id, settledDate: '2026-01-01' }),
		save({ ...next, id: second.id, replacesLoanId: first.id })
	]);
	expect(results.filter((r) => r.status === 'fulfilled' && 'redirect' in r.value)).toHaveLength(1);
	expect(results.some((r) => r.status === 'rejected' && isConflictError(r.reason))).toBe(true);
	expect(await integrityProblems(db)).toEqual([]);
});

it('rejects invalid limits, dates and negative amortisation', async () => {
	const db = await testDatabase();
	const save = (extra: Record<string, string>) =>
		outcome(() =>
			actions.save(routeEvent(db, { params: { id: 'unknown' }, form: { ...form, ...extra } }))
		);
	expect(
		await save({
			payment: '249,99',
			fixedUntilDate: form.disbursementDate,
			leadMonths: '0',
			settledDate: '2023-12-31'
		})
	).toMatchObject({
		fail: 400,
		data: {
			errors: {
				payment: expect.any(String),
				fixedUntilDate: expect.any(String),
				leadMonths: expect.any(String),
				settledDate: expect.any(String)
			}
		}
	});
	expect(await save({ annualRate: '-0,1', principal: '0', bank: '' })).toMatchObject({ fail: 400 });
});
