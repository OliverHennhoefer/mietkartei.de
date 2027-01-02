import { and, eq } from 'drizzle-orm';
import { parseAssignment, parseBankAccount, parseBankDetails } from '../../forms/bank';
import { type ParseResult } from '../../forms/fields';
import { formatCentsPlain } from '../../money';
import { createBankAccount, deleteBankAccount, updateBankDetails } from '../bank/accounts';
import { listBankImports } from '../bank/imports';
import { assignRentAccount, rentAccounts, resolveRentAccount } from '../bank/rent-account';
import { matchHandEntry } from '../bank/transactions';
import { bankConnections } from '../db/schema';
import { getLease } from '../leases';
import { getProperty } from '../properties';
import { ApiError } from './errors';
import { flag, id } from './fields';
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

/** Letters use the main property of a lease. A lease override wins, then the
 * property's selection, then the only bank account if there is exactly one. */
async function rentSelection({ db, caller }: ApiContext, entity: 'property' | 'lease', id: string) {
	const { accountId } = caller.user;
	const lease = entity === 'lease' ? await getLease(db, accountId, id) : null;
	const property = entity === 'property' ? await getProperty(db, accountId, id) : lease?.property;
	if (!property) throw new ApiError(404, 'not_found', 'Property or lease not found.');
	const banks = await rentAccounts(db, accountId);
	const { paymentSource, recipient } = resolveRentAccount(
		banks,
		property,
		lease ?? { rentBankAccountId: null }
	);
	return {
		id,
		propertyId: property.id,
		selectedBankAccountId: (lease ?? property).rentBankAccountId,
		propertyBankAccountId: property.rentBankAccountId,
		effectiveBankAccountId: paymentSource.bankId ?? null,
		effectiveBankAccountName: banks.find((bank) => bank.id === paymentSource.bankId)?.name ?? null,
		paymentSource,
		recipient
	};
}

function rentAccountOperations(entity: 'property' | 'lease'): Operation[] {
	const path =
		entity === 'property' ? '/properties/{id}/rent-account' : '/leases/{id}/rent-account';
	const target = { id: id(entity) };
	const fallback =
		entity === 'property'
			? 'Clearing uses the only account if there is exactly one. Lease overrides stay in effect.'
			: 'Clearing restores the main property’s selection, or the only account if there is exactly one.';
	return [
		{
			name: `get_${entity}_rent_account`,
			description: `Returns the selected and effective rent account (Mietkonto für Überweisungen) of the ${entity} for new letters and GiroCodes. A missing holder leaves the recipient empty. ${fallback}`,
			method: 'GET',
			path,
			scope: 'read',
			readOnly: true,
			input: schema(target, ['id']),
			run: (context, input) => rentSelection(context, entity, String(input.id))
		},
		{
			name: `set_${entity}_rent_account`,
			description: `Changes the ${entity}’s rent payment destination for future letters and GiroCodes. Existing letters stay unchanged. Choose bankAccountId or clear=true. ${fallback}`,
			method: 'POST',
			path,
			scope: 'manage',
			readOnly: false,
			destructive: true,
			input: schema(
				{
					...target,
					bankAccountId: bankId,
					clear: flag('Remove this explicit selection.'),
					confirm: flag(
						'True only after the owner has confirmed the new payment destination or clearing it.'
					)
				},
				['id', 'confirm']
			),
			async run(context, input) {
				if (input.confirm !== true)
					throw new ApiError(
						400,
						'confirmation_required',
						'Confirm the rent account change with the owner first.'
					);
				if (Boolean(input.bankAccountId) === Boolean(input.clear))
					invalid('Pass either bankAccountId or clear=true.');
				const id = String(input.id);
				const bank = input.clear ? null : String(input.bankAccountId);
				if (!(await assignRentAccount(context.db, actor(context), entity, id, bank)))
					throw new ApiError(404, 'not_found', 'Property, lease or bank account not found.');
				return rentSelection(context, entity, id);
			}
		}
	];
}

const ownerOperations: Operation[] = [
	...rentAccountOperations('property'),
	...rentAccountOperations('lease'),
	{
		name: 'create_bank_account',
		description:
			'Creates a manual bank account (Bankverbindung) for the owner. Does not connect to a bank. A missing BIC is looked up locally where available.',
		method: 'POST',
		path: '/bank-accounts',
		scope: 'manage',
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
		scope: 'manage',
		readOnly: false,
		destructive: true,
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
		scope: 'manage',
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
	...bankImportOperations,
	{
		name: 'export_sepa_credit_transfers',
		description:
			'Generates an ISO 20022 pain.001.001.09 SEPA Credit Transfer (Überweisung) XML file for open payouts or explicit transfers. Owner export key required.',
		method: 'POST',
		path: '/bank/sepa/credit-transfers',
		scope: 'export',
		ownerOnly: true,
		readOnly: true,
		restOnly: true,
		input: schema(
			{
				bankAccountId: bankId,
				executionDate: { type: 'string', description: 'Execution date (YYYY-MM-DD).' },
				batchBooking: flag('Use batch booking (default true).'),
				transfers: {
					type: 'array',
					description: 'List of credit transfer items.',
					minItems: 1,
					items: schema(
						{
							endToEndId: {
								type: 'string',
								maxLength: 35,
								description: 'Optional EndToEndId reference.'
							},
							creditorName: {
								type: 'string',
								maxLength: 70,
								description: 'Recipient name.'
							},
							creditorIban: {
								type: 'string',
								maxLength: 42,
								description: 'Recipient IBAN.'
							},
							creditorBic: {
								type: 'string',
								maxLength: 11,
								description: 'Optional recipient BIC.'
							},
							amountCents: { ...part, description: 'Positive amount in euro cents.' },
							purpose: {
								type: 'string',
								maxLength: 140,
								description: 'Payment purpose / Verwendungszweck.'
							}
						},
						['creditorName', 'creditorIban', 'amountCents', 'purpose']
					)
				}
			},
			['bankAccountId', 'executionDate', 'transfers']
		),
		async run({ db, caller }, input) {
			const { exportCreditTransferXml, sepaXmlResponse } = await import('../bank/sepa');
			const transfers = input.transfers as {
				endToEndId?: string;
				creditorName: string;
				creditorIban: string;
				creditorBic?: string;
				amountCents: number;
				purpose: string;
			}[];
			const result = await exportCreditTransferXml(db, caller.user.accountId, {
				bankAccountId: String(input.bankAccountId),
				executionDate: String(input.executionDate),
				batchBooking: input.batchBooking !== false,
				items: transfers
			});
			if (!result.ok) throw new ApiError(400, 'invalid_input', result.message);
			return sepaXmlResponse(result.xml, result.filename);
		}
	},
	{
		name: 'export_sepa_direct_debits',
		description:
			'Generates an ISO 20022 pain.008.001.08 SEPA CORE Direct Debit (Basis-Lastschrift) XML file for rent collection. Owner export key required.',
		method: 'POST',
		path: '/bank/sepa/direct-debits',
		scope: 'export',
		ownerOnly: true,
		readOnly: true,
		restOnly: true,
		input: schema(
			{
				bankAccountId: bankId,
				collectionDate: {
					type: 'string',
					format: 'date',
					description: 'Collection date (YYYY-MM-DD).'
				},
				creditorId: { type: 'string', description: 'SEPA Gläubiger-ID.' },
				sequenceType: {
					type: 'string',
					enum: ['RCUR', 'FRST', 'OOFF', 'FNAL'],
					description: 'SEPA sequence type.'
				},
				batchBooking: flag('Use batch booking (default true).'),
				debits: {
					type: 'array',
					description: 'List of direct debit items.',
					minItems: 1,
					items: schema(
						{
							endToEndId: {
								type: 'string',
								maxLength: 35,
								description: 'Optional EndToEndId reference.'
							},
							debtorName: {
								type: 'string',
								maxLength: 70,
								description: 'Tenant / debtor name.'
							},
							debtorIban: {
								type: 'string',
								maxLength: 42,
								description: 'Tenant / debtor IBAN.'
							},
							debtorBic: {
								type: 'string',
								maxLength: 11,
								description: 'Optional debtor BIC.'
							},
							amountCents: { ...part, description: 'Positive amount in euro cents.' },
							mandateId: {
								type: 'string',
								maxLength: 35,
								description: 'SEPA mandate reference (Mandatsreferenz).'
							},
							mandateSignedDate: {
								type: 'string',
								format: 'date',
								description: 'Mandate signature date (YYYY-MM-DD).'
							},
							purpose: {
								type: 'string',
								maxLength: 140,
								description: 'Payment purpose / Verwendungszweck.'
							}
						},
						['debtorName', 'debtorIban', 'amountCents', 'mandateId', 'mandateSignedDate', 'purpose']
					)
				}
			},
			['bankAccountId', 'collectionDate', 'creditorId', 'sequenceType', 'debits']
		),
		async run({ db, caller }, input) {
			const { exportDirectDebitXml, sepaXmlResponse } = await import('../bank/sepa');
			const debits = input.debits as {
				endToEndId?: string;
				debtorName: string;
				debtorIban: string;
				debtorBic?: string;
				amountCents: number;
				mandateId: string;
				mandateSignedDate: string;
				purpose: string;
			}[];
			const result = await exportDirectDebitXml(db, caller.user.accountId, {
				bankAccountId: String(input.bankAccountId),
				collectionDate: String(input.collectionDate),
				creditorId: String(input.creditorId),
				sequenceType: String(input.sequenceType) as 'RCUR' | 'FRST' | 'OOFF' | 'FNAL',
				batchBooking: input.batchBooking !== false,
				items: debits
			});
			if (!result.ok) throw new ApiError(400, 'invalid_input', result.message);
			return sepaXmlResponse(result.xml, result.filename);
		}
	}
];

export const bankOperations: Operation[] = [
	...ownerOperations.map((operation) => ({ ...operation, ownerOnly: true })),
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
