import { expenseCategories, type ExpenseCategory } from '../server/db/schema';
import { PORTFOLIO_SCOPE } from '../expense-scope';
import { EXPENSE_SPLITS, type ExpenseSplit } from '../expense-splits';
import { FormParser, type ParseResultWithValues } from './fields';

export type { ExpenseSplit };

// Parsers of the expense forms: a manual expense and the assignment of a bank transaction as an
// expense. Where the expense belongs is one select over properties and units, so its value
// carries the kind: `property:<id>`, `unit:<id>`, or '' for the portfolio as a whole. The
// Dienstleister is optional, '' for unknown. Whether the ids belong to the account is checked by
// the server module, not here.

/** Where an expense belongs; the server module fills in the property of a unit. */
export type ExpenseScope = { kind: 'portfolio' } | { kind: 'property' | 'unit'; id: string };

export type ExpenseAssignmentInput = {
	category: ExpenseCategory;
	scope: ExpenseScope;
	description: string;
	/** Who was paid; null when unknown. Left out (the API), a change keeps the Dienstleister. */
	serviceProviderId?: string | null;
	/** The Gegenkonto of kind expense; null without one. */
	contraAccountId?: string | null;
	/**
	 * Further parts of a bank transaction split over several accounts (Hausgeld: umlagefähig,
	 * nicht umlagefähig, Rücklage; Darlehensrate: Zins and Tilgung). Cents, positive; the first
	 * part keeps the rest.
	 */
	splits?: ExpenseSplit[];
	/**
	 * The Beleg the money pays (bank assignment only): the first part, which keeps the rest, is
	 * linked to it. Null or left out: none.
	 */
	costItemId?: string | null;
};

export type ExpenseInput = ExpenseAssignmentInput & {
	date: string;
	/** Cents paid out (positive) or refunded (negative). */
	amount: number;
};

export type ExpenseFields = {
	date: string;
	amount: string;
	refund: string;
	category: string;
	scope: string;
	description: string;
	serviceProviderId: string;
	contraAccountId: string;
	costItemId: string;
	[split: `split${number}Target` | `split${number}Amount`]: string;
};

export type ExpenseParseResult<T> = ParseResultWithValues<T, ExpenseFields>;

export const scopeValue = (kind: 'property' | 'unit', id: string) => `${kind}:${id}`;

/**
 * The portfolio only when chosen as such: an empty select is refused, not read as the portfolio,
 * unless something else names the property (a Beleg the payment is for).
 */
function parseScope(
	parser: FormParser<ExpenseFields>,
	options: { optional?: boolean } = {}
): ExpenseScope {
	const value = parser.raw('scope');
	if (value === PORTFOLIO_SCOPE) return { kind: 'portfolio' };
	if (!value) {
		if (options.optional) return { kind: 'portfolio' };
		parser.fail('scope', 'Bitte wähle das Objekt, die Einheit oder „Gesamter Bestand“.');
		return { kind: 'portfolio' };
	}
	return parser.taggedId('scope', ['property', 'unit']) ?? { kind: 'portfolio' };
}

function parseServiceProvider(parser: FormParser<ExpenseFields>): string | null {
	const value = parser.raw('serviceProviderId');
	if (value && !/^[\w-]{1,64}$/.test(value)) {
		parser.fail('serviceProviderId', 'Bitte wähle einen gültigen Eintrag aus.');
	}
	return value || null;
}

/**
 * The assignment of a bank transaction as an expense. With a Gegenkonto the category may be left
 * empty (null): the server takes the Gegenkonto's.
 */
export function parseExpenseAssignment(
	form: FormData
): ExpenseParseResult<
	Omit<ExpenseAssignmentInput, 'category'> & { category: ExpenseCategory | null }
> {
	const parser = new FormParser<ExpenseFields>(form);
	const contraAccountId = parser.id('contraAccountId', { required: false });
	const category = parser.oneOf('category', expenseCategories, { required: !contraAccountId });
	const costItemId = parser.id('costItemId', { required: false });
	// A Beleg names the property: the server books the payment there.
	const scope = parseScope(parser, { optional: Boolean(costItemId) });
	const description = parser.text('description', { max: 200 });
	const serviceProviderId = parseServiceProvider(parser);
	const splits = parseSplits(parser);
	return parser.resultWithValues(() => ({
		category,
		scope,
		description,
		serviceProviderId,
		contraAccountId,
		splits,
		costItemId
	}));
}

/** The further parts: a row counts once it has an account; it then needs an amount. */
function parseSplits(parser: FormParser<ExpenseFields>): ExpenseSplit[] {
	const splits: ExpenseSplit[] = [];
	for (let index = 1; index <= EXPENSE_SPLITS; index += 1) {
		const target = parser.raw(`split${index}Target`);
		const amountField = `split${index}Amount` as const;
		if (!target) {
			parser.raw(amountField);
			continue;
		}
		const amount = parser.money(amountField, { min: 1 });
		const contra = /^contra:([\w-]{1,64})$/.exec(target);
		const category = /^category:(\w+)$/.exec(target)?.[1];
		if (amount === null) continue;
		if (contra) splits.push({ amount, contraAccountId: contra[1] });
		else if (category && (expenseCategories as readonly string[]).includes(category)) {
			splits.push({ amount, category: category as ExpenseCategory });
		} else parser.fail(`split${index}Target`, 'Bitte wähle einen gültigen Eintrag aus.');
	}
	return splits;
}

export function parseExpense(form: FormData): ExpenseParseResult<ExpenseInput> {
	const parser = new FormParser<ExpenseFields>(form);
	const date = parser.date('date');
	const refund = parser.raw('refund') === 'on';
	const amount = parser.money('amount', { min: 1 });
	const category = parser.oneOf('category', expenseCategories);
	const scope = parseScope(parser);
	const description = parser.text('description', { max: 200 });
	const serviceProviderId = parseServiceProvider(parser);
	return parser.resultWithValues(() => ({
		date: date!,
		amount: refund && amount !== null ? -amount : amount!,
		category: category!,
		scope,
		description,
		serviceProviderId
	}));
}
