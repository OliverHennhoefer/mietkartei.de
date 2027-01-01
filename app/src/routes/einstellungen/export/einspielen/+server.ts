import { error, json } from '@sveltejs/kit';
import { gunzipText, restoreExport } from '#lib/server/restore.ts';
import { auditContext, requireOwner } from '#lib/server/session.ts';
import type { RequestHandler } from './$types';

/** export.json unpacked may be this large; more is not an export of a landlord's account. */
const MAX_EXPORT_JSON_BYTES = 256 * 1024 * 1024;

const messages = {
	invalid: 'Die Datei ist kein Export von mietkartei.',
	newer:
		'Der Export stammt von einer neueren Version von mietkartei. Aktualisiere zuerst diese Instanz und spiele ihn dann ein.',
	'not-empty':
		'Dein Konto enthält schon eigene Daten. Einen vollständigen Export kannst du nur in ein leeres Konto einspielen.',
	rejected:
		'Der Export ließ sich nicht einspielen. Dein Konto ist unverändert. Sind die Einträge auf dieser Instanz schon vorhanden, nutze für den Umzug eine andere Instanz. Bewahre das ursprüngliche Konto auf, bis du die übernommenen Daten und Dokumente geprüft hast.'
};

/**
 * Restores export.json, sent gzipped by the export page, which reads the ZIP in the browser and
 * sends the documents one by one afterwards ([id]). Owners only, into an empty account.
 */
export const POST: RequestHandler = async ({ locals, request, url }) => {
	requireOwner(locals);
	// Only the export page sends this; a page of another site cannot post a gzip body here.
	if (request.headers.get('origin') !== url.origin) error(403, 'Anfrage von einer fremden Seite');
	if (!request.body) error(400, messages.invalid);
	let data: unknown;
	try {
		data = JSON.parse(await gunzipText(request.body, MAX_EXPORT_JSON_BYTES));
	} catch {
		error(400, messages.invalid);
	}
	const result = await restoreExport(locals.db, auditContext(locals), data);
	if (!result.ok) {
		const named = (fields: string[]) =>
			fields.slice(0, 5).join(', ') + (fields.length > 5 ? ' und weitere' : '');
		if (result.reason === 'malformed') {
			error(
				400,
				`Der Export enthält Werte, die mietkartei so nie speichert, und wurde deshalb nicht eingespielt: ${named(result.fields)}. Wurde die Datei von Hand oder mit einem anderen Programm bearbeitet, nimm den unveränderten Export.`
			);
		}
		if (result.reason === 'quota') {
			error(
				400,
				`Der Export enthält mehr, als ein Konto haben darf: ${result.limits.join(', ')}. Bei Dokumenten sind es höchstens 2.000 mit zusammen 1 GB.`
			);
		}
		if (result.reason === 'unknown') {
			error(
				400,
				'Der Export enthält Angaben, für die diese Version keinen Platz hat, und wurde deshalb nicht eingespielt: ' +
					named(result.fields) +
					'. Stammt er von einer neueren oder abgewandelten Version von mietkartei, spiele ihn dort oder nach einem Update ein.'
			);
		}
		error(result.reason === 'not-empty' ? 409 : 400, messages[result.reason]);
	}
	return json({ rows: result.rows, documents: result.documents });
};
