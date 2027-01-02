import {
	and,
	asc,
	count,
	desc,
	eq,
	gt,
	gte,
	inArray,
	isNotNull,
	isNull,
	lte,
	ne,
	notExists,
	sql
} from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import { formatDate } from '../../dates';
import type { PaymentPart } from '../../domain/contra-accounts';
import {
	rememberStep,
	suggestContraAccount,
	suggestLease,
	targetKey,
	type LeaseHints
} from '../../domain/bank-matching';
import { taxTreatmentOnEdit } from '../../domain/tax-allocation';
import type { AssignmentInput } from '../../forms/bank';
import type { OtherBookingInput } from '../../forms/contra-accounts';
import type { ExpenseAssignmentInput, ExpenseScope, ExpenseSplit } from '../../forms/expenses';
import { otherBookingKindLabels } from '../../labels';
import { formatCents } from '../../money';
import { auditEntry, type AuditContext } from '../audit';
import type { Database } from '../db';
import { chunk, rowsPerStatement, runBatch, selectInChunks } from '../db/batch';
import { deleteWithDependents } from '../db/dependents';
import {
	bankAccounts,
	bankTransactions,
	costItems,
	depositTransactions,
	expenses,
	leases,
	otherBookings,
	payments,
	properties,
	type BankTransactionStatus
} from '../db/schema';
import {
	expenseScopeValue,
	expenseSummary,
	knownServiceProvider,
	resolveScope,
	scopeLabels
} from '../expenses';
import { paymentEntry } from '../ledger';
import { leaseLabel, leasePlace, type LeaseSummary } from '../leases';
import {
	contraAccountLabel,
	depositContraAccount,
	getContraAccount,
	planPayments,
	type ContraAccount
} from './contra-accounts';
import { namedRentPeriod } from '../../domain/rent-period';
import { costItemSuggestions } from './cost-item-suggestions';
import { expenseAmount, handEntriesFor } from './hand-entries';
import { listRules, ruleEntry, unconfirmEntries } from './rules';
import { accountLimits, assertQuota, QUOTAS, usage } from '../quotas';

// Umsätze: the imported statement lines and their assignment to leases, as an expense or as an
// other booking (Kapitalertrag, Privat), each optionally on one of the landlord's Gegenkonten.
// `matched` means a payment, a deposit movement, an expense or an other booking references the
// transaction; undo deletes those and reopens it.

export type BankTransaction = typeof bankTransactions.$inferSelect;
type Expense = typeof expenses.$inferSelect;
export type TransactionRow = BankTransaction & { bankAccountName: string };

export type TransactionFilter = {
	status: BankTransactionStatus | 'all';
	bankAccountId?: string | null;
	/** Only this one transaction (the link from a payment or deposit movement), whatever its status. */
	transactionId?: string | null;
	/** Booked on or after this day. */
	from?: string | null;
	/** Booked on or before this day. */
	to?: string | null;
	/** How many rows the page shows at most; one more is fetched to know whether there are more. */
	limit?: number;
	/** How many rows of the order to skip, to page past the first. */
	offset?: number;
};

export const DEFAULT_LIMIT = 200;

/** Newest first; identical lines of one day in the order they stood in the file. */
export async function listTransactions(
	db: Database,
	accountId: string,
	filter: TransactionFilter
): Promise<{ rows: TransactionRow[]; more: boolean }> {
	const limit = filter.limit ?? DEFAULT_LIMIT;
	const rows = await db
		.select({ transaction: bankTransactions, bankAccountName: bankAccounts.name })
		.from(bankTransactions)
		.innerJoin(
			bankAccounts,
			and(
				eq(bankTransactions.bankAccountId, bankAccounts.id),
				eq(bankAccounts.accountId, accountId)
			)
		)
		.where(
			and(
				eq(bankTransactions.accountId, accountId),
				filter.status === 'all' ? undefined : eq(bankTransactions.status, filter.status),
				filter.bankAccountId ? eq(bankTransactions.bankAccountId, filter.bankAccountId) : undefined,
				filter.transactionId ? eq(bankTransactions.id, filter.transactionId) : undefined,
				filter.from ? gte(bankTransactions.bookingDate, filter.from) : undefined,
				filter.to ? lte(bankTransactions.bookingDate, filter.to) : undefined
			)
		)
		.orderBy(
			desc(bankTransactions.bookingDate),
			desc(bankTransactions.createdAt),
			asc(bankTransactions.occurrence),
			// Rows alike in all of the above keep one order, so an offset never skips or repeats one.
			asc(bankTransactions.id)
		)
		.limit(limit + 1)
		.offset(filter.offset ?? 0);
	return {
		rows: rows
			.slice(0, limit)
			.map((row) => ({ ...row.transaction, bankAccountName: row.bankAccountName })),
		more: rows.length > limit
	};
}

export async function countUnmatched(db: Database, accountId: string): Promise<number> {
	const [row] = await db
		.select({ value: count() })
		.from(bankTransactions)
		.where(
			and(eq(bankTransactions.accountId, accountId), eq(bankTransactions.status, 'unmatched'))
		);
	return row.value;
}

export async function getTransaction(
	db: Database,
	accountId: string,
	transactionId: string
): Promise<BankTransaction | undefined> {
	const [row] = await db
		.select()
		.from(bankTransactions)
		.where(and(eq(bankTransactions.accountId, accountId), eq(bankTransactions.id, transactionId)));
	return row;
}

type Booking = {
	id: string;
	amount: number;
	contraAccountId: string | null;
} & (
	| { kind: 'rent'; rentPeriod?: string; leaseId: string }
	| { kind: 'deposit'; leaseId: string }
	| {
			kind: 'expense';
			category: Expense['category'];
			scope: string;
			propertyId: string | null;
			unitId: string | null;
			costItemId: string | null;
			taskId: string | null;
			serviceProviderId: string | null;
			enteredByHand: boolean;
			description: string;
	  }
	| {
			kind: 'other';
			otherKind: OtherBooking['kind'];
			scope: string;
			propertyId: string | null;
			description: string;
	  }
);

export type Assignment = Booking & { bankTransactionId: string };

type OtherBooking = typeof otherBookings.$inferSelect;

/**
 * The payments, deposit movements, expenses and other bookings of the given transactions: four
 * queries per 90 ids and two for the labels, all side by side.
 */
export async function listAssignments(
	db: Database,
	accountId: string,
	transactionIds: readonly string[]
): Promise<Map<string, Assignment[]>> {
	if (!transactionIds.length) return new Map();
	const ids = [...new Set(transactionIds)];
	const [label, paymentRows, depositRows, expenseRows, otherRows] = await Promise.all([
		scopeLabels(db, accountId),
		selectInChunks(ids, (group) =>
			db
				.select({
					id: payments.id,
					rentPeriod: payments.rentPeriod,
					leaseId: payments.leaseId,
					amount: payments.amount,
					bankTransactionId: payments.bankTransactionId,
					contraAccountId: payments.contraAccountId
				})
				.from(payments)
				.where(and(eq(payments.accountId, accountId), inArray(payments.bankTransactionId, group)))
				.orderBy(asc(payments.createdAt), asc(sql`"payments"."rowid"`))
		),
		selectInChunks(ids, (group) =>
			db
				.select({
					id: depositTransactions.id,
					leaseId: depositTransactions.leaseId,
					amount: depositTransactions.amount,
					bankTransactionId: depositTransactions.bankTransactionId,
					contraAccountId: depositTransactions.contraAccountId
				})
				.from(depositTransactions)
				.where(
					and(
						eq(depositTransactions.accountId, accountId),
						inArray(depositTransactions.bankTransactionId, group)
					)
				)
				.orderBy(asc(depositTransactions.createdAt), asc(sql`"deposit_transactions"."rowid"`))
		),
		selectInChunks(ids, (group) =>
			db
				.select()
				.from(expenses)
				.where(and(eq(expenses.accountId, accountId), inArray(expenses.bankTransactionId, group)))
				.orderBy(asc(expenses.createdAt), asc(sql`"expenses"."rowid"`))
		),
		selectInChunks(ids, (group) =>
			db
				.select()
				.from(otherBookings)
				.where(
					and(
						eq(otherBookings.accountId, accountId),
						inArray(otherBookings.bankTransactionId, group)
					)
				)
				.orderBy(asc(otherBookings.createdAt), asc(sql`"other_bookings"."rowid"`))
		)
	]);
	const result = new Map<string, Assignment[]>();
	const add = (bankTransactionId: string | null, booking: Booking) => {
		if (!bankTransactionId) return;
		const assignment = { ...booking, bankTransactionId };
		const list = result.get(bankTransactionId);
		if (list) list.push(assignment);
		else result.set(bankTransactionId, [assignment]);
	};
	for (const { bankTransactionId, rentPeriod, ...row } of paymentRows)
		add(bankTransactionId, { kind: 'rent', ...row, ...(rentPeriod ? { rentPeriod } : {}) });
	for (const { bankTransactionId, ...row } of depositRows)
		add(bankTransactionId, { kind: 'deposit', ...row });
	for (const row of expenseRows) {
		add(row.bankTransactionId, {
			kind: 'expense',
			id: row.id,
			amount: row.amount,
			category: row.category,
			scope: label(row),
			propertyId: row.propertyId,
			unitId: row.unitId,
			costItemId: row.costItemId,
			taskId: row.taskId,
			serviceProviderId: row.serviceProviderId,
			enteredByHand: row.enteredByHand,
			description: row.description,
			contraAccountId: row.contraAccountId
		});
	}
	for (const row of otherRows) {
		add(row.bankTransactionId, {
			kind: 'other',
			id: row.id,
			amount: row.amount,
			otherKind: row.kind,
			scope: label({ propertyId: row.propertyId, unitId: null }),
			propertyId: row.propertyId,
			description: row.description,
			contraAccountId: row.contraAccountId
		});
	}
	return result;
}

/** Match the bank page and API in batches, keeping possible matches separate from actual bookings. */
export async function reviewTransactions(
	db: Database,
	accountId: string,
	rows: readonly TransactionRow[],
	context: Parameters<typeof suggestLease>[1]
) {
	const open = rows.filter((row) => row.status === 'unmatched');
	const matched = rows.filter((row) => row.status === 'matched').map((row) => row.id);
	const [assignments, handEntries, suggestedItems] = await Promise.all([
		listAssignments(db, accountId, matched),
		handEntriesFor(db, accountId, open),
		costItemSuggestions(db, accountId, open)
	]);
	return rows.map((row) => ({
		...row,
		assignments: assignments.get(row.id) ?? [],
		suggestion: row.status === 'unmatched' ? (suggestLease(row, context) ?? null) : null,
		contraSuggestion:
			row.status === 'unmatched' ? (suggestContraAccount(row, context.rules) ?? null) : null,
		handEntries: handEntries.get(row.id) ?? [],
		costItemSuggestions: suggestedItems.get(row.id) ?? []
	}));
}

/** Keep the bank total for each lease, even when a transfer was split across leases. */
export async function leasePaymentHistory(db: Database, accountId: string) {
	const [paymentRows, depositRows] = await Promise.all([
		db
			.select({
				iban: bankTransactions.counterpartIban,
				amount: bankTransactions.amount,
				leaseId: payments.leaseId,
				createdAt: payments.createdAt
			})
			.from(payments)
			.innerJoin(bankTransactions, eq(payments.bankTransactionId, bankTransactions.id))
			.where(and(eq(payments.accountId, accountId), isNotNull(bankTransactions.counterpartIban))),
		db
			.select({
				iban: bankTransactions.counterpartIban,
				leaseId: depositTransactions.leaseId,
				createdAt: depositTransactions.createdAt
			})
			.from(depositTransactions)
			.innerJoin(bankTransactions, eq(depositTransactions.bankTransactionId, bankTransactions.id))
			.where(
				and(
					eq(depositTransactions.accountId, accountId),
					isNotNull(bankTransactions.counterpartIban)
				)
			)
	]);
	const leaseByIban = new Map<string, string>();
	const rows = [...paymentRows, ...depositRows].sort(
		(a, b) => a.createdAt.getTime() - b.createdAt.getTime()
	);
	for (const row of rows) if (row.iban) leaseByIban.set(row.iban, row.leaseId);
	return { leaseByIban, payments: paymentRows };
}

/** The last lease a payment or deposit from each counterpart IBAN was assigned to. */
export async function leaseByIban(db: Database, accountId: string): Promise<Map<string, string>> {
	return (await leasePaymentHistory(db, accountId)).leaseByIban;
}

/** What an earlier expense from the same counterpart was booked as: the expense form's preset. */
export type ExpensePreset = {
	category: Expense['category'];
	scope: string;
	description: string;
	/** '' when unknown. */
	serviceProviderId: string;
	/** '' without one. */
	contraAccountId: string;
	/** The further parts of a split, with their amounts of last time (cents, positive). */
	splits: ExpenseSplit[];
};

/**
 * The last expense booked from each counterpart, by IBAN and by name (lowercased), so a payee
 * booked once (Stadtwerke, the insurer) comes back with the same category, scope, description and
 * Dienstleister.
 * One query.
 */
export async function expenseByCounterpart(
	db: Database,
	accountId: string
): Promise<{ byIban: Map<string, ExpensePreset>; byName: Map<string, ExpensePreset> }> {
	const rows = await db
		.select({
			bankTransactionId: expenses.bankTransactionId,
			amount: expenses.amount,
			iban: bankTransactions.counterpartIban,
			name: bankTransactions.counterpartName,
			category: expenses.category,
			propertyId: expenses.propertyId,
			unitId: expenses.unitId,
			description: expenses.description,
			serviceProviderId: expenses.serviceProviderId,
			contraAccountId: expenses.contraAccountId
		})
		.from(expenses)
		.innerJoin(bankTransactions, eq(expenses.bankTransactionId, bankTransactions.id))
		.where(eq(expenses.accountId, accountId))
		.orderBy(asc(expenses.createdAt));
	// The rows of one transaction together, in the order they were booked; the largest part is
	// the first one of the form, the others its further parts.
	const groups = new Map<string, typeof rows>();
	for (const row of rows) {
		const group = groups.get(row.bankTransactionId!) ?? [];
		group.push(row);
		groups.delete(row.bankTransactionId!);
		groups.set(row.bankTransactionId!, group);
	}
	const byIban = new Map<string, ExpensePreset>();
	const byName = new Map<string, ExpensePreset>();
	for (const group of groups.values()) {
		const sorted = [...group].sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
		const [row, ...rest] = sorted;
		const preset: ExpensePreset = {
			category: row.category,
			scope: expenseScopeValue(row),
			description: row.description,
			serviceProviderId: row.serviceProviderId ?? '',
			contraAccountId: row.contraAccountId ?? '',
			splits: rest.map((part) =>
				part.contraAccountId
					? { amount: Math.abs(part.amount), contraAccountId: part.contraAccountId }
					: { amount: Math.abs(part.amount), category: part.category }
			)
		};
		if (row.iban) byIban.set(row.iban, preset);
		const name = row.name?.trim().toLowerCase();
		if (name) byName.set(name, preset);
	}
	return { byIban, byName };
}

/** The preset of a transaction: the IBAN's, else the name's. */
export function expensePreset(
	transaction: Pick<BankTransaction, 'counterpartIban' | 'counterpartName'>,
	presets: { byIban: Map<string, ExpensePreset>; byName: Map<string, ExpensePreset> }
): ExpensePreset | undefined {
	const name = transaction.counterpartName?.trim().toLowerCase();
	return (
		(transaction.counterpartIban ? presets.byIban.get(transaction.counterpartIban) : undefined) ??
		(name ? presets.byName.get(name) : undefined)
	);
}

/** What the suggestion looks for per lease: the tenants' last names and the unit names. */
export function leaseHints(summaries: readonly LeaseSummary[]): LeaseHints[] {
	return summaries.map((lease) => ({
		id: lease.id,
		lastNames: lease.tenants.map((tenant) => tenant.lastName),
		unitNames: [lease.unit.name, ...lease.extraUnits.map((unit) => unit.name)]
	}));
}

export function transactionLabel(
	transaction: Pick<BankTransaction, 'amount' | 'bookingDate' | 'counterpartName'>
): string {
	const who = transaction.counterpartName || 'ohne Namen';
	return `Umsatz ${formatCents(transaction.amount)} vom ${formatDate(transaction.bookingDate)} (${who})`;
}

/**
 * A batch statement that fails the whole batch unless the transaction still has `status`: when
 * the status differs it copies the row onto its own primary key, which the key refuses. The
 * status check before a batch is only a read, so two requests (a double click, two tabs) can both
 * pass it; their batches run one after the other, and the second one fails here instead of
 * booking the money twice. It goes first in the batch.
 */
function statusGuard(
	db: Database,
	accountId: string,
	transactionId: string,
	status: BankTransactionStatus
) {
	return db.insert(bankTransactions).select(
		db
			.select()
			.from(bankTransactions)
			.where(
				and(
					eq(bankTransactions.accountId, accountId),
					eq(bankTransactions.id, transactionId),
					ne(bankTransactions.status, status)
				)
			)
	);
}

/**
 * Runs a batch that starts with statusGuard. False when the guard failed because another request
 * changed the status first; any other error is thrown.
 */
async function runGuarded(
	db: Database,
	accountId: string,
	transactionIds: string[],
	status: BankTransactionStatus,
	statements: BatchItem<'sqlite'>[]
): Promise<boolean> {
	try {
		const guards = transactionIds.map((id) => statusGuard(db, accountId, id, status));
		await runBatch(db, [...guards, ...statements]);
		return true;
	} catch (cause) {
		for (const id of transactionIds) {
			const current = await getTransaction(db, accountId, id);
			if (!current || current.status !== status) return false;
		}
		throw cause;
	}
}

export type AssignOutcome =
	'assigned' | 'missing' | 'not-open' | 'unknown-lease' | 'amount-mismatch' | 'unknown-period';

/**
 * Where earlier money from the counterpart in the same direction went, as targetKeys: the leases
 * of its payments and deposit movements, the Gegenkonten of its expenses and other bookings. Four
 * queries.
 */
async function earlierTargets(
	db: Database,
	accountId: string,
	transaction: Pick<BankTransaction, 'amount' | 'counterpartIban' | 'counterpartName'>
): Promise<string[]> {
	const counterpart = and(
		transaction.counterpartIban
			? eq(bankTransactions.counterpartIban, transaction.counterpartIban)
			: // Name rules match case-insensitively, so the history does too (SQLite lowers ASCII only).
				sql`lower(${bankTransactions.counterpartName}) = lower(${transaction.counterpartName})`,
		// Rules take one direction, so only money in the same direction counts.
		transaction.amount > 0 ? gt(bankTransactions.amount, 0) : lte(bankTransactions.amount, 0)
	);
	const [paymentRows, depositRows, expenseRows, otherRows] = await Promise.all([
		db
			.selectDistinct({ leaseId: payments.leaseId })
			.from(payments)
			.innerJoin(bankTransactions, eq(payments.bankTransactionId, bankTransactions.id))
			.where(and(eq(payments.accountId, accountId), counterpart)),
		db
			.selectDistinct({ leaseId: depositTransactions.leaseId })
			.from(depositTransactions)
			.innerJoin(bankTransactions, eq(depositTransactions.bankTransactionId, bankTransactions.id))
			.where(and(eq(depositTransactions.accountId, accountId), counterpart)),
		db
			.selectDistinct({ contraAccountId: expenses.contraAccountId })
			.from(expenses)
			.innerJoin(bankTransactions, eq(expenses.bankTransactionId, bankTransactions.id))
			.where(
				and(eq(expenses.accountId, accountId), isNotNull(expenses.contraAccountId), counterpart)
			),
		db
			.selectDistinct({ contraAccountId: otherBookings.contraAccountId })
			.from(otherBookings)
			.innerJoin(bankTransactions, eq(otherBookings.bankTransactionId, bankTransactions.id))
			.where(
				and(
					eq(otherBookings.accountId, accountId),
					isNotNull(otherBookings.contraAccountId),
					counterpart
				)
			)
	]);
	return [...paymentRows, ...depositRows, ...expenseRows, ...otherRows].map((row) =>
		targetKey(row)
	);
}

/**
 * The rule statements of a booking (see rememberStep). A full rule quota leaves the
 * counterpart unremembered instead of refusing the assignment.
 */
async function rememberStatements(
	db: Database,
	context: AuditContext,
	transaction: BankTransaction,
	booking: {
		targets: { leaseId?: string; contraAccountId?: string }[];
		remember: boolean;
		/** The name a new rule gets, e.g. „Miete Max Müller“ or „4403 Stadtwerke Wasser/Müll“. */
		name: string;
	}
): Promise<BatchItem<'sqlite'>[]> {
	const [rules, earlier] = await Promise.all([
		listRules(db, context.accountId),
		earlierTargets(db, context.accountId, transaction)
	]);
	const keys = [...new Set(booking.targets.map(targetKey))];
	const step = rememberStep(
		transaction,
		{ targets: keys, remember: booking.remember },
		{ rules, earlierTargets: earlier }
	);
	if (!step) return [];
	if (step.kind === 'unconfirm') {
		const ids = new Set(step.ruleIds);
		return unconfirmEntries(
			db,
			context,
			rules.filter((rule) => ids.has(rule.id))
		);
	}
	if (
		accountLimits() &&
		(await usage(db, context.accountId, 'matchingRules')) >= QUOTAS.matchingRules.max
	)
		return [];
	const { field, pattern, direction } = step;
	const [target] = booking.targets;
	return ruleEntry(db, context, {
		name: booking.name.slice(0, 100),
		leaseId: target.leaseId ?? null,
		contraAccountId: target.contraAccountId ?? null,
		field,
		pattern,
		direction,
		confirmed: true
	}).statements;
}

function rentEntries(
	db: Database,
	context: AuditContext,
	transaction: BankTransaction,
	leaseId: string,
	rentPeriod: string | null,
	parts: PaymentPart[]
) {
	return parts.map(
		(booked) =>
			paymentEntry(db, context, {
				leaseId,
				date: transaction.bookingDate,
				amount: booked.amount,
				source: 'bank',
				bankTransactionId: transaction.id,
				contraAccountId: booked.contraAccountId,
				rentPeriod,
				note: transaction.purpose || null
			}).statement
	);
}

/** Only the reviewed transfers are authorised here. Unlike an individual assignment,
 * confirming a list does not create rules for future imports. */
export async function assignRentSuggestions(
	db: Database,
	context: AuditContext,
	rows: readonly {
		transaction: BankTransaction;
		leaseId: string;
		rentPeriod: string | null;
		parts: PaymentPart[];
	}[]
) {
	await assertQuota(
		db,
		context.accountId,
		'payments',
		rows.reduce((sum, row) => sum + row.parts.length, 0)
	);
	const statements = rows.flatMap(({ transaction, leaseId, rentPeriod, parts }) => [
		...rentEntries(db, context, transaction, leaseId, rentPeriod, parts),
		...statusEntries(
			db,
			context,
			transaction,
			'matched',
			'assign',
			`${transactionLabel(transaction)} als Zahlung zugeordnet`
		)
	]);
	return runGuarded(
		db,
		context.accountId,
		rows.map((row) => row.transaction.id),
		'unmatched',
		statements
	);
}

/**
 * Books the transaction as payment(s) or a deposit movement on the chosen lease(s), marks it
 * matched and remembers the counterpart or demotes its rules (see rememberStep). One batch.
 */
export async function assignTransaction(
	db: Database,
	context: AuditContext,
	transactionId: string,
	input: AssignmentInput
): Promise<AssignOutcome> {
	const { accountId } = context;
	const transaction = await getTransaction(db, accountId, transactionId);
	if (!transaction) return 'missing';
	if (transaction.status !== 'unmatched') return 'not-open';
	const leaseIds = [...new Set(input.parts.map((part) => part.leaseId))];
	const ownLeases = await selectInChunks(leaseIds, (group) =>
		db
			.select({ id: leases.id })
			.from(leases)
			.where(and(eq(leases.accountId, accountId), inArray(leases.id, group)))
	);
	if (ownLeases.length !== leaseIds.length) return 'unknown-lease';
	const sum = input.parts.reduce((total, part) => total + part.amount, 0);
	if (sum !== transaction.amount || input.parts.some((part) => part.amount === 0)) {
		return 'amount-mismatch';
	}
	const rentPeriod =
		input.target === 'rent' && transaction.amount > 0
			? input.rentPeriod === undefined
				? namedRentPeriod(transaction.purpose, transaction.bookingDate)
				: input.rentPeriod
			: null;
	// Rent splits into Kaltmiete and Nebenkosten on the property's Gegenkonten (one payment each).
	const planned =
		input.target === 'rent'
			? await planPayments(
					db,
					accountId,
					input.parts.map((part) => ({ ...part, date: transaction.bookingDate, rentPeriod }))
				)
			: [];
	if (rentPeriod && planned.some((plan) => !plan.rentPeriod)) return 'unknown-period';
	const depositAccount =
		input.target === 'deposit'
			? await depositContraAccount(db, accountId, input.parts[0].leaseId)
			: null;
	const paymentCount = planned.reduce((total, plan) => total + plan.parts.length, 0);
	await assertQuota(
		db,
		accountId,
		input.target === 'rent' ? 'payments' : 'depositTransactions',
		input.target === 'rent' ? paymentCount : input.parts.length
	);

	const statements: BatchItem<'sqlite'>[] = [];
	for (const [index, part] of input.parts.entries()) {
		if (input.target === 'rent') {
			statements.push(
				...rentEntries(db, context, transaction, part.leaseId, rentPeriod, planned[index].parts)
			);
		} else {
			statements.push(
				db.insert(depositTransactions).values({
					id: crypto.randomUUID(),
					accountId,
					leaseId: part.leaseId,
					date: transaction.bookingDate,
					amount: part.amount,
					kind: part.amount > 0 ? 'received' : 'returned',
					bankTransactionId: transaction.id,
					contraAccountId: depositAccount,
					note: transaction.purpose || null
				})
			);
		}
	}
	statements.push(
		...(await rememberStatements(db, context, transaction, {
			targets: input.parts.map((part) => ({ leaseId: part.leaseId })),
			remember: input.target === 'rent' && transaction.amount > 0,
			name: `Miete ${transaction.counterpartName || 'ohne Namen'}`
		}))
	);
	const what = input.target === 'rent' ? 'als Zahlung' : 'auf die Kaution';
	const parts =
		input.parts.length > 1 ? ` (aufgeteilt auf ${input.parts.length} Mietverträge)` : '';
	const done = await setStatus(
		db,
		context,
		transaction,
		'unmatched',
		'matched',
		'assign',
		`${transactionLabel(transaction)} ${what} zugeordnet${parts}`,
		statements
	);
	return done ? 'assigned' : 'not-open';
}

/** The expense assignment of a transaction; with a Gegenkonto, a null category takes its. */
export type BankExpenseInput = Omit<ExpenseAssignmentInput, 'category' | 'scope'> & {
	category: Expense['category'] | null;
	/** null when the API omits the scope. The form's "Gesamter Bestand" is an explicit choice. */
	scope: ExpenseScope | null;
};

/**
 * Books the transaction as an expense: an outgoing transaction as money paid out, an incoming one
 * as a refund (a negative expense). Marks it matched. A Gegenkonto (kind expense) gives the
 * category and property when omitted and lets the counterpart be remembered (see rememberStep).
 * One batch.
 */
export async function assignExpense(
	db: Database,
	context: AuditContext,
	transactionId: string,
	input: BankExpenseInput
): Promise<
	| 'assigned'
	| 'missing'
	| 'not-open'
	| 'unknown-scope'
	| 'ambiguous-scope'
	| 'unknown-service-provider'
	| 'unknown-contra-account'
	| 'unknown-cost-item'
	| 'split-too-large'
> {
	const { accountId } = context;
	const transaction = await getTransaction(db, accountId, transactionId);
	if (!transaction) return 'missing';
	if (transaction.status !== 'unmatched') return 'not-open';
	const splits = input.splits ?? [];
	const total = Math.abs(transaction.amount);
	const rest = total - splits.reduce((sum, split) => sum + split.amount, 0);
	if (splits.length > 0 && rest < 1) return 'split-too-large';
	const splitAccounts: (ContraAccount | undefined)[] = [];
	for (const split of splits) {
		const account = split.contraAccountId
			? await getContraAccount(db, accountId, split.contraAccountId)
			: undefined;
		if (split.contraAccountId && (!account || account.kind !== 'expense')) {
			return 'unknown-contra-account';
		}
		splitAccounts.push(account);
	}
	const contra = input.contraAccountId
		? await getContraAccount(db, accountId, input.contraAccountId)
		: undefined;
	if (input.contraAccountId && (!contra || contra.kind !== 'expense')) {
		return 'unknown-contra-account';
	}
	const category = input.category ?? contra?.expenseCategory;
	if (!category) return 'unknown-contra-account';
	// A Beleg is paid from its own property: it gives the place when none is chosen.
	const [costItem] = input.costItemId
		? await db
				.select({ id: costItems.id, propertyId: costItems.propertyId })
				.from(costItems)
				.where(and(eq(costItems.accountId, accountId), eq(costItems.id, input.costItemId)))
		: [];
	if (input.costItemId && !costItem) return 'unknown-cost-item';
	let target = input.scope;
	if (!target || target.kind === 'portfolio') {
		if (costItem) {
			target = { kind: 'property', id: costItem.propertyId };
		} else {
			// Different properties require a property or unit. A single property is only a default.
			const propertyIds = new Set(
				[contra, ...splitAccounts].flatMap((account) =>
					account?.propertyId ? [account.propertyId] : []
				)
			);
			if (propertyIds.size > 1) return 'ambiguous-scope';
			const [id] = propertyIds;
			target ??= id ? { kind: 'property', id } : { kind: 'portfolio' };
		}
	}
	const scope = await resolveScope(db, accountId, target);
	if (!scope) return 'unknown-scope';
	if (costItem && scope.propertyId !== costItem.propertyId) return 'unknown-cost-item';
	if (!(await knownServiceProvider(db, accountId, input.serviceProviderId))) {
		return 'unknown-service-provider';
	}
	await assertQuota(db, accountId, 'expenses', 1 + splits.length);
	// An expense is the money paid out, so an outgoing transaction gives positive amounts.
	const sign = transaction.amount < 0 ? 1 : -1;
	const base = {
		accountId,
		...scope,
		date: transaction.bookingDate,
		description: input.description,
		serviceProviderId: input.serviceProviderId ?? null,
		bankTransactionId: transaction.id
	};
	const row = {
		...base,
		id: crypto.randomUUID(),
		amount: sign * rest,
		category,
		contraAccountId: contra?.id ?? null,
		costItemId: costItem?.id ?? null
	};
	const rows = [
		row,
		...splits.map((split, index) => ({
			...base,
			id: crypto.randomUUID(),
			amount: sign * split.amount,
			category: (split.category ?? splitAccounts[index]?.expenseCategory)!,
			contraAccountId: splitAccounts[index]?.id ?? null
		}))
	];
	if (rows.some((entry) => !entry.category)) return 'unknown-contra-account';
	// A split is remembered by its accounts: a rule books one account only, so it suggests.
	const contraTargets = [...new Set(rows.map((entry) => entry.contraAccountId))];
	const remembered =
		contra && contraTargets.every(Boolean)
			? await rememberStatements(db, context, transaction, {
					targets: contraTargets.map((contraAccountId) => ({ contraAccountId: contraAccountId! })),
					remember: true,
					name: contraAccountLabel(contra)
				})
			: [];
	const done = await setStatus(
		db,
		context,
		transaction,
		'unmatched',
		'matched',
		'assign',
		`${transactionLabel(transaction)} als ${rows.map(expenseSummary).join(', ')} zugeordnet`,
		[
			...chunk(rows, rowsPerStatement(expenses)).map((group) => db.insert(expenses).values(group)),
			...remembered
		]
	);
	return done ? 'assigned' : 'not-open';
}

/**
 * Books the transaction as an other booking: Kapitalertrag, Privatentnahme or -einlage, or any
 * other income, by its Gegenkonto or by the kind chosen without one. Remembers the counterpart
 * like an expense on a Gegenkonto. One batch.
 */
export async function assignOther(
	db: Database,
	context: AuditContext,
	transactionId: string,
	input: OtherBookingInput
): Promise<'assigned' | 'missing' | 'not-open' | 'unknown-contra-account' | 'unknown-property'> {
	const { accountId } = context;
	const transaction = await getTransaction(db, accountId, transactionId);
	if (!transaction) return 'missing';
	if (transaction.status !== 'unmatched') return 'not-open';
	const contra = input.contraAccountId
		? await getContraAccount(db, accountId, input.contraAccountId)
		: undefined;
	if (input.contraAccountId && !contra) return 'unknown-contra-account';
	const kind = contra ? contra.kind : input.kind;
	if (kind !== 'capital_income' && kind !== 'private' && kind !== 'other_income') {
		return 'unknown-contra-account';
	}
	const propertyId = input.propertyId ?? contra?.propertyId ?? null;
	if (propertyId) {
		const [property] = await db
			.select({ id: properties.id })
			.from(properties)
			.where(and(eq(properties.accountId, accountId), eq(properties.id, propertyId)));
		if (!property) return 'unknown-property';
	}
	await assertQuota(db, accountId, 'otherBookings');
	const remembered = contra
		? await rememberStatements(db, context, transaction, {
				targets: [{ contraAccountId: contra.id }],
				remember: true,
				name: contraAccountLabel(contra)
			})
		: [];
	const done = await setStatus(
		db,
		context,
		transaction,
		'unmatched',
		'matched',
		'assign',
		`${transactionLabel(transaction)} als ${otherBookingKindLabels[kind]} gebucht`,
		[
			db.insert(otherBookings).values({
				id: crypto.randomUUID(),
				accountId,
				kind,
				contraAccountId: contra?.id ?? null,
				propertyId,
				date: transaction.bookingDate,
				amount: transaction.amount,
				description: input.description,
				bankTransactionId: transaction.id
			}),
			...remembered
		]
	);
	return done ? 'assigned' : 'not-open';
}

/**
 * Matches the open transaction with an expense entered by hand (see hand-entries.ts): the expense
 * takes the bank's booking date and keeps its Beleg. A change of year resets the tax choice.
 * The transaction counts as assigned. Refused when the amounts differ or the expense
 * came from the bank already.
 */
export async function matchHandEntry(
	db: Database,
	context: AuditContext,
	transactionId: string,
	expenseId: string
): Promise<'matched' | 'missing' | 'not-open' | 'unknown-expense'> {
	const { accountId } = context;
	const transaction = await getTransaction(db, accountId, transactionId);
	if (!transaction) return 'missing';
	if (transaction.status !== 'unmatched') return 'not-open';
	const where = and(
		eq(expenses.accountId, accountId),
		eq(expenses.id, expenseId),
		isNull(expenses.bankTransactionId)
	);
	const [expense] = await db.select().from(expenses).where(where);
	if (!expense || expense.amount !== expenseAmount(transaction)) return 'unknown-expense';
	// Two different bank transactions can compete for the same hand entry. In addition
	// to the transaction's status guard, recheck the expense inside the same batch.
	const available = db
		.select({ id: expenses.id })
		.from(expenses)
		.where(and(where, eq(expenses.amount, expense.amount), eq(expenses.date, expense.date)));
	const guard = db.insert(bankTransactions).select(
		db
			.select()
			.from(bankTransactions)
			.where(
				and(
					eq(bankTransactions.accountId, accountId),
					eq(bankTransactions.id, transaction.id),
					notExists(available)
				)
			)
	);
	const moved =
		expense.date === transaction.bookingDate
			? ''
			: `, Datum ${formatDate(expense.date)} → ${formatDate(transaction.bookingDate)}`;
	try {
		const done = await setStatus(
			db,
			context,
			transaction,
			'unmatched',
			'matched',
			'assign',
			`${transactionLabel(transaction)} mit der erfassten ${expenseSummary(expense)} verbunden${moved}`,
			[
				guard,
				db
					.update(expenses)
					.set({
						bankTransactionId: transaction.id,
						enteredByHand: true,
						date: transaction.bookingDate,
						...taxTreatmentOnEdit(expense.date, transaction.bookingDate)
					})
					.where(where)
			]
		);
		return done ? 'matched' : 'not-open';
	} catch (error) {
		if (!(await available).length) return 'unknown-expense';
		throw error;
	}
}

/**
 * Deletes the payments, deposit movements, expenses and other bookings of the transaction and
 * reopens it. An expense that was entered by hand and matched with it stays, without the link.
 */
export async function undoAssignment(
	db: Database,
	context: AuditContext,
	transactionId: string
): Promise<'undone' | 'missing' | 'not-matched'> {
	const { accountId } = context;
	const transaction = await getTransaction(db, accountId, transactionId);
	if (!transaction) return 'missing';
	if (transaction.status !== 'matched') return 'not-matched';
	const done = await setStatus(
		db,
		context,
		transaction,
		'matched',
		'unmatched',
		'undo',
		`Zuordnung von ${transactionLabel(transaction)} aufgehoben`,
		[
			db
				.delete(payments)
				.where(
					and(eq(payments.accountId, accountId), eq(payments.bankTransactionId, transaction.id))
				),
			db
				.delete(depositTransactions)
				.where(
					and(
						eq(depositTransactions.accountId, accountId),
						eq(depositTransactions.bankTransactionId, transaction.id)
					)
				),
			db
				.update(expenses)
				.set({ bankTransactionId: null, enteredByHand: false })
				.where(
					and(
						eq(expenses.accountId, accountId),
						eq(expenses.bankTransactionId, transaction.id),
						eq(expenses.enteredByHand, true)
					)
				),
			...deleteWithDependents(
				db,
				expenses,
				and(eq(expenses.accountId, accountId), eq(expenses.bankTransactionId, transaction.id))
			),
			db
				.delete(otherBookings)
				.where(
					and(
						eq(otherBookings.accountId, accountId),
						eq(otherBookings.bankTransactionId, transaction.id)
					)
				)
		]
	);
	return done ? 'undone' : 'not-matched';
}

/**
 * Moves the transaction from `from` to `status` after `statements`, in one batch; false when
 * another request moved it first.
 */
async function setStatus(
	db: Database,
	context: AuditContext,
	transaction: BankTransaction,
	from: BankTransactionStatus,
	status: BankTransactionStatus,
	action: 'assign' | 'undo' | 'ignore' | 'update',
	summary: string,
	statements: BatchItem<'sqlite'>[] = []
): Promise<boolean> {
	return runGuarded(db, context.accountId, [transaction.id], from, [
		...statements,
		...statusEntries(db, context, transaction, status, action, summary)
	]);
}

function statusEntries(
	db: Database,
	context: AuditContext,
	transaction: BankTransaction,
	status: BankTransactionStatus,
	action: 'assign' | 'undo' | 'ignore' | 'update',
	summary: string
) {
	return [
		db
			.update(bankTransactions)
			.set({ status })
			.where(
				and(
					eq(bankTransactions.accountId, context.accountId),
					eq(bankTransactions.id, transaction.id)
				)
			),
		auditEntry(db, context, 'bankTransaction', transaction.id, action, summary)
	];
}

/** An open transaction that is no rent (a fee, a refund): out of the review list. */
export async function ignoreTransaction(
	db: Database,
	context: AuditContext,
	transactionId: string
): Promise<'ignored' | 'missing' | 'not-open'> {
	const transaction = await getTransaction(db, context.accountId, transactionId);
	if (!transaction) return 'missing';
	if (transaction.status !== 'unmatched') return 'not-open';
	const done = await setStatus(
		db,
		context,
		transaction,
		'unmatched',
		'ignored',
		'ignore',
		`${transactionLabel(transaction)} ignoriert`
	);
	return done ? 'ignored' : 'not-open';
}

export async function reopenTransaction(
	db: Database,
	context: AuditContext,
	transactionId: string
): Promise<'reopened' | 'missing' | 'not-ignored'> {
	const transaction = await getTransaction(db, context.accountId, transactionId);
	if (!transaction) return 'missing';
	if (transaction.status !== 'ignored') return 'not-ignored';
	const done = await setStatus(
		db,
		context,
		transaction,
		'ignored',
		'unmatched',
		'update',
		`${transactionLabel(transaction)} wieder geöffnet`
	);
	return done ? 'reopened' : 'not-ignored';
}

/** A lease to assign to: the select's label, and unit and property for an assignment's two lines. */
export type LeaseOption = {
	id: string;
	label: string;
	unit: string;
	/** Null when the unit's name already names the property. */
	property: string | null;
	active: boolean;
};

/** The entries of a lease select: "EG links · Haus – Mustermann", ended leases marked. */
export function leaseOptions(summaries: readonly LeaseSummary[]): LeaseOption[] {
	return summaries.map((lease) => {
		const names = lease.tenants.map((tenant) => tenant.lastName).join(', ');
		const label = names ? `${leaseLabel(lease)} – ${names}` : leaseLabel(lease);
		return {
			id: lease.id,
			label: lease.active ? label : `${label} (beendet)`,
			...leasePlace(lease),
			active: lease.active
		};
	});
}
