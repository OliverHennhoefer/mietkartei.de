import { auditContext, requireOwner } from '#lib/server/session.ts';
import { taxPackageZip } from '#lib/server/tax-package/archive.ts';
import { packageYear } from '../year';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ locals, url }) => {
	requireOwner(locals);
	const { year } = packageYear(url);
	const body = await taxPackageZip(locals.db, auditContext(locals), year);
	return new Response(body, {
		headers: {
			'Content-Type': 'application/zip',
			'Content-Encoding': 'identity',
			'Content-Disposition': `attachment; filename="Steuerberaterpaket-${year}.zip"`,
			'Cache-Control': 'private, no-store'
		}
	});
};
