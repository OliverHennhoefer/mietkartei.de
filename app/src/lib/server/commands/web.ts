import { error, fail, redirect } from '@sveltejs/kit';
import { returnPath } from '../../return-path';
import { auditContext } from '../session';
import type { RecordCommand } from './records';

type Event = { request: Request; locals: App.Locals; url: URL };

/** Turn only the web-facing part of a command result into a SvelteKit action response. */
export function recordActions(
	commands: { create: RecordCommand; update: RecordCommand; delete: RecordCommand },
	path: string,
	returnField?: string
) {
	return {
		create: async ({ request, locals, url }: Event) => {
			const result = await commands.create(
				locals.db,
				auditContext(locals),
				await request.formData()
			);
			if (!result.ok) {
				if ('missing' in result) error(404, result.missing);
				return fail(400, { errors: result.errors, values: result.values });
			}
			// A bank transaction can open the form and return with the new entry selected.
			const back = returnField && returnPath(url.searchParams.get('return'));
			if (back)
				redirect(303, `${back}${back.includes('?') ? '&' : '?'}${returnField}=${result.id}`);
			return result.created !== undefined ? { created: result.created } : {};
		},
		update: async ({ request, locals }: Event) => {
			const result = await commands.update(
				locals.db,
				auditContext(locals),
				await request.formData()
			);
			if (!result.ok) {
				if ('missing' in result) error(404, result.missing);
				return fail(400, { edit: true, errors: result.errors, values: result.values });
			}
			redirect(303, path);
		},
		delete: async ({ request, locals }: Event) => {
			const result = await commands.delete(
				locals.db,
				auditContext(locals),
				await request.formData()
			);
			if (!result.ok) {
				if ('missing' in result) error(404, result.missing);
				return fail(400, { errors: result.errors, values: result.values });
			}
			redirect(303, path);
		}
	};
}
