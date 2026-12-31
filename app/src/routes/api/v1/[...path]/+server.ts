import type { ApiCaller } from '#lib/server/api-keys.ts';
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

// Capture each path parameter by name, including both ids in a statement PDF URL.
function pattern(path: string): RegExp {
	return new RegExp(`^${path.replace(/\{(\w+)\}/g, '(?<$1>[^/]+)')}$`);
}

// Tools that answer a file as MCP content are not offered here; REST-only downloads are.
const restOperations = operations.filter((operation) => !operation.mcpOnly);

const routes = restOperations.map((operation) => ({ operation, pattern: pattern(operation.path) }));

function match(
	method: string,
	path: string
): { operation: Operation; params: Record<string, string> } | undefined {
	for (const route of routes) {
		if (route.operation.method !== method) continue;
		const found = route.pattern.exec(path);
		// SvelteKit has decoded the path already; decoding again would throw on a literal "%".
		if (found) return { operation: route.operation, params: found.groups ?? {} };
	}
	return undefined;
}

/** The operations as a table of contents, for people writing a client. */
function index(caller: ApiCaller) {
	const listed = restOperations.filter((operation) => permits(caller, operation));
	return {
		scope: caller.scope,
		operations: listed.map((operation) => ({
			method: operation.method,
			path: `/api/v1${operation.path}`,
			tool: operation.restOnly ? undefined : operation.name,
			scope: operation.scope,
			destructive: operation.destructive ?? false,
			body: operation.method === 'GET' ? undefined : operation.multipart ? 'multipart' : 'json',
			description: operation.description,
			input: operation.input,
			outputSchema: operation.outputSchema
		}))
	};
}

const handle: RequestHandler = async ({ request, params, url, locals, getClientAddress }) => {
	try {
		const caller = await authenticateRequest(locals.db, request, getClientAddress());
		const path = `/${params.path}`.replace(/\/$/, '');
		if (path === '' && request.method === 'GET')
			return json(index(caller), { headers: { 'cache-control': 'private, no-store' } });
		const found = match(request.method, path);
		if (!found) {
			const known = routes.some((route) => route.pattern.test(path));
			throw known
				? new ApiError(405, 'method_not_allowed', `${request.method} is not allowed here.`)
				: new ApiError(404, 'not_found', `There is no operation at ${url.pathname}.`);
		}
		// Before reading an upload of up to 10 MB that a read key may not send anyway.
		if (!permits(caller, found.operation)) {
			throw new ApiError(403, 'forbidden', 'This API key does not permit this operation.');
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
			const body = await readJsonBody(request, found.operation.maxBodyBytes);
			if (
				body !== undefined &&
				(typeof body !== 'object' || body === null || Array.isArray(body))
			) {
				throw new ApiError(400, 'invalid_input', 'The body must be a JSON object.');
			}
			input = { ...(body as Record<string, unknown> | undefined) };
			fromText = false;
		}
		Object.assign(input, found.params);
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
