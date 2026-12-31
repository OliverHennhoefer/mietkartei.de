import { isActionFailure, isRedirect, type RequestEvent } from '@sveltejs/kit';
import { AMOUNT_INPUT_FIELD } from '../../forms/fields';
import type { ApiCaller } from '../api-keys';
import type { Database } from '../db';
import { ApiError } from './errors';

// Most writes of the API run the form action of the page that offers them, as if the key's user
// had sent the form: the same parsing, checks, follow-up work (charges, map positions, mails) and
// audit lines, with nothing written twice. A new check on a page reaches the assistant at once.
// The route modules are loaded on first use only.

const pages = import.meta.glob<{ actions?: Record<string, (event: RequestEvent) => unknown> }>(
	'/src/routes/**/+page.server.ts'
);

/** Whether the page offers the action; for the tests of the operations. */
export async function hasPageAction(route: string, action: string): Promise<boolean> {
	const load = pages[`/src/routes${route === '/' ? '' : route}/+page.server.ts`];
	return Boolean(load && (await load()).actions?.[action]);
}

/** A form value: text, several values of one field, or a switch that is on. */
export type FormValue = string | string[] | true;

export type PageActionCall = {
	/** The route id, e.g. `/vertraege/[id]/kaution`. */
	route: string;
	/** The action of the page; `default` for a page with a single one. */
	action: string;
	params: Record<string, string>;
	form: Record<string, FormValue | undefined>;
};

/** What an action that went through answers: where the page would go next, or its data. */
export type PageActionResult = { location?: string; data?: Record<string, unknown> };

/** The path of the route with its parameters filled in. */
export function routePath(route: string, params: Record<string, string>): string {
	return route.replace(/\[(\w+)\]/g, (_, name: string) => {
		const value = params[name];
		if (value === undefined) throw new Error(`Missing route parameter "${name}".`);
		return encodeURIComponent(value);
	});
}

export function formDataOf(form: PageActionCall['form']): FormData {
	const data = new FormData();
	// Amounts are sent with a decimal comma, whatever the user's own setting is.
	data.set(AMOUNT_INPUT_FIELD, 'comma');
	for (const [name, value] of Object.entries(form)) {
		if (value === undefined) continue;
		if (value === true) data.set(name, 'on');
		else if (Array.isArray(value)) for (const item of value) data.append(name, item);
		else data.set(name, value);
	}
	return data;
}

/**
 * Every message of a refused form. Pages name them differently (errors per field, message,
 * refusal, deleteError, …), so every sentence in the answer counts, except the values as typed.
 */
export function failureMessage(data: unknown): string {
	const messages: string[] = [];
	const walk = (value: unknown, field?: string) => {
		if (typeof value === 'string') {
			if (value.includes(' ')) messages.push(field ? `${field}: ${value}` : value);
		} else if (Array.isArray(value)) {
			for (const item of value) walk(item, field);
		} else if (value && typeof value === 'object') {
			for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
				if (key !== 'values') walk(inner, field);
			}
		}
	};
	if (data && typeof data === 'object') {
		for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
			if (key === 'values') continue;
			if (/errors$/i.test(key) && value && typeof value === 'object' && !Array.isArray(value)) {
				for (const [field, message] of Object.entries(value as Record<string, unknown>)) {
					walk(message, field);
				}
			} else walk(value);
		}
	}
	return messages.length > 0 ? messages.join(' ') : 'The input was refused.';
}

const noCookies = {
	get: () => undefined,
	getAll: () => [],
	set: () => {},
	delete: () => {},
	serialize: () => ''
};

/**
 * A refused form returns the page's messages, preserving explicit conflict codes.
 * An error() of the page passes through, see runOperation.
 */
export async function runPageAction(
	db: Database,
	caller: ApiCaller,
	origin: string,
	call: PageActionCall
): Promise<PageActionResult> {
	const load = pages[`/src/routes${call.route === '/' ? '' : call.route}/+page.server.ts`];
	const handler = load && (await load()).actions?.[call.action];
	if (!handler) throw new Error(`No action "${call.action}" on ${call.route}.`);
	const path = routePath(call.route, call.params);
	const query = call.action === 'default' ? '' : `?/${call.action}`;
	const url = new URL(`${path}${query}`, origin);
	const request = new Request(url, { method: 'POST', body: formDataOf(call.form) });
	const locals: App.Locals = { db, user: caller.user, theme: 'system' };
	const event = {
		request,
		url,
		params: call.params,
		locals,
		route: { id: call.route },
		cookies: noCookies,
		fetch,
		getClientAddress: () => '127.0.0.1',
		platform: undefined,
		setHeaders: () => {},
		isDataRequest: false,
		isSubRequest: true,
		isRemoteRequest: false
	} as unknown as RequestEvent;
	let result: unknown;
	try {
		result = await handler(event);
	} catch (error) {
		if (isRedirect(error)) return { location: error.location };
		throw error;
	}
	if (isActionFailure(result)) {
		const data = result.data as { code?: unknown } | undefined;
		if (result.status === 409 && typeof data?.code === 'string')
			throw new ApiError(409, data.code, failureMessage(data));
		throw new ApiError(result.status === 404 ? 404 : 400, 'refused', failureMessage(result.data));
	}
	return result && typeof result === 'object' ? { data: result as Record<string, unknown> } : {};
}
