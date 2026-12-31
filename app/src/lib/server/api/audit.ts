import type { ApiCaller } from '../api-keys';
import type { AuditContext } from '../audit';

/** Writes are audited as changes of the key's user. */
export function auditContextOf(caller: ApiCaller): AuditContext {
	return { accountId: caller.user.accountId, userId: caller.user.id };
}
