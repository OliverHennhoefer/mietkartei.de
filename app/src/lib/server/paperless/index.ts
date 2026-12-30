import { PAPERLESS_KEY_SECRET } from '$app/env/private';
import { and, eq, inArray } from 'drizzle-orm';
import { sha256Hex } from '../../encoding';
import { documentErrorMessage, documentName } from '../../forms/documents';
import { auditEntry, type AuditContext } from '../audit';
import type { Database } from '../db';
import { runBatch } from '../db/batch';
import { isConflictError } from '../db/errors';
import { paperlessConnections as connections, paperlessImports as imports } from '../db/schema';
import { storeDocument, type DocumentLinks } from '../documents';
import { secretBox } from '../secret-box';
import { sanitizeFilename } from '../zip';
import {
	allowedBases,
	downloadPdf,
	listTags,
	PaperlessError,
	taggedDocuments,
	trustedBase
} from './client';

const vault = secretBox('mietkartei Paperless token', () => PAPERLESS_KEY_SECRET);
// Stop the whole operation after 30 seconds, including tag pagination and slow downloads.
const remoteConnection = (baseUrl: string, token: string) => ({
	baseUrl,
	token,
	signal: AbortSignal.timeout(30000)
});
const binding = (accountId: string, baseUrl: string) => JSON.stringify([accountId, baseUrl]);

async function saved(db: Database, accountId: string) {
	const [row] = await db.select().from(connections).where(eq(connections.accountId, accountId));
	return row;
}

export async function paperlessSettings(db: Database, accountId: string) {
	const row = await saved(db, accountId);
	const bases = allowedBases();
	return {
		available: bases.length > 0 && PAPERLESS_KEY_SECRET.length >= 32,
		baseUrl: row?.baseUrl ?? (bases.length === 1 ? bases[0] : ''),
		connected: !!row,
		tagId: row?.tagId ?? null
	};
}

async function connection(db: Database, accountId: string, url: string) {
	const row = await saved(db, accountId);
	const baseUrl = trustedBase(url);
	if (!row || row.baseUrl !== baseUrl)
		throw new PaperlessError('Gib für diese Adresse ein API-Token ein.');
	const token = await vault.decrypt(binding(accountId, baseUrl), row.ciphertext);
	if (!token)
		throw new PaperlessError('Das gespeicherte Token ist nicht lesbar. Gib es erneut ein.');
	return remoteConnection(baseUrl, token);
}

/** Test first. Errors leave the last working credential intact. Never send it to a new address. */
export async function connect(db: Database, context: AuditContext, url: string, token: string) {
	const { accountId } = context;
	const baseUrl = trustedBase(url);
	if (!token) return listTags(await connection(db, accountId, baseUrl));
	if (!/^[A-Za-z0-9._~-]{1,512}$/.test(token))
		throw new PaperlessError('Prüfe das Format des API-Tokens.');
	const tags = await listTags(remoteConnection(baseUrl, token));
	const ciphertext = await vault.encrypt(binding(accountId, baseUrl), token);
	await runBatch(db, [
		db
			.insert(connections)
			.values({ accountId, baseUrl, ciphertext })
			.onConflictDoUpdate({
				target: connections.accountId,
				set: { baseUrl, ciphertext, tagId: null, createdAt: new Date() }
			}),
		auditEntry(db, context, 'account', accountId, 'update', 'Paperless-Verbindung gespeichert')
	]);
	return tags;
}

export async function disconnect(db: Database, context: AuditContext) {
	await runBatch(db, [
		db.delete(connections).where(eq(connections.accountId, context.accountId)),
		auditEntry(db, context, 'account', context.accountId, 'update', 'Paperless-Verbindung getrennt')
	]);
}

/** A page is a bounded, retryable unit. Source IDs remain stable across tags and reconnects.
 * Store the import record with the document, so a failed insert also cleans up the file. */
export async function importPage(
	db: Database,
	context: AuditContext,
	input: {
		url: string;
		tagId: number;
		page: number;
		links: DocumentLinks;
		category?: string | null;
	}
) {
	const { accountId } = context;
	const { tagId, page, links } = input;
	const remote = await connection(db, accountId, input.url);
	const tags = await listTags(remote);
	if (!tags.some((tag) => tag.id === tagId))
		throw new PaperlessError('Wähle ein verfügbares Paperless-Tag.');
	const { rows, more } = await taggedDocuments(remote, tagId, page);
	const instanceHash = await sha256Hex(remote.baseUrl);
	const source = and(eq(imports.accountId, accountId), eq(imports.instanceHash, instanceHash));
	const known = await db
		.select({ id: imports.externalId })
		.from(imports)
		.where(
			and(
				source,
				inArray(
					imports.externalId,
					rows.map((row) => row.id)
				)
			)
		);
	const seen = new Set(known.map((row) => row.id));
	const failed: string[] = [];
	let imported = 0,
		skipped = 0;
	for (const { id, title } of rows) {
		if (seen.has(id)) {
			skipped++;
			continue;
		}
		try {
			const bytes = await downloadPdf(remote, id);
			const fallback = `Paperless-${id}.pdf`;
			const name = documentName(sanitizeFilename(title, fallback), fallback);
			const result = await storeDocument(
				db,
				context,
				{ name, category: input.category, mimeType: 'application/pdf', bytes, links },
				{
					withDocument: (documentId) => [
						db.insert(imports).values({ documentId, accountId, instanceHash, externalId: id })
					]
				}
			);
			if (!result.ok) throw new PaperlessError(documentErrorMessage(result.reason));
			seen.add(id);
			imported++;
		} catch (cause) {
			if (isConflictError(cause)) {
				const [winner] = await db
					.select({ id: imports.documentId })
					.from(imports)
					.where(and(source, eq(imports.externalId, id)));
				if (winner) {
					skipped++;
					continue;
				}
			}
			if (!(cause instanceof PaperlessError)) throw cause;
			failed.push(`Nr. ${id} · ${cause.message}`);
		}
	}
	await db
		.update(connections)
		.set({ tagId })
		.where(and(eq(connections.accountId, accountId), eq(connections.baseUrl, remote.baseUrl)));
	return { tags, summary: { imported, skipped, failed, more, page, tagId } };
}
