import { error, fail, redirect } from '@sveltejs/kit';
import { today } from '#lib/dates.ts';
import { archiveProperty, propertyArchiving, restoreProperty } from '#lib/server/archive.ts';
import { deleteProperty, propertyDeletion } from '#lib/server/deletion.ts';
import { locateInBackground } from '#lib/server/geocoding.ts';
import { cappingOrdinanceForProperty } from '#lib/server/municipalities.ts';
import { showsPropertyMaps } from '#lib/server/preferences.ts';
import { getProperty, updateProperty } from '#lib/server/properties.ts';
import { auditContext, requireAccount, requireUser } from '#lib/server/session.ts';
import { parseProperty } from '#lib/validation.ts';
import type { Actions, PageServerLoad } from './$types';

// data.property comes from +layout.server.ts for the page; load it here too so direct load tests work without parent data.
export const load: PageServerLoad = async ({ locals, params }) => {
	const accountId = requireAccount(locals);
	const [property, archiving, deletion] = await Promise.all([
		getProperty(locals.db, accountId, params.id),
		propertyArchiving(locals.db, accountId, params.id, today()),
		propertyDeletion(locals.db, accountId, params.id)
	]);
	if (!property || !archiving) error(404, 'Dieses Objekt gibt es nicht.');
	return { archiving, deletion, capping: cappingOrdinanceForProperty(property).capping };
};

export const actions: Actions = {
	update: async ({ request, locals, params }) => {
		const form = await request.formData();
		const result = parseProperty(form);
		if (!result.ok) return fail(400, { errors: result.errors, values: result.values });
		// The AfA needs the Kaufdatum: clearing it here would drop the depreciation silently. The
		// Anschaffungskosten alone do not count: the Rendite keeps them without a Kaufdatum.
		const saved = await getProperty(locals.db, requireAccount(locals), params.id);
		const hasDepreciation =
			!!saved && (saved.buildingShare !== null || saved.depreciationRate !== null);
		if (!result.data.acquisitionDate && hasDepreciation) {
			return fail(400, {
				errors: {
					acquisitionDate:
						'Die AfA auf der Steuer-Seite braucht das Kaufdatum. Entferne dort erst die AfA-Angaben.'
				},
				values: Object.fromEntries(
					[...form.entries()].map(([name, value]) => [name, String(value)])
				)
			});
		}
		const updated = await updateProperty(locals.db, auditContext(locals), params.id, result.data);
		if (!updated) error(404, 'Dieses Objekt gibt es nicht.');
		// A changed address is placed again in the background.
		if (await showsPropertyMaps(locals.db, requireUser(locals).id)) {
			await locateInBackground(locals.db, requireAccount(locals));
		}
		redirect(303, `/objekte/${params.id}`);
	},
	archive: async ({ locals, params }) => {
		const outcome = await archiveProperty(locals.db, auditContext(locals), params.id, today());
		if (outcome === 'missing') error(404, 'Dieses Objekt gibt es nicht.');
		if (outcome === 'in-use') {
			return fail(400, {
				archiveError:
					'Das Archivieren geht nicht mehr, weil inzwischen ein Mietvertrag läuft; er steht unten.'
			});
		}
		redirect(303, '/objekte');
	},
	restore: async ({ locals, params }) => {
		if (!(await restoreProperty(locals.db, auditContext(locals), params.id))) {
			error(404, 'Dieses Objekt gibt es nicht.');
		}
		redirect(303, `/objekte/${params.id}`);
	},
	delete: async ({ locals, params }) => {
		const outcome = await deleteProperty(locals.db, auditContext(locals), params.id);
		if (outcome === 'missing') error(404, 'Dieses Objekt gibt es nicht.');
		if (outcome === 'in-use') {
			return fail(400, {
				deleteError:
					'Das Löschen geht nicht mehr, weil sich inzwischen etwas geändert hat; die Gründe stehen unten.'
			});
		}
		redirect(303, '/objekte');
	}
};
