import { error, json, type RequestHandler } from '@sveltejs/kit';
import { blocksOf, type Letter, type LetterTextResult } from '../domain/letters';
import type { AuditContext } from './audit';
import type { Database } from './db';
import { staleLetter } from './lease-letter-text';
import { auditContext, requireAccount } from './session';

/**
 * The GET and PUT of a letter for its sheet in the preview dialog: GET the letter as laid out,
 * PUT `{ paragraphs }` to replace its text. `missing` is the 404 when there is no such letter.
 */
export function letterTextEndpoints<Params extends Partial<Record<string, string>>>(
	missing: string,
	load: (
		db: Database,
		accountId: string,
		params: Params,
		url: URL
	) => Promise<{ letter: Letter } | undefined>,
	update: (
		db: Database,
		context: AuditContext,
		params: Params,
		paragraphs: unknown
	) => Promise<LetterTextResult | undefined>
): { GET: RequestHandler<Params>; PUT: RequestHandler<Params> } {
	return {
		GET: async ({ locals, params, url }) => {
			const accountId = requireAccount(locals);
			const result = await load(locals.db, accountId, params, url);
			if (!result) error(404, missing);
			return json({ ...result.letter, blocks: blocksOf(result.letter) });
		},
		PUT: async ({ locals, params, request, url }) => {
			requireAccount(locals);
			if (request.headers.get('origin') !== url.origin)
				error(403, 'Anfrage von einer fremden Seite');
			const body = await request.json().catch(() => null);
			const result = await update(locals.db, auditContext(locals), params, body?.paragraphs);
			if (!result) error(404, missing);
			if (result === staleLetter) error(409, result.message);
			if (!result.ok) error(400, result.message);
			return new Response(null, { status: 204 });
		}
	};
}
