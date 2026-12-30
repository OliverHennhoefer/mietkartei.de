import { error, fail } from '@sveltejs/kit';
import { DEMO, HOSTED } from '$app/env/private';
import { leaseTenantName } from '#lib/domain/addressee.ts';
import { personName } from '#lib/format.ts';
import { parseDocumentCategory } from '#lib/forms/documents.ts';
import type { Database } from '#lib/server/db/index.ts';
import { leaseLabel, listLeases } from '#lib/server/leases.ts';
import { connect, disconnect, importPage, paperlessSettings } from '#lib/server/paperless/index.ts';
import { PaperlessError } from '#lib/server/paperless/client.ts';
import { listProperties } from '#lib/server/properties.ts';
import { auditContext, requireOwner } from '#lib/server/session.ts';
import { listTenants } from '#lib/server/tenants.ts';
import type { Actions, PageServerLoad } from './$types';

function owner(locals: App.Locals) {
	if (HOSTED || DEMO) error(404, 'Nicht gefunden.');
	return requireOwner(locals);
}

async function destinations(db: Database, accountId: string) {
	const [properties, leases, tenants] = await Promise.all([
		listProperties(db, accountId),
		listLeases(db, accountId),
		listTenants(db, accountId)
	]);
	return [
		...properties.map((row) => ({ value: 'propertyId/' + row.id, label: 'Objekt · ' + row.name })),
		...leases.map((row) => ({
			value: 'leaseId/' + row.id,
			label: ['Vertrag', leaseLabel(row), leaseTenantName(row.tenants)].filter(Boolean).join(' · ')
		})),
		...tenants.map((row) => ({ value: 'tenantId/' + row.id, label: 'Mieter · ' + personName(row) }))
	];
}

export const load: PageServerLoad = async ({ locals }) => {
	const { accountId } = owner(locals);
	const settings = await paperlessSettings(locals.db, accountId);
	return {
		...settings,
		destinations: settings.connected ? await destinations(locals.db, accountId) : []
	};
};

export const actions: Actions = {
	connect: async ({ locals, request }) => {
		const { accountId } = owner(locals);
		if (!(await paperlessSettings(locals.db, accountId)).available)
			error(400, 'Paperless ist nicht eingerichtet.');
		const form = await request.formData();
		try {
			const tags = await connect(
				locals.db,
				auditContext(locals),
				String(form.get('url') ?? ''),
				String(form.get('token') ?? '').trim()
			);
			return { tags, tested: true };
		} catch (cause) {
			if (cause instanceof PaperlessError) return fail(400, { message: cause.message });
			throw cause;
		}
	},
	import: async ({ locals, request }) => {
		const { accountId } = owner(locals);
		if (!(await paperlessSettings(locals.db, accountId)).available)
			error(400, 'Paperless ist nicht eingerichtet.');
		const form = await request.formData();
		const destination = String(form.get('destination') ?? '');
		const parsed = parseDocumentCategory(form);
		if (!parsed.ok) return fail(400, { message: parsed.message });
		if (
			destination &&
			!(await destinations(locals.db, accountId)).some((option) => option.value === destination)
		)
			return fail(400, { message: 'Diese Zuordnung ist nicht möglich.' });
		const [field, id] = destination.split('/');
		try {
			const result = await importPage(locals.db, auditContext(locals), {
				url: String(form.get('url') ?? ''),
				tagId: Number(form.get('tagId')),
				page: Number(form.get('page') ?? 1),
				category: parsed.category,
				links: destination ? { [field]: id } : {}
			});
			return { ...result, destination, category: parsed.category };
		} catch (cause) {
			if (cause instanceof PaperlessError) return fail(400, { message: cause.message });
			throw cause;
		}
	},
	disconnect: async ({ locals }) => {
		owner(locals);
		await disconnect(locals.db, auditContext(locals));
		return { disconnected: true };
	}
};
