import { fail } from '@sveltejs/kit';
import { searchPortfolio } from '#lib/server/portfolio-search.ts';
import { requireUser } from '#lib/server/session.ts';
import type { Actions } from './$types';

// Read-only POST keeps names, filenames and amounts out of URLs and access logs.
export const actions = {
	default: async ({ locals, request }) => {
		const user = requireUser(locals);
		const value = (await request.formData()).get('query');
		const query = typeof value === 'string' ? value.trim() : '';
		try {
			const result = await searchPortfolio(locals.db, user, query);
			if ('message' in result) return fail(400, result);
			return result;
		} catch {
			// A database error can include the bound search terms.
			return fail(500, { message: 'Die Suche ist gerade nicht möglich. Bitte versuch es erneut.' });
		}
	}
} satisfies Actions;
