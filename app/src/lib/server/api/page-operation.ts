import type { ApiKeyScope } from '../db/schema';
import { ApiError } from './errors';
import { schema, type Field, type InputObject } from './input';
import type { ApiContext, Operation } from './operations';
import type { RecordCommand } from '../commands/records';
import { formDataOf, runPageAction, type FormValue, type PageActionResult } from './page-actions';

// Builds an operation that runs a page's form action (see page-actions.ts). The tool's input
// fields are the form's fields under the same names; only amounts differ: the tool takes integer
// cents, the form a decimal comma. Fields marked as lists take comma-separated ids.

export type Input = InputObject;

/**
 * A field of the tool: `money` for an amount in cents, `list` for comma-separated values, `as`
 * for a form field of another name (e.g. a row's `id`), `on` for what a switch sends when true.
 */
export type ActionField = Field & {
	money?: true;
	list?: true;
	as?: string;
	on?: string;
	/** What a yes/no select sends when false; without it, false sends nothing. */
	off?: string;
	/** Not sent as it is; extraForm makes form fields of it. */
	skip?: true;
};

type FormSpec = {
	name: string;
	description: string;
	/** The REST path below /api/v1; `{id}` is filled from the input field `id`. */
	path: string;
	scope?: ApiKeyScope;
	destructive?: boolean;
	fields: Record<string, ActionField>;
	required?: string[];
	/**
	 * For a change of a whole record: its current values, as the tool's input would give them,
	 * so fields left out keep their value. Undefined when the record does not exist.
	 */
	current?: (context: ApiContext, input: Input) => Promise<Record<string, unknown> | undefined>;
	/**
	 * Fields of which a record has at most one, e.g. a task's propertyId and leaseId: one given in
	 * the input replaces the current value of the others.
	 */
	exclusive?: string[];
	/** Values of `current` the form needs although the tool does not take them. */
	keep?: string[];
	/** Form fields built from the input, e.g. `scope=property:<id>` from propertyId. */
	extraForm?: (input: Input) => Record<string, FormValue | undefined>;
};

export type PageOperationSpec = FormSpec & {
	/** The page's route id and action, e.g. `/vertraege/[id]/kaution` and `add`. */
	route: string;
	action: string;
	/** The route parameters; by default `id` from the input. */
	params?: (context: ApiContext, input: Input) => Promise<Record<string, string>>;
	/** Input fields that only fill route parameters and are not sent with the form. */
	paramFields?: string[];
	/** The answer; by default the id of what the action created or changed. */
	result?: (
		context: ApiContext,
		outcome: PageActionResult & { id?: string },
		input: Input
	) => unknown;
};

/** Route parameters taken from input fields, e.g. `{ id: 'propertyId', policyId: 'id' }`. */
export function paramsFrom(
	names: Record<string, string>
): NonNullable<PageOperationSpec['params']> {
	return async (_, input) =>
		Object.fromEntries(
			Object.entries(names).map(([param, field]) => [param, String(input[field] ?? '')])
		);
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/** The last UUID in the path the page redirected to, e.g. the new lease of `/vertraege/<id>`. */
export function idOfLocation(location: string | undefined): string | undefined {
	const path = location?.split('?')[0];
	return path?.match(UUID)?.at(-1);
}

/** Cents as the forms take them: `1234,56`. */
export function centsText(cents: number): string {
	const sign = cents < 0 ? '-' : '';
	return `${sign}${(Math.abs(cents) / 100).toFixed(2).replace('.', ',')}`;
}

function formValue(field: ActionField | undefined, value: unknown): FormValue | undefined {
	if (value === false && field?.off) return field.off;
	if (value === undefined || value === null || value === false || value === '') return undefined;
	if (value === true) return field?.on ?? true;
	if (field?.money && typeof value === 'number') return centsText(value);
	if (field?.list && typeof value === 'string') {
		return value
			.split(',')
			.map((item) => item.trim())
			.filter(Boolean);
	}
	if (Array.isArray(value)) return value.map(String);
	return String(value);
}

function notFound(): never {
	throw new ApiError(404, 'not_found', 'Not found.');
}

function contract(spec: FormSpec): Omit<Operation, 'run'> {
	const properties = Object.fromEntries(
		Object.entries(spec.fields).map(([name, field]) => {
			const { money, list, as, on, off, skip, ...plain } = field;
			void [money, list, as, on, off, skip];
			return [name, plain as Field];
		})
	);

	return {
		name: spec.name,
		description: spec.description,
		method: 'POST',
		path: spec.path,
		scope: spec.scope ?? 'write',
		readOnly: false,
		destructive: spec.destructive,
		input: schema(properties, spec.required ?? [])
	};
}

async function formFor(spec: FormSpec, context: ApiContext, input: Input, omit: string[] = []) {
	const paramFields = new Set(omit);
	let values: Record<string, unknown> = input;
	if (spec.current) {
		const current = await spec.current(context, input);
		if (!current) notFound();
		const kept = new Set([...Object.keys(spec.fields), ...(spec.keep ?? [])]);
		const exclusive = spec.exclusive ?? [];
		if (exclusive.some((name) => input[name] !== undefined)) {
			for (const name of exclusive) kept.delete(name);
		}
		values = {
			...Object.fromEntries(Object.entries(current).filter(([name]) => kept.has(name))),
			...input
		};
	}
	const form: Record<string, FormValue | undefined> = {};
	for (const [name, value] of Object.entries(values)) {
		const field = spec.fields[name];
		if (paramFields.has(name) || field?.skip) continue;
		form[field?.as ?? name] = formValue(field, value);
	}
	Object.assign(form, spec.extraForm?.(values as Input));

	return form;
}

/** Commands answer with an explicit record id. Only the web adapter follows redirects. */
export function commandOperation(spec: FormSpec & { command: RecordCommand }): Operation {
	return {
		...contract(spec),
		outputSchema: {
			type: 'object',
			properties: {
				ok: { type: 'boolean', description: 'The command succeeded.' },
				id: { type: 'string', description: 'The id of the affected record.' }
			},
			required: ['ok', 'id']
		},
		async run(context, input) {
			const form = await formFor(spec, context, input);
			const { accountId, id: userId } = context.caller.user;
			const result = await spec.command(context.db, { accountId, userId }, formDataOf(form));
			if (result.ok) return result;
			if ('missing' in result) throw new ApiError(404, 'not_found', result.missing);
			const message =
				Object.entries(result.errors)
					.flatMap(([field, text]) => (text ? [`${field}: ${text}`] : []))
					.join(' ') || 'The input was refused.';
			throw new ApiError(400, 'refused', message);
		}
	};
}

export function pageOperation(spec: PageOperationSpec): Operation {
	return {
		...contract(spec),
		pageAction: { route: spec.route, action: spec.action },
		async run(context, input) {
			const params = spec.params
				? await spec.params(context, input)
				: input.id !== undefined
					? { id: String(input.id) }
					: {};
			const form = await formFor(spec, context, input, spec.paramFields ?? ['id']);
			const outcome = await runPageAction(context.db, context.caller, context.origin, {
				route: spec.route,
				action: spec.action,
				params,
				form
			});
			// Back on the page of a parent (a list, the property) the location names no record of
			// this call, so its id is not answered as if it were.
			const located = idOfLocation(outcome.location);
			const parent =
				located !== undefined &&
				located !== String(input.id ?? '') &&
				Object.values(params).includes(located);
			const id = parent ? undefined : located;
			if (spec.result) return spec.result(context, { ...outcome, id }, input);
			return { ok: true, ...(id ? { id } : {}), ...publicData(outcome.data) };
		}
	};
}

/** What an action answered, without what only the page's form needs. */
function publicData(data: Record<string, unknown> | undefined): Record<string, unknown> {
	if (!data) return {};
	const { values, which, errors, ...rest } = data;
	void values;
	void which;
	void errors;
	return rest;
}
