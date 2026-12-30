import { json } from '@sveltejs/kit';
import { ApiError, operations, permits, type Operation } from '#lib/server/api/operations.ts';
import {
	authenticateRequest,
	errorResponse,
	readJsonBody,
	readMultipartBody,
	runOperation
} from '#lib/server/api/request.ts';
import type { RequestHandler } from './$types';

// The REST API: every operation of operations.ts at its path, e.g. GET /api/v1/leases?status=active
// or GET /api/v1/leases/<id>/ledger. Query and path parameters are the operation's input; a POST
// takes its input as a JSON body, an upload (POST /documents) as multipart/form-data with the
// file in `file`. A download (GET /documents/<id>/file) answers with the file itself.
// GET /api/v1 lists the operations.

/** `/statements/{id}/leases/{leaseId}/pdf` as a pattern and its parameter names. */
function compile(path: string): { pattern: RegExp; params: string[] } {
	const params: string[] = [];
	const source = path.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name: string) => {
		params.push(name);
		return '([^/]+)';
	});
	return { pattern: new RegExp(`^${source}$`), params };
}

// Tools that answer a file as MCP content are not offered here; REST-only downloads are.
const restOperations = operations.filter((operation) => !operation.mcpOnly);

const routes = restOperations.map((operation) => ({ operation, ...compile(operation.path) }));

function match(
	method: string,
	path: string
): { operation: Operation; params: Record<string, string> } | undefined {
	for (const route of routes) {
		if (route.operation.method !== method) continue;
		const found = route.pattern.exec(path);
		// SvelteKit has decoded the path already; decoding again would throw on a literal "%".
		if (found) {
			const params: Record<string, string> = {};
			route.params.forEach((name, index) => {
				params[name] = found[index + 1];
			});
			return { operation: route.operation, params };
		}
	}
	return undefined;
}

/** The operations as a table of contents, for people writing a client. */
function index() {
	return {
		operations: restOperations.map((operation) => ({
			method: operation.method,
			path: `/api/v1${operation.path}`,
			tool: operation.restOnly ? undefined : operation.name,
			scope: operation.scope,
			body: operation.method === 'GET' ? undefined : operation.multipart ? 'multipart' : 'json',
			description: operation.description,
			input: operation.input
		}))
	};
}

const handle: RequestHandler = async ({ request, params, url, locals, getClientAddress }) => {
	try {
		const caller = await authenticateRequest(locals.db, request, getClientAddress());
		const path = `/${params.path}`.replace(/\/$/, '');
		if (path === '' && request.method === 'GET') return json(index());
		const found = match(request.method, path);
		if (!found) {
			const known = routes.some((route) => route.pattern.test(path));
			throw known
				? new ApiError(405, 'method_not_allowed', `${request.method} is not allowed here.`)
				: new ApiError(404, 'not_found', `There is no operation at ${url.pathname}.`);
		}
		// Before reading an upload of up to 10 MB that a read key may not send anyway.
		if (!permits(caller, found.operation)) {
			throw new ApiError(403, 'forbidden', 'This API key may only read.');
		}
		let input: Record<string, unknown>;
		let fromText: boolean;
		let file: File | undefined;
		if (request.method === 'GET') {
			input = Object.fromEntries(url.searchParams);
			fromText = true;
		} else if (found.operation.multipart) {
			const body = await readMultipartBody(request);
			input = body.fields;
			file = body.file;
			fromText = true;
		} else {
			const body = await readJsonBody(request);
			if (
				body !== undefined &&
				(typeof body !== 'object' || body === null || Array.isArray(body))
			) {
				throw new ApiError(400, 'invalid_input', 'The body must be a JSON object.');
			}
			input = { ...(body as Record<string, unknown> | undefined) };
			fromText = false;
		}
		for (const [name, value] of Object.entries(found.params)) input[name] = value;
		const data = await runOperation(
			locals.db,
			caller,
			found.operation,
			input,
			fromText,
			file,
			url.origin
		);
		if (data instanceof Response) return data;
		return json({ data });
	} catch (error) {
		if (error instanceof ApiError) return errorResponse(error);
		throw error;
	}
};

export const GET = handle;
export const POST = handle;
