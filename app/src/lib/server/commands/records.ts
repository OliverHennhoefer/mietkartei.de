import { parseRule, type RuleFields } from '../../forms/bank';
import { parseContraAccount, type ContraAccountFields } from '../../forms/contra-accounts';
import { stringValues, type FieldErrors } from '../../forms/fields';
import { parseServiceProvider } from '../../forms/service-providers';
import type { AuditContext } from '../audit';
import {
	createContraAccount,
	deleteContraAccount,
	updateContraAccount,
	type ContraAccountRefusal
} from '../bank/contra-accounts';
import { confirmRule, createRule, deleteRule, updateRule, type RuleRefusal } from '../bank/rules';
import type { Database } from '../db';
import {
	createServiceProvider,
	deleteServiceProvider,
	updateServiceProvider
} from '../service-providers';

// Commands share validation, account checks and writes between web and agents. Only the web
// adapter needs rejected values. A successful write always identifies the affected record.
type Rejection =
	| { ok: false; missing: string }
	| { ok: false; errors: Record<string, string | undefined>; values: Record<string, string> };

export type RecordSuccess = { ok: true; id: string; created?: true | string; confirmed?: true };
export type RecordCommand = (
	db: Database,
	context: AuditContext,
	form: FormData
) => Promise<RecordSuccess | Rejection>;

function byId(
	change: (db: Database, context: AuditContext, id: string) => Promise<boolean>,
	missing: string
): RecordCommand {
	return async (db, context, form) => {
		const id = String(form.get('id') ?? '');
		return (await change(db, context, id)) ? { ok: true, id } : { ok: false, missing };
	};
}

const missingProvider = 'Diesen Dienstleister gibt es nicht.';
export const providers = {
	async create(db, context, form) {
		const parsed = parseServiceProvider(form);
		if (!parsed.ok) return parsed;
		const id = await createServiceProvider(db, context, parsed.data);
		return { ok: true, id, created: parsed.data.name };
	},
	async update(db, context, form) {
		const parsed = parseServiceProvider(form);
		if (!parsed.ok) return parsed;
		const id = String(form.get('id') ?? '');
		if (!(await updateServiceProvider(db, context, id, parsed.data))) {
			return { ok: false, missing: missingProvider };
		}
		return { ok: true, id };
	},
	delete: byId(deleteServiceProvider, missingProvider)
} satisfies Record<string, RecordCommand>;

const missingAccount = 'Dieses Gegenkonto gibt es nicht.';
const accountErrors: Record<ContraAccountRefusal, FieldErrors<ContraAccountFields>> = {
	'unknown-property': { propertyId: 'Dieses Objekt gibt es nicht.' },
	'duplicate-number': { number: 'Ein Gegenkonto mit dieser Nummer gibt es schon.' }
};

export const accounts = {
	async create(db, context, form) {
		const parsed = parseContraAccount(form);
		if (!parsed.ok) return parsed;
		const result = await createContraAccount(db, context, parsed.data);
		if (!result.ok) {
			return { ok: false, errors: accountErrors[result.reason], values: stringValues(form) };
		}
		return { ok: true, id: result.id, created: true };
	},
	async update(db, context, form) {
		const parsed = parseContraAccount(form);
		if (!parsed.ok) return parsed;
		const id = String(form.get('id') ?? '');
		const result = await updateContraAccount(db, context, id, parsed.data);
		if (!result.ok) {
			if (result.reason === 'missing') return { ok: false, missing: missingAccount };
			return { ok: false, errors: accountErrors[result.reason], values: stringValues(form) };
		}
		return { ok: true, id };
	},
	delete: byId(deleteContraAccount, missingAccount)
} satisfies Record<string, RecordCommand>;

const missingRule = 'Diese Zuordnungsregel gibt es nicht.';
const ruleErrors: Record<RuleRefusal, string> = {
	'unknown-lease': 'Diesen Mietvertrag gibt es nicht.',
	'unknown-contra-account': 'Dieses Gegenkonto gibt es nicht.',
	'rent-contra-account': 'Mieten und Kautionen ordnet eine Regel einem Mietvertrag zu.'
};

function refusedRule(form: FormData, reason: RuleRefusal) {
	const errors: FieldErrors<RuleFields> = { target: ruleErrors[reason] };
	return { ok: false as const, errors, values: stringValues(form) };
}

export const rules = {
	async create(db, context, form) {
		const parsed = parseRule(form);
		if (!parsed.ok) return parsed;
		const result = await createRule(db, context, parsed.data);
		if (!result.ok) return refusedRule(form, result.reason);
		return { ok: true, id: result.id, created: true };
	},
	async update(db, context, form) {
		const parsed = parseRule(form);
		if (!parsed.ok) return parsed;
		const id = String(form.get('id') ?? '');
		const result = await updateRule(db, context, id, parsed.data);
		if (!result.ok) {
			if (result.reason === 'missing') return { ok: false, missing: missingRule };
			return refusedRule(form, result.reason);
		}
		return { ok: true, id };
	},
	async confirm(db, context, form) {
		const id = String(form.get('id') ?? '');
		if (!(await confirmRule(db, context, id))) return { ok: false, missing: missingRule };
		return { ok: true, id, confirmed: true };
	},
	delete: byId(deleteRule, missingRule)
} satisfies Record<string, RecordCommand>;
