import { and, eq, isNull, sql } from 'drizzle-orm';
import { error, fail, redirect } from '@sveltejs/kit';
import {
	allocationOf,
	assignmentKey,
	readPolicy,
	regionsFrom,
	normalize
} from '#lib/domain/receipt-rules.ts';
import { sha256Hex } from '#lib/encoding.ts';
import { auditEntry } from '#lib/server/audit.ts';
import { documents, receiptAssignments } from '#lib/server/db/schema.ts';
import { getCostItem, listCategories, listCircles, listKeys } from '#lib/server/operating-costs.ts';
import { listProperties } from '#lib/server/properties.ts';
import { auditContext, requireAccount } from '#lib/server/session.ts';
import { addDays, addMonths } from '#lib/dates.ts';
import { activeRules } from '../suggest.server';
import {
	allocationError,
	allocationFrom,
	applySelected,
	assignments,
	changeAssignment,
	commitChanges,
	guard,
	outdated,
	preview
} from '../assignments.server';
import type { Actions, PageServerLoad } from './$types';

const path = '/betriebskosten/belege/eingang/regeln';
type Auto = Awaited<ReturnType<typeof activeRules>>[number];
const version = (r: Auto) => sha256Hex(JSON.stringify([r.id, r.identity, r.policy, r.item.id]));
async function automatic(r: Auto) {
	const { item: i, policy } = r;
	const next = addDays(i.periodEnd, 1);
	const length = [1, 3, 12].find((n) => addMonths(i.periodStart, n) === next);
	return {
		id: r.id,
		revision: await version(r),
		supplier: i.supplier ?? '',
		description: i.description,
		propertyId: i.propertyId,
		amount: i.amount,
		itemId: i.id,
		next,
		end: length ? addDays(addMonths(next, length), -1) : '',
		paused: readPolicy(policy)?.paused ?? false,
		...(readPolicy(policy)?.allocation ?? allocationOf(i))
	};
}
export const load = (async ({ locals, url }) => {
	const accountId = requireAccount(locals);
	const { db } = locals;
	const itemId = url.searchParams.get('beleg');
	const [properties, categories, keys, circles, saved, active, item] = await Promise.all([
		listProperties(db, accountId),
		listCategories(db, accountId),
		listKeys(db, accountId),
		listCircles(db, accountId),
		assignments(db, accountId),
		activeRules(db, accountId),
		itemId ? getCostItem(db, accountId, itemId) : undefined
	]);
	const autos = await Promise.all(active.map(automatic));
	const auto = autos.find((r) => r.id === url.searchParams.get('xml'));
	const existing = item
		? saved.find(
				(r) =>
					r.propertyId === item.propertyId &&
					r.match === assignmentKey(item.supplier ?? '', item.description)
			)
		: saved.find((r) => r.id === url.searchParams.get('regel'));
	if (
		(itemId && !item) ||
		(url.searchParams.has('xml') && !auto) ||
		(url.searchParams.has('regel') && !existing)
	)
		error(404, 'Die Regel oder der Beleg wurde geändert.');
	const suggestion =
		item && !existing
			? {
					id: '',
					revision: '',
					supplier: item.supplier ?? '',
					description: item.description,
					propertyId: item.propertyId,
					...allocationOf(item),
					regions: null,
					paused: false
				}
			: undefined;
	const selected = auto ?? existing ?? suggestion;
	const past = selected && selected.supplier ? await preview(db, { ...selected, accountId }) : [];
	return {
		properties,
		categories,
		keys,
		circles,
		autos,
		saved,
		selected,
		auto,
		regions: regionsFrom(existing?.regions ?? null),
		spelling: existing?.recognizedSupplier
			? [existing.recognizedSupplier, existing.recognizedDescription].filter(Boolean).join(' · ')
			: null,
		past: past
			.filter((row) => !auto || auto.amount === row.item.amount)
			.map(({ item: i, token, blocked }) => ({
				id: i.id,
				amount: i.amount,
				description: i.description,
				start: i.periodStart,
				end: i.periodEnd,
				token,
				blocked,
				...allocationOf(i)
			}))
	};
}) satisfies PageServerLoad;

export const actions: Actions = {
	change: async ({ locals, request }) => {
		const ctx = auditContext(locals);
		const { accountId } = ctx;
		const { db } = locals;
		const form = await request.formData();
		const id = String(form.get('id') ?? '');
		const revision = form.get('revision');
		const action = String(form.get('decision'));
		const refuse = (message = outdated) => fail(400, { error: message });
		if (form.has('automatic')) {
			const r = (await activeRules(db, accountId)).find((r) => r.id === id);
			if (
				!r ||
				revision !== (await version(r)) ||
				!['save', 'pause', 'resume', 'delete'].includes(action)
			)
				return refuse();
			const before = await automatic(r);
			const allocation = action === 'save' ? allocationFrom(form) : allocationOf(before);
			if (action === 'save' || action === 'resume') {
				const problem = await allocationError(db, accountId, r.item.propertyId, allocation, true);
				if (problem) return refuse(problem);
			}
			const paused = action === 'pause' || (action === 'save' && before.paused);
			const where = and(
				eq(documents.id, id),
				eq(documents.accountId, accountId),
				eq(documents.receiptRule, r.identity!),
				r.policy ? eq(documents.receiptPolicy, r.policy) : isNull(documents.receiptPolicy)
			);
			const change =
				action === 'delete'
					? { receiptRule: null, receiptPolicy: null }
					: { receiptPolicy: JSON.stringify({ paused, allocation }) };
			const verb =
				action === 'delete'
					? 'gelöscht'
					: paused
						? 'pausiert'
						: action === 'resume'
							? 'aktiviert'
							: 'angepasst';
			const problem = await commitChanges(db, [
				auditEntry(
					db,
					ctx,
					'document',
					guard(id, sql`exists(select 1 from ${documents} where ${where})`),
					'update',
					`Folgeregel für ${before.supplier} ${verb}`
				),
				db.update(documents).set(change).where(where)
			]);
			if (problem) return refuse(problem);
		} else if (!id && action === 'save') {
			const a = allocationFrom(form);
			const propertyId = String(form.get('propertyId') ?? '');
			const supplier = String(form.get('supplier') ?? '').trim();
			const description = String(form.get('description') ?? '').trim();
			if (!normalize(supplier) || supplier.length > 200 || description.length > 200)
				return refuse('Bitte prüfe Lieferant und Beschreibung.');
			const issue = await allocationError(db, accountId, propertyId, a, false);
			if (issue) return refuse(issue);
			const newId = crypto.randomUUID();
			const problem = await commitChanges(db, [
				db.insert(receiptAssignments).values({
					...a,
					supplier,
					description,
					match: assignmentKey(supplier, description),
					propertyId,
					id: newId,
					accountId,
					revision: crypto.randomUUID()
				}),
				auditEntry(db, ctx, 'property', propertyId, 'update', `Zuordnung für ${supplier} gemerkt`)
			]);
			if (problem) return refuse(problem);
			redirect(303, path + '?regel=' + newId);
		} else {
			const r = (await assignments(db, accountId)).find((r) => r.id === id);
			if (!r || r.revision !== revision) return refuse();
			if (action === 'apply') {
				const selected = form.getAll('selected').map(String);
				const problem = await applySelected(db, ctx, r, selected);
				return problem ? refuse(problem) : { notice: `${selected.length} Belege aktualisiert.` };
			}
			const problem = await changeAssignment(db, ctx, r, form);
			if (problem) return refuse(problem);
		}
		if (action === 'delete') redirect(303, path);
		return {
			notice:
				action === 'pause'
					? 'Regel pausiert.'
					: action === 'resume'
						? 'Regel aktiviert.'
						: 'Regel gespeichert.'
		};
	}
};
