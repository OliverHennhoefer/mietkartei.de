import {
	heatSources,
	heatingRoles,
	type FuelStock,
	type HeatingSystem
} from '../../domain/heating';
import { evidenceIndices, evidenceLabels, type EvidenceMethod } from '../../domain/room-evidence';
import { formatCentsPlain, parseCents } from '../../money';
import {
	allocationVersion,
	draftVersion,
	getStatement,
	heatingDraft,
	saveHeating,
	saveRoomEvidence
} from '../statements';
import { auditContextOf } from './audit';
import { ApiError } from './errors';
import { cents, date, id, integer, number, oneOf, text } from './fields';
import { schema, type InputObject } from './input';
import type { ApiContext, Operation } from './operations';

function missing(): never {
	throw new ApiError(404, 'not_found', 'Statement draft not found.');
}
function refused(message: string): never {
	throw new ApiError(400, 'invalid_input', message);
}
const draftId = id('statement draft');
const quantity = text(
	'Quantity in the same unit as the statement editor. Use a comma for decimals, no thousands separators.',
	40
);
const systemFields = schema(
	{
		name: text('Name of the heating system.', 300),
		circleId: id('billing circle, omitted for the entire property'),
		source: oneOf(Object.keys(heatSources), 'Type of heating system.'),
		heatKey: id('space heating allocation key'),
		waterKey: id('hot water allocation key'),
		totalKwh: quantity,
		method: oneOf(
			['none', 'meter', 'volume', 'area'],
			'How to determine energy used for hot water.'
		),
		meterId: id('hot water heat meter'),
		waterKwh: quantity,
		volume: quantity,
		temperature: quantity,
		reason: text('Explanation for an alternative calculation.', 300),
		heatingValue: quantity,
		closing: quantity,
		opening: {
			type: 'array',
			description: 'Opening fuel stock in FIFO order. Monetary amounts in cents.',
			items: schema(
				{
					quantity,
					cost: cents('Cost in cents.'),
					co2Kg: quantity,
					co2Cost: cents('CO₂ cost in cents.')
				},
				['quantity', 'cost']
			)
		},
		bills: {
			type: 'array',
			description: 'Each allocated receipt and its use.',
			items: schema(
				{
					itemId: id('cost item'),
					role: oneOf(Object.keys(heatingRoles), 'How the bill is used.'),
					date: date('Delivery date for stored fuel.'),
					quantity,
					electricityKwh: quantity,
					powerKwh: quantity,
					powerMeterId: id('meter for boiler electricity')
				},
				['itemId', 'role']
			)
		}
	},
	['name', 'source', 'method', 'bills']
);

// The existing heating service stores editor strings. Only the API represents money in cents.
function stockForApi(lot: FuelStock) {
	return { ...lot, cost: parseCents(lot.cost), co2Cost: parseCents(lot.co2Cost) };
}
function systemForApi(system: HeatingSystem) {
	return { ...system, opening: system.opening.map(stockForApi) };
}
function systemForEditor(system: InputObject) {
	return {
		circleId: '',
		heatKey: '',
		waterKey: '',
		totalKwh: '',
		meterId: '',
		waterKwh: '',
		volume: '',
		temperature: '',
		reason: '',
		heatingValue: '',
		closing: '',
		...system,
		opening: ((system.opening ?? []) as InputObject[]).map((lot) => ({
			co2Kg: '',
			...lot,
			cost: formatCentsPlain(Number(lot.cost)),
			co2Cost: lot.co2Cost === undefined ? '' : formatCentsPlain(Number(lot.co2Cost))
		})),
		bills: (system.bills as InputObject[]).map((bill) => ({ date: '', quantity: '', ...bill }))
	};
}

export function reviewedAllocation(input: InputObject) {
	if (!input.allocationVersion && !input.allocationConfirmed) return {};
	if (!input.allocationConfirmed || !input.allocationVersion || !input.recipientVersion)
		refused('Review and explicitly confirm both the allocation and recipients.');
	return { allocationVersion: String(input.allocationVersion) };
}

async function roomReview({ db, caller }: ApiContext, id: string) {
	// Include bank links in the revision just as approval does. Only the digest leaves the service.
	const view = await getStatement(db, caller.user.accountId, id, { bankLinks: true });
	if (!view || view.statement.status !== 'draft') missing();
	return {
		previous: view.statement.roomEvidence,
		heatingVersion: await draftVersion(view.statement.heating),
		recipientVersion: view.recipientVersion,
		allocationVersion: await allocationVersion(view.statement, view.recipientVersion, view.result),
		reviews: (view.result.property.roomReviews ?? []).map((review) => ({
			...review,
			indices: Object.fromEntries(
				review.methods.map((method) => [method, evidenceIndices(review, method)])
			)
		}))
	};
}

export const statementInputOperations: Operation[] = [
	{
		name: 'get_statement_heating',
		editorOnly: true,
		description:
			'Returns the draft heating systems, eligible receipts, meters, keys and optional systems carried over from last year. Stock costs in cents. Review before replacing the systems.',
		path: '/statements/{id}/heating',
		method: 'GET',
		scope: 'read',
		readOnly: true,
		input: schema({ id: draftId }, ['id']),
		async run({ db, caller }, input) {
			const draft = await heatingDraft(db, caller.user.accountId, String(input.id));
			if (!draft) missing();
			return {
				...draft,
				previous: await draftVersion(draft.previous),
				stocks: draft.stocks.map((stock) => ({
					...stock,
					closing: stock.closing.map(stockForApi)
				})),
				systems: draft.systems.map(systemForApi),
				carriedSystems: draft.carriedSystems.map(systemForApi)
			};
		}
	},
	{
		name: 'set_statement_heating',
		description:
			'Replaces ALL heating systems of a draft. Use previous from get_statement_heating, omit when null. An empty list clears the systems. Reread the draft before approval.',
		path: '/statements/{id}/heating',
		method: 'POST',
		scope: 'write',
		readOnly: false,
		destructive: true,
		input: schema(
			{
				id: draftId,
				previous: text('Copy previous from get_statement_heating unchanged. Omit if null.', 64),
				systems: {
					type: 'array',
					description: 'Complete set of systems.',
					items: systemFields,
					maxItems: 50
				}
			},
			['id', 'systems']
		),
		async run({ db, caller }, input) {
			const systems = (input.systems as InputObject[]).map(systemForEditor);
			const result = await saveHeating(
				db,
				auditContextOf(caller),
				String(input.id),
				JSON.stringify(systems),
				{ version: (input.previous as string | undefined) ?? null }
			);
			if (!result.ok) refused(result.message);
			return { ok: true, id: input.id };
		}
	},
	{
		name: 'get_statement_allocation_review',
		description:
			'Reviews room-level costs of a draft. For heating settings read get_statement_heating and check that previous matches heatingVersion. Use allocationVersion to confirm them before approval. indices lists the required row indexes per method including vacancy. Amounts in cents.',
		path: '/statements/{id}/room-evidence',
		method: 'GET',
		scope: 'read',
		readOnly: true,
		input: schema({ id: draftId }, ['id']),
		async run(context, input) {
			const review = await roomReview(context, String(input.id));
			return { ...review, previous: await draftVersion(review.previous) };
		}
	},
	{
		name: 'set_statement_room_evidence',
		description:
			'Replaces evidence for exactly one room-cost review. Read get_statement_allocation_review first. Copy previous, key and basis, and supply a value for every listed index for the chosen method.',
		path: '/statements/{id}/room-evidence',
		method: 'POST',
		scope: 'write',
		readOnly: false,
		destructive: true,
		input: schema(
			{
				id: draftId,
				previous: text(
					'Copy previous from get_statement_allocation_review unchanged. Omit if null.',
					64
				),
				key: text('Review key.', 1000),
				basis: text('Review basis.', 100000),
				note: text(
					'Document the calculation, change of occupants or grounds for an exception.',
					1000
				),
				method: oneOf(
					Object.keys(evidenceLabels),
					'Choose one of the methods listed for this review.'
				),
				values: {
					type: 'array',
					description:
						'For readings use measured quantities, otherwise integer cents. Empty if no indices are required.',
					items: schema(
						{ index: integer('Row index.', 0), value: number('Reading or amount in cents.') },
						['index', 'value']
					)
				}
			},
			['id', 'key', 'basis', 'note', 'method', 'values']
		),
		async run(context, input) {
			const id = String(input.id);
			const { reviews, previous } = await roomReview(context, id);
			if ((input.previous ?? null) !== (await draftVersion(previous)))
				refused('The room evidence has changed. Read get_statement_allocation_review again.');
			const review = reviews.find((r) => r.key === input.key);
			const method = input.method as EvidenceMethod;
			if (!review || !review.methods.includes(method))
				refused('Choose an available review and method.');
			const required = new Set(review.indices[method]);
			const form = new FormData();
			form.set('previous', previous ?? '');
			for (const key of ['key', 'basis', 'note', 'method']) form.set(key, String(input[key]));
			for (const row of input.values as InputObject[]) {
				if (!required.delete(Number(row.index))) refused('Unexpected or duplicate row index.');
				const value = Number(row.value);
				if (method !== 'readings' && !Number.isSafeInteger(value))
					refused('Amounts must be integer cents.');
				form.set(
					'value-' + row.index,
					method === 'readings' ? String(value) : formatCentsPlain(value)
				);
			}
			if (required.size) refused('Missing row value.');
			const result = await saveRoomEvidence(context.db, auditContextOf(context.caller), id, form);
			if (!result.ok) refused(result.message);
			return { ok: true, id };
		}
	}
];
