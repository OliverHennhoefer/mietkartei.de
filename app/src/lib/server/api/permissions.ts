import { effectiveScope } from '../../api-scopes';
import type { ApiCaller } from '../api-keys';
import type { UserRole } from '../db/schema';
import type { Operation } from './operations';

// Only the named writes belong to a limited grant. New commands require a deliberate
// decision before they can be used by existing capture or finance integrations.
const limitedWrites = {
	capture: new Set([
		'create_task',
		'complete_task',
		'create_cost_item',
		'create_expense',
		'record_meter_reading',
		'upload_document',
		'upload_document_content'
	]),
	finance: new Set([
		'record_payment',
		'record_deposit_movement',
		'assign_bank_transaction',
		'assign_bank_transaction_as_expense',
		'assign_bank_transaction_as_other'
	])
};

/** Share account role checks across MCP, the REST index, chat and actual execution. */
export function permitsRole(role: UserRole | undefined, operation: Operation): boolean {
	if (operation.ownerOnly) return role === 'owner';
	if (operation.editorOnly) return role === 'owner' || role === 'manager';
	return true;
}

export function permits(caller: ApiCaller, operation: Operation): boolean {
	if (!permitsRole(caller.user.role, operation)) return false;
	if (operation.scope === 'read') return true;
	const scope = effectiveScope(caller.user.role, caller.scope);
	if (scope === operation.scope) return true;
	return (
		operation.scope === 'write' &&
		(scope === 'capture' || scope === 'finance') &&
		!operation.destructive &&
		limitedWrites[scope].has(operation.name)
	);
}
