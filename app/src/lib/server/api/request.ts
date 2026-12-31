import { isHttpError } from '@sveltejs/kit';
import { authenticateApiKey, type ApiCaller } from '../api-keys';
import { apiReadOnly } from '../billing';
import { MAX_DOCUMENT_BYTES } from '../documents';
import type { Database } from '../db';
import { isConflictError } from '../db/errors';
import { getApiLimiter } from '../rate-limit';
import { InputError, parseInput } from './input';
import { ApiError, MAX_TOOL_FILE_BYTES, permits, toJson, type Operation } from './operations';

// What the REST routes and the MCP server share around an operation: the key from the
// Authorization header, the rate limit, the scope and the read-only state of the account.
// Session cookies are never looked at here, so a page on another site cannot make a signed-in
// browser call the API.

/** The key of `Authorization: Bearer mk_…`, or undefined. */
function bearerToken(request: Request): string | undefined {
	const header = request.headers.get('authorization');
	const match = header?.match(/^Bearer\s+(\S+)\s*$/i);
	return match?.[1];
}

/**
 * The caller behind the request's key. A missing or wrong key is counted against the client
 * address, a valid one against the key, so neither guessing keys nor a runaway script gets far.
 */
export async function authenticateRequest(
	db: Database,
	request: Request,
	clientAddress: string
): Promise<ApiCaller> {
	const limiter = await getApiLimiter();
	const token = bearerToken(request);
	const caller = token ? await authenticateApiKey(db, token) : undefined;
	if (!caller) {
		if (!(await limiter.limit(`ip:${clientAddress}`))) throw tooManyRequests();
		throw new ApiError(
			401,
			'unauthorized',
			token
				? 'The API key is unknown, expired or revoked.'
				: 'Send an API key as "Authorization: Bearer mk_…". Keys are created under Einstellungen → KI-Assistenten.'
		);
	}
	if (!(await limiter.limit(`key:${caller.keyId}`))) throw tooManyRequests();
	return caller;
}

function tooManyRequests() {
	return new ApiError(429, 'rate_limited', 'Too many requests. Please wait a minute.');
}

/** Runs the operation for the caller and returns its result as JSON. */
export async function runOperation(
	db: Database,
	caller: ApiCaller,
	operation: Operation,
	rawInput: unknown,
	fromText = false,
	file?: File,
	/** The app's own origin, for links in results (e.g. a booking link) and the page actions. */
	origin = 'http://localhost'
): Promise<unknown> {
	if (!permits(caller, operation)) {
		throw new ApiError(403, 'forbidden', 'This API key does not permit this operation.');
	}
	if (!operation.readOnly && (await apiReadOnly(db, caller.user.accountId))) {
		throw new ApiError(
			403,
			'read_only',
			'The account is read-only until a subscription is taken out.'
		);
	}
	let input;
	try {
		input = parseInput(rawInput, operation.input, fromText);
	} catch (error) {
		if (error instanceof InputError) throw new ApiError(400, 'invalid_input', error.message);
		throw error;
	}
	try {
		const result = await operation.run({ db, caller, file, origin }, input);
		// A file download answers with its own Response.
		return result instanceof Response ? result : toJson(result, caller.user.role === 'owner');
	} catch (error) {
		// Thrown by the functions the pages share, e.g. a quota that is reached.
		if (isHttpError(error)) throw new ApiError(error.status, 'refused', error.body.message);
		if (isConflictError(error)) {
			throw new ApiError(
				409,
				'conflict',
				'The same record was created, changed or deleted elsewhere in the meantime. Load it again and retry.'
			);
		}
		throw error;
	}
}

/** The JSON answer for a failed call, with the headers its status calls for. */
export function errorResponse(error: ApiError): Response {
	const headers = new Headers({ 'content-type': 'application/json' });
	if (error.status === 401) headers.set('www-authenticate', 'Bearer realm="mietkartei"');
	if (error.status === 429) headers.set('retry-after', '60');
	return new Response(JSON.stringify({ error: { code: error.code, message: error.message } }), {
		status: error.status,
		headers
	});
}

/** Request bodies of the API are small JSON objects; anything larger is refused unread. */
const MAX_BODY_BYTES = 64 * 1024;

/** An upload: the largest document and room for the other fields and the multipart framing. */
const MAX_UPLOAD_BYTES = MAX_DOCUMENT_BYTES + MAX_BODY_BYTES;

/**
 * The body as a Blob, read in chunks, so a body sent without a length is cut off at the limit as
 * well; throws ApiError for one that is larger than `limit`.
 */
async function readBody(request: Request, limit: number): Promise<Blob> {
	const declared = Number(request.headers.get('content-length') ?? 0);
	if (declared > limit) throw bodyTooLarge(limit);
	const chunks: Uint8Array[] = [];
	let size = 0;
	if (request.body) {
		const reader = request.body.getReader();
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			size += value.length;
			if (size > limit) {
				await reader.cancel();
				throw bodyTooLarge(limit);
			}
			chunks.push(value);
		}
	}
	return new Blob(chunks as Uint8Array<ArrayBuffer>[]);
}

/**
 * The text fields and the file of a multipart/form-data body (an upload); throws ApiError for one
 * that is too large or not multipart. Every field but `file` must be text.
 */
export async function readMultipartBody(
	request: Request
): Promise<{ fields: Record<string, string | string[]>; file?: File }> {
	const type = request.headers.get('content-type') ?? '';
	if (!/^multipart\/form-data\s*;/i.test(type)) {
		throw new ApiError(
			415,
			'unsupported_media_type',
			'Send the body as multipart/form-data, with the file in the field "file".'
		);
	}
	const body = await readBody(request, MAX_UPLOAD_BYTES);
	let form: FormData;
	try {
		form = await new Response(body, { headers: { 'content-type': type } }).formData();
	} catch {
		throw new ApiError(400, 'invalid_body', 'The body is not valid multipart/form-data.');
	}
	const fields: Record<string, string | string[]> = {};
	const costItemIds: string[] = [];
	let file: File | undefined;
	for (const [name, value] of form) {
		if (name === 'file') {
			if (typeof value === 'string' || file) {
				throw new ApiError(400, 'invalid_input', 'Send exactly one file in the field "file".');
			}
			file = value;
		} else if (typeof value === 'string') {
			if (name === 'costItemIds') {
				costItemIds.push(value);
				fields[name] = costItemIds;
			} else fields[name] = value;
		} else {
			throw new ApiError(400, 'invalid_input', `"${name}" must be text, not a file.`);
		}
	}
	return { fields, file };
}

/**
 * A JSON body of an MCP call, which may carry a file as base64 (upload_document_content): a
 * third larger than the file, and room for the rest of the call.
 */
export const MAX_MCP_BODY_BYTES = Math.ceil((MAX_TOOL_FILE_BYTES * 4) / 3) + MAX_BODY_BYTES;

/** The parsed JSON body; throws ApiError for one that is too large or not JSON. */
export async function readJsonBody(request: Request, limit = MAX_BODY_BYTES): Promise<unknown> {
	const text = await (await readBody(request, limit)).text();
	if (!text.trim()) return undefined;
	try {
		return JSON.parse(text);
	} catch {
		throw new ApiError(400, 'invalid_json', 'The body is not valid JSON.');
	}
}

function bodyTooLarge(limit: number) {
	return new ApiError(413, 'too_large', `The body may have at most ${limit} bytes.`);
}
