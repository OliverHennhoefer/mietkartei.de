import { and, eq } from 'drizzle-orm';
import { parseAssignment, parseBankAccount, parseBankDetails } from '../../forms/bank';
import { type ParseResult } from '../../forms/fields';
import { formatCentsPlain } from '../../money';
import { createBankAccount, deleteBankAccount, updateBankDetails } from '../bank/accounts';
import { listBankImports } from '../bank/imports';
import { matchHandEntry } from '../bank/transactions';
import { bankConnections } from '../db/schema';
import { ApiError } from './errors';
import { schema, type InputObject } from './input';
import type { ApiContext, Operation } from './operations';
import { bankImportOperations } from './operations-bank-imports';

const bankId = {
	type: 'string',
	maxLength: 64,
	description: 'Bank account id from list_bank_accounts.'
} as const;
const ledgerNumber = {
	type: 'string',
	maxLength: 20,
	description: 'Bookkeeping number for DATEV, e.g. 1200.'
} as const;
const part = { type: 'integer', minimum: 1, maximum: 100_000_000_00 } as const;
export const leaseAssignmentFields = {
	rentPeriod: {
		type: 'string',
		description:
			'Incoming rent only. YYYY-MM for the designated month, fifo for oldest debt first. Omit to use the month named in the payment purpose.'
	},
	splitLeaseId: {
		type: 'string',
		description:
			'For rent or a rent refund only, a second distinct lease. Also pass amount and splitAmount.'
	},
	amount: {
		...part,
		description: 'For a split only, the first lease’s share in positive euro cents.'
	},
	splitAmount: {
		...part,
		description:
			'For a split only, the second lease’s share in positive euro cents. Both shares must total the absolute transaction amount.'
	}
} as const;

function invalid(message: string): never {
	throw new ApiError(400, 'invalid_input', message);
}

function validated<T, E>(result: ParseResult<T, E>): T {
	if (!result.ok) invalid(Object.values(result.errors).join(' '));
	return result.data;
}

/** Reuse the web form's rules for the sign, split total, lease ids and month. */
export function leaseAssignment(input: InputObject, amount: number) {
	const target = String(input.target ?? 'rent');
	if (input.rentPeriod && (target !== 'rent' || amount <= 0))
		invalid('Only incoming rent can designate a rent period.');
	if (!input.splitLeaseId && (input.amount || input.splitAmount))
		invalid('Only pass amounts with a second lease.');
	const form = new FormData();
	form.set('target', target);
	form.set('leaseId', String(input.leaseId));
	if (input.rentPeriod)
		form.set('rentPeriod', input.rentPeriod === 'fifo' ? '' : String(input.rentPeriod));
	if (input.splitLeaseId) {
		form.set('splitLeaseId', String(input.splitLeaseId));
		if (input.amount) form.set('amount', formatCentsPlain(Number(input.amount)));
		if (input.splitAmount) form.set('splitAmount', formatCentsPlain(Number(input.splitAmount)));
	}
	return validated(parseAssignment(form, amount));
}

function actor({ caller: { user } }: ApiContext) {
	return { accountId: user.accountId, userId: user.id };
}

async function requireManual(context: ApiContext, id: string) {
	const [connection] = await context.db
		.select({ id: bankConnections.bankAccountId })
		.from(bankConnections)
		.where(
			and(
				eq(bankConnections.accountId, context.caller.user.accountId),
				eq(bankConnections.bankAccountId, id)
			)
		);
	if (connection)
		throw new ApiError(409, 'connected', 'Manage an account with a bank connection in the app.');
}

const ownerOperations: Operation[] = [
	{
		name: 'create_bank_account',
		description:
			'Creates a manual bank account (Bankverbindung) for the owner. Does not connect to a bank. A missing BIC is looked up locally where available.',
		method: 'POST',
		path: '/bank-accounts',
		scope: 'write',
		readOnly: false,
		input: schema(
			{
				name: { type: 'string', maxLength: 100, description: 'Name in the app.' },
				holder: { type: 'string', maxLength: 100, description: 'Account holder (Kontoinhaber).' },
				iban: { type: 'string', description: 'IBAN of the bank account.' },
				bic: { type: 'string', maxLength: 11, description: 'Optional BIC.' },
				ledgerNumber
			},
			['name', 'holder', 'iban']
		),
		async run(context, input) {
			const form = new FormData();
			for (const [name, value] of Object.entries(input)) form.set(name, String(value));
			const created = await createBankAccount(
				context.db,
				actor(context),
				validated(parseBankAccount(form))
			);
			if (!created.ok)
				throw new ApiError(409, 'duplicate', 'A bank account with this IBAN already exists.');
			return { id: created.id };
		}
	},
	{
		name: 'update_bank_account',
		description:
			'Changes the beneficiary or DATEV number of a manual bank account (owner only). The IBAN stays fixed. Existing letters keep their payment details.',
		method: 'POST',
		path: '/bank-accounts/{id}',
		scope: 'write',
		readOnly: false,
		input: schema(
			{
				id: bankId,
				holder: {
					type: 'string',
					maxLength: 200,
					description: 'New account holder (Kontoinhaber).'
				},
				ledgerNumber,
				clearLedgerNumber: {
					type: 'boolean',
					description: 'Remove the bookkeeping number instead of setting one.'
				}
			},
			['id']
		),
		async run(context, input) {
			if (input.clearLedgerNumber && input.ledgerNumber)
				invalid('Choose between setting and clearing the ledger number.');
			if (!input.clearLedgerNumber && !input.ledgerNumber && !input.holder)
				invalid('Pass the field to change.');
			const id = String(input.id);
			await requireManual(context, id);
			const form = new FormData();
			if (input.holder) form.set('holder', String(input.holder));
			if (input.ledgerNumber) form.set('ledgerNumber', String(input.ledgerNumber));
			const details = validated(parseBankDetails(form));
			const changes =
				input.ledgerNumber || input.clearLedgerNumber ? details : { holder: details.holder };
			const updated = await updateBankDetails(context.db, actor(context), id, changes, {
				manualOnly: true
			});
			if (!updated) throw new ApiError(404, 'not_found', 'Bank account not found.');
			return { id, updated: true };
		}
	},
	{
		name: 'delete_bank_account',
		description:
			'Deletes a manual bank account, its imports and all open or ignored transactions (owner only). Refused for connected accounts and while linked to a property, lease or assigned transaction.',
		method: 'POST',
		path: '/bank-accounts/{id}/delete',
		scope: 'write',
		readOnly: false,
		destructive: true,
		input: schema(
			{
				id: bankId,
				confirm: {
					type: 'boolean',
					description:
						'True only after the owner explicitly agrees to delete the account and its imported transactions.'
				}
			},
			['id', 'confirm']
		),
		async run(context, input) {
			if (!input.confirm) invalid('Confirm deletion first.');
			const id = String(input.id);
			await requireManual(context, id);
			const outcome = await deleteBankAccount(context.db, actor(context), id, { manualOnly: true });
			if (outcome === 'missing') throw new ApiError(404, 'not_found', 'Bank account not found.');
			if (outcome === 'assigned')
				throw new ApiError(409, 'assigned', 'The bank account is assigned to a property or lease.');
			if (outcome === 'in-use')
				throw new ApiError(409, 'in_use', 'The bank account has assigned transactions.');
			return { id, deleted: true };
		}
	},
	{
		name: 'list_bank_imports',
		description:
			'Lists bank statement imports (Kontoauszüge), newest first, with file name and counts. Owner only. Advance offset by limit until a page is shorter.',
		method: 'GET',
		path: '/bank-imports',
		scope: 'read',
		readOnly: true,
		input: schema({
			bankAccountId: bankId,
			limit: {
				type: 'integer',
				minimum: 1,
				maximum: 200,
				description: 'Maximum entries, default 50.'
			},
			offset: { type: 'integer', minimum: 0, description: 'Entries to skip, default 0.' }
		}),
		run: ({ db, caller }, input) =>
			listBankImports(db, caller.user.accountId, {
				bankAccountId: input.bankAccountId as string | undefined,
				limit: Number(input.limit ?? 50),
				offset: Number(input.offset ?? 0)
			})
	},
	...bankImportOperations
];

function ownerOnly(operation: Operation): Operation {
	return {
		...operation,
		run(context, input) {
			if (context.caller.user.role !== 'owner')
				throw new ApiError(
					403,
					'forbidden',
					'Only the owner can manage bank accounts and imports.'
				);
			return operation.run(context, input);
		}
	};
}

export const bankOperations: Operation[] = [
	...ownerOperations.map(ownerOnly),
	{
		name: 'match_bank_transaction',
		description:
			'Links an open transaction to an existing manual expense of the same amount, avoiding a second booking. The expense takes the booking date and keeps its cost item and receipts. A year change resets its tax treatment.',
		method: 'POST',
		path: '/bank-transactions/{id}/match',
		scope: 'write',
		readOnly: false,
		destructive: true,
		input: schema(
			{
				id: { type: 'string', description: 'Open transaction from list_bank_transactions.' },
				expenseId: { type: 'string', description: 'Existing expense id from list_expenses.' }
			},
			['id', 'expenseId']
		),
		async run(context, input) {
			const id = String(input.id);
			const expenseId = String(input.expenseId);
			const outcome = await matchHandEntry(context.db, actor(context), id, expenseId);
			if (outcome === 'missing')
				throw new ApiError(404, 'not_found', 'Bank transaction not found.');
			if (outcome === 'not-open')
				throw new ApiError(409, 'not_open', 'The transaction is already assigned or ignored.');
			if (outcome === 'unknown-expense')
				throw new ApiError(404, 'not_found', 'Matching manual expense not found.');
			return { id, expenseId, status: 'matched' };
		}
	}
];
