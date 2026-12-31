import { MIN_YEAR, MAX_YEAR } from '../../dates';
import { roomKeys } from '../../domain/room-allocation';
import { parseAssociationKey } from '../../forms/association-keys';
import { changeAssociationKey, listAssociationKeys } from '../association-keys';
import { getProperty, getUnit } from '../properties';
import { deleteRoomRule, roomLayouts, saveRoomRule } from '../room-plans';
import { deleteRoom } from '../rooms';
import { auditContextOf } from './audit';
import { ApiError } from './errors';
import { date, id, integer, number, oneOf, text } from './fields';
import { schema, type InputObject } from './input';
import type { ApiContext, Operation } from './operations';

function missing(): never {
	throw new ApiError(404, 'not_found', 'Property, unit or allocation rule not found.');
}
function invalid(message: string): never {
	throw new ApiError(400, 'invalid_input', message);
}
const unitId = id('unit');
const propertyId = id('condominium');
const keyId = id('association key version');
const validFrom = date(
	'First day of this rule. Saving for an existing date replaces that version.'
);
const percent = integer('Share in basis points. 10000 means 100%.', 0, 10000);

async function layout({ db, caller }: ApiContext, input: InputObject) {
	const { accountId } = caller.user;
	const unit = await getUnit(db, accountId, String(input.id));
	if (!unit) missing();
	return (await roomLayouts(db, accountId, unit.propertyId)).get(unit.id) ?? missing();
}
function formOf(input: InputObject) {
	const form = new FormData();
	for (const [key, value] of Object.entries(input))
		if (key !== 'id' && !Array.isArray(value)) form.set(key, String(value));
	return form;
}

export const allocationOperations: Operation[] = [
	{
		name: 'get_room_allocation',
		description:
			'Returns the rooms, dated plans and per-lease agreements of a shared apartment (WG). Fixed shares are in basis points.',
		path: '/units/{id}/room-allocation',
		method: 'GET',
		scope: 'read',
		readOnly: true,
		input: schema({ id: unitId }, ['id']),
		run: layout
	},
	{
		name: 'set_room_plan',
		description:
			'Sets the shared floor-area and cost allocation plan for a WG. Each fixed distribution must cover exactly the rooms active on validFrom.',
		path: '/units/{id}/room-plans',
		method: 'POST',
		scope: 'write',
		readOnly: false,
		destructive: true,
		input: schema(
			{
				id: unitId,
				validFrom,
				sharedKey: oneOf(roomKeys, 'Shared area allocation.'),
				costKey: oneOf(roomKeys, 'Default cost allocation.'),
				vacancyPersons: integer('People counted in a vacant room.', 1, 100),
				shares: {
					type: 'array',
					description: 'Fixed percentages only. Include all active rooms.',
					items: schema({ roomId: id('room'), basisPoints: percent }, ['roomId', 'basisPoints'])
				}
			},
			['id', 'validFrom', 'sharedKey', 'costKey', 'vacancyPersons']
		),
		async run(context, input) {
			const { rooms } = await layout(context, input);
			const day = String(input.validFrom);
			const fixed = input.sharedKey === 'fixed' || input.costKey === 'fixed';
			const active = new Set(
				rooms.filter((r) => r.startDate <= day && (!r.endDate || r.endDate >= day)).map((r) => r.id)
			);
			const form = formOf(input);
			form.set('rule', 'plan');
			for (const row of (input.shares ?? []) as InputObject[]) {
				if (!fixed || !active.delete(String(row.roomId)))
					invalid('Unexpected, inactive or duplicate room.');
				form.set('share-' + row.roomId, String(Number(row.basisPoints) / 100));
			}
			if (fixed && active.size) invalid('Provide a percentage for every active room.');
			const message = await saveRoomRule(
				context.db,
				auditContextOf(context.caller),
				String(input.id),
				form
			);
			if (message) invalid(message);
			return layout(context, input);
		}
	},
	{
		name: 'set_room_agreement',
		description:
			'Sets the dated cost rule for one room lease and allocable category. Replaces an agreement for the same date, lease and category.',
		path: '/units/{id}/room-agreements',
		method: 'POST',
		scope: 'write',
		readOnly: false,
		destructive: true,
		input: schema(
			{
				id: unitId,
				validFrom,
				leaseId: id('room lease'),
				categoryId: id('cost category'),
				billing: oneOf(['contract', 'flat', 'prepayment'], 'Billing mode.'),
				costKey: oneOf([...roomKeys, 'plan'], 'Allocation method.'),
				basisPoints: percent
			},
			['id', 'validFrom', 'leaseId', 'categoryId', 'billing', 'costKey']
		),
		async run(context, input) {
			await layout(context, input);
			const form = formOf(input);
			form.set('rule', 'agreement');
			if ((input.costKey === 'fixed') !== (input.basisPoints !== undefined))
				invalid('Set basisPoints only and always for the fixed method.');
			if (input.basisPoints !== undefined)
				form.set('share', String(Number(input.basisPoints) / 100));
			const message = await saveRoomRule(
				context.db,
				auditContextOf(context.caller),
				String(input.id),
				form
			);
			if (message) invalid(message);
			return layout(context, input);
		}
	},
	{
		name: 'delete_room_rule',
		description:
			'Removes one room allocation plan or agreement. Earlier versions may become applicable.',
		path: '/units/{id}/room-rules/{ruleId}/delete',
		method: 'POST',
		scope: 'write',
		readOnly: false,
		destructive: true,
		input: schema(
			{
				id: unitId,
				ruleId: id('room plan or agreement'),
				rule: oneOf(['plan', 'agreement'], 'Type of record.')
			},
			['id', 'ruleId', 'rule']
		),
		async run(context, input) {
			await layout(context, input);
			const form = formOf(input);
			form.set('id', String(input.ruleId));
			const message = await deleteRoomRule(
				context.db,
				auditContextOf(context.caller),
				String(input.id),
				form
			);
			if (message) invalid(message);
			return { ok: true, id: input.ruleId };
		}
	},
	{
		name: 'delete_room',
		description: 'Deletes an unused WG room. Existing leases prevent deletion.',
		path: '/units/{id}/rooms/{roomId}/delete',
		method: 'POST',
		scope: 'write',
		readOnly: false,
		destructive: true,
		input: schema({ id: unitId, roomId: id('room') }, ['id', 'roomId']),
		async run({ db, caller }, input) {
			const result = await deleteRoom(
				db,
				auditContextOf(caller),
				String(input.id),
				String(input.roomId)
			);
			if (!result.ok) invalid(result.message);
			return { ok: true, id: input.roomId };
		}
	},
	{
		name: 'list_association_keys',
		description: 'Returns the dated WEG allocation keys (Hausgeld) of a condominium.',
		path: '/properties/{id}/association-keys',
		method: 'GET',
		scope: 'read',
		readOnly: true,
		input: schema({ id: propertyId }, ['id']),
		async run({ db, caller }, input) {
			const id = String(input.id);
			const { accountId } = caller.user;
			if ((await getProperty(db, accountId, id))?.kind !== 'condominium') missing();
			return listAssociationKeys(db, accountId, id);
		}
	},
	{
		name: 'save_association_key',
		description:
			'Adds a dated WEG allocation key or replaces the full version identified by keyId. Read list_association_keys first. Existing receipts are unchanged.',
		path: '/properties/{id}/association-keys',
		method: 'POST',
		scope: 'write',
		readOnly: false,
		destructive: true,
		input: schema(
			{
				id: propertyId,
				keyId,
				name: text('WEG key name.', 50),
				fromYear: integer('First year.', MIN_YEAR, MAX_YEAR),
				share: number('Share of this condominium.', 0),
				total: number('Total for the association.', 0)
			},
			['id', 'name', 'fromYear', 'share', 'total']
		),
		async run({ db, caller }, input) {
			const form = formOf(input);
			for (const key of ['share', 'total']) form.set(key, String(input[key]).replace('.', ','));
			const parsed = parseAssociationKey(form);
			if (!parsed.ok) invalid(Object.values(parsed.errors).join(' '));
			const propertyId = String(input.id);
			const result = await changeAssociationKey(
				db,
				auditContextOf(caller),
				propertyId,
				input.keyId
					? { action: 'update', id: String(input.keyId), input: parsed.data }
					: { action: 'create', input: parsed.data }
			);
			if (result === 'missing') missing();
			if (result === 'conflict')
				throw new ApiError(409, 'conflict', 'A key with this name exists for that year.');
			return listAssociationKeys(db, caller.user.accountId, propertyId);
		}
	},
	{
		name: 'delete_association_key',
		description: 'Deletes one WEG key version without altering recorded receipts.',
		path: '/properties/{id}/association-keys/{keyId}/delete',
		method: 'POST',
		scope: 'write',
		readOnly: false,
		destructive: true,
		input: schema({ id: propertyId, keyId }, ['id', 'keyId']),
		async run({ db, caller }, input) {
			const result = await changeAssociationKey(db, auditContextOf(caller), String(input.id), {
				action: 'delete',
				id: String(input.keyId)
			});
			if (result !== 'saved') missing();
			return { ok: true, id: input.keyId };
		}
	}
];
