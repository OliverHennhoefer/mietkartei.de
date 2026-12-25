import { error, fail, redirect } from '@sveltejs/kit';
import { overlap } from '#lib/dates.ts';
import { leaseTenantName } from '#lib/domain/addressee.ts';
import { yearOf } from '#lib/domain/operating-costs.ts';
import { documentErrorMessage } from '#lib/forms/documents.ts';
import {
	costItemMessages,
	parseCostItemPayment,
	parsePaymentLinks,
	parseReceipt,
	parseUnitAmounts
} from '#lib/forms/operating-costs.ts';
import { listBankAccounts } from '#lib/server/bank/accounts.ts';
import { itemSource } from '#lib/server/association-import.ts';
import { deleteDocument, type DocumentError } from '#lib/server/documents.ts';
import {
	costItemHistory,
	costItemPayments,
	deleteCostItem,
	ensureDefaults,
	getCircle,
	getCostItem,
	listCategories,
	listCircles,
	listKeys,
	linkPayments,
	listUnitAmounts,
	paymentCandidates,
	recordPayment,
	replaceUnitAmounts,
	unlinkPayment,
	updateCostItem
} from '#lib/server/operating-costs.ts';
import { listLeases } from '#lib/server/leases.ts';
import { listProperties, listUnits } from '#lib/server/properties.ts';
import { auditContext, requireAccount } from '#lib/server/session.ts';
import { costItemFailure, itemPage, parseCostItemForm, storeReceipt } from '../save.server';
import type { Actions, PageServerLoad } from './$types';

async function itemOf(locals: App.Locals, costItemId: string) {
	const item = await getCostItem(locals.db, requireAccount(locals), costItemId);
	if (!item) error(404, costItemMessages.missing);
	return item;
}

/**
 * The units a direct key splits over: those of the item's circle, else all of the property. A
 * unit that changed tenants or stood empty in the item's period lists its leases of the period,
 * for the Messdienst's amounts per Nutzer (§ 9b HeizKV).
 */
async function splitUnits(
	locals: App.Locals,
	item: {
		propertyId: string;
		billingCircleId: string | null;
		periodStart: string;
		periodEnd: string;
	}
) {
	const accountId = requireAccount(locals);
	const [allUnits, allLeases] = await Promise.all([
		listUnits(locals.db, accountId, item.propertyId),
		listLeases(locals.db, accountId)
	]);
	const circle = item.billingCircleId
		? await getCircle(locals.db, accountId, item.billingCircleId)
		: undefined;
	const units = circle ? allUnits.filter((unit) => circle.unitIds.includes(unit.id)) : allUnits;
	const period = { start: item.periodStart, end: item.periodEnd };
	return units.map((unit) => {
		const leases = allLeases
			.filter(
				(lease) =>
					lease.unitId === unit.id || lease.extraUnits.some((extra) => extra.id === unit.id)
			)
			.flatMap((lease) => {
				const range = overlap(period, {
					start: lease.startDate,
					end: lease.endDate ?? '9999-12-31'
				});
				return range ? [{ lease, range }] : [];
			})
			.sort((a, b) => a.range.start.localeCompare(b.range.start));
		const whole =
			leases.length === 1 &&
			leases[0].range.start === period.start &&
			leases[0].range.end === period.end;
		return {
			...unit,
			leases: whole
				? []
				: leases.map(({ lease, range }) => ({
						id: lease.id,
						tenants: leaseTenantName(lease.tenants),
						start: range.start,
						end: range.end
					}))
		};
	});
}

const documentErrors: DocumentError[] = ['too-large', 'empty', 'unknown-link', 'quota'];

export const load: PageServerLoad = async ({ locals, params, url }) => {
	const accountId = requireAccount(locals);
	await ensureDefaults(locals.db, accountId);
	const item = await itemOf(locals, params.id);
	const [properties, categories, keys, circles, history, payments, candidates, bankAccounts] =
		await Promise.all([
			listProperties(locals.db, accountId, { archived: true }),
			listCategories(locals.db, accountId),
			listKeys(locals.db, accountId),
			listCircles(locals.db, accountId),
			costItemHistory(locals.db, accountId),
			costItemPayments(locals.db, accountId, item),
			paymentCandidates(locals.db, accountId, item),
			listBankAccounts(locals.db, accountId)
		]);
	const direct = item.keyKind === 'direct';
	const units = direct ? await splitUnits(locals, item) : [];
	const unitAmounts = direct ? await listUnitAmounts(locals.db, accountId, item.id) : [];
	// Set by a save whose receipt file was refused (see itemPage).
	const receiptError = documentErrors.find(
		(reason) => reason === url.searchParams.get('receiptError')
	);
	return {
		item,
		source:
			item.associationTotal !== null
				? await itemSource(locals.db, accountId, item.propertyId, item.id)
				: undefined,
		properties,
		categories,
		keys,
		circles,
		history,
		units,
		unitAmounts,
		payments,
		candidates,
		// With an imported bank account a payment is best linked from its transaction.
		hasBankAccount: bankAccounts.length > 0,
		receiptError: receiptError && documentErrorMessage(receiptError)
	};
};

export const actions: Actions = {
	update: async ({ request, locals, params }) => {
		const accountId = requireAccount(locals);
		await itemOf(locals, params.id);
		const parsed = await parseCostItemForm(locals.db, accountId, await request.formData());
		if (!parsed.ok) return fail(400, { form: 'item' as const, ...parsed.failure });
		const { input, receipt, values } = parsed.parsed;
		const context = auditContext(locals);
		const updated = await updateCostItem(locals.db, context, params.id, input);
		if (!updated.ok) {
			if (updated.reason === 'missing') error(404, costItemMessages.missing);
			return fail(400, { form: 'item' as const, ...costItemFailure(updated.reason, values) });
		}
		const receiptError = receipt
			? await storeReceipt(locals.db, context, params.id, input.propertyId, receipt)
			: undefined;
		redirect(303, itemPage(params.id, receiptError));
	},
	amounts: async ({ request, locals, params }) => {
		const item = await itemOf(locals, params.id);
		if (item.keyKind !== 'direct') {
			return fail(400, {
				form: 'amounts' as const,
				refused: 'Beträge je Einheit gibt es nur bei einem Schlüssel „Beträge je Einheit“.'
			});
		}
		const units = await splitUnits(locals, item);
		const result = parseUnitAmounts(
			await request.formData(),
			units.map((unit) => ({ unitId: unit.id, leaseIds: unit.leases.map((lease) => lease.id) }))
		);
		if (!result.ok) {
			return fail(400, {
				form: 'amounts' as const,
				amountErrors: result.errors,
				amountValues: result.values
			});
		}
		const outcome = await replaceUnitAmounts(
			locals.db,
			auditContext(locals),
			item.id,
			result.data.amounts
		);
		if (outcome !== 'updated') {
			return fail(400, {
				form: 'amounts' as const,
				refused: 'Die Beträge konnten nicht gespeichert werden.'
			});
		}
		return { form: 'amounts' as const, saved: true };
	},
	pay: async ({ request, locals, params }) => {
		const item = await itemOf(locals, params.id);
		const result = parseCostItemPayment(await request.formData());
		if (!result.ok) {
			return fail(400, { form: 'pay' as const, errors: result.errors, values: result.values });
		}
		const recorded = await recordPayment(locals.db, auditContext(locals), item.id, result.data);
		if (!recorded.ok) error(404, costItemMessages.missing);
		redirect(303, itemPage(item.id));
	},
	link: async ({ request, locals, params }) => {
		const item = await itemOf(locals, params.id);
		const result = parsePaymentLinks(await request.formData());
		if (!result.ok) return fail(400, { form: 'link' as const, refused: result.errors.expenseIds });
		const outcome = await linkPayments(
			locals.db,
			auditContext(locals),
			item.id,
			result.data.expenseIds
		);
		if (outcome === 'missing') error(404, costItemMessages.missing);
		if (outcome !== 'linked') {
			return fail(400, {
				form: 'link' as const,
				refused: 'Eine der Zahlungen gehört nicht zu diesem Objekt oder schon zu einem Beleg.'
			});
		}
		redirect(303, itemPage(item.id));
	},
	unlink: async ({ request, locals, params }) => {
		const item = await itemOf(locals, params.id);
		const expenseId = String((await request.formData()).get('expenseId') ?? '');
		if ((await unlinkPayment(locals.db, auditContext(locals), item.id, expenseId)) !== 'unlinked') {
			error(404, 'Diese Zahlung gehört nicht zum Beleg.');
		}
		redirect(303, itemPage(item.id));
	},
	upload: async ({ request, locals, params }) => {
		const item = await itemOf(locals, params.id);
		const result = parseReceipt(await request.formData());
		if (!result.ok) return fail(400, { form: 'upload' as const, errors: result.errors });
		const receiptError = await storeReceipt(
			locals.db,
			auditContext(locals),
			item.id,
			item.propertyId,
			result.data.receipt
		);
		if (receiptError) {
			return fail(400, {
				form: 'upload' as const,
				errors: { receipt: documentErrorMessage(receiptError) }
			});
		}
		redirect(303, itemPage(item.id));
	},
	deleteReceipt: async ({ request, locals, params }) => {
		const item = await itemOf(locals, params.id);
		const documentId = (await request.formData()).get('documentId');
		const receipt = item.receipts.find((candidate) => candidate.id === documentId);
		if (!receipt || !(await deleteDocument(locals.db, auditContext(locals), receipt.id))) {
			error(404, 'Diese Datei gibt es nicht.');
		}
		redirect(303, itemPage(item.id));
	},
	delete: async ({ locals, params }) => {
		const item = await itemOf(locals, params.id);
		await deleteCostItem(locals.db, auditContext(locals), item.id);
		const query = new URLSearchParams({
			property: item.propertyId,
			year: String(yearOf(item.periodStart))
		});
		redirect(303, `/betriebskosten/belege?${query}`);
	}
};
