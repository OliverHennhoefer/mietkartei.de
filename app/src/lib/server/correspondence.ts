import { and, asc, desc, eq, isNotNull } from 'drizzle-orm';
import { today, formatDate } from '../dates';
import { contactOrder, greeting, leaseTenantName } from '../domain/addressee';
import {
	changedLetterData,
	draftError,
	MAX_LETTERS,
	mergeLetter,
	type LetterDraft,
	type Recipient
} from '../domain/correspondence';
import { sha256Hex } from '../encoding';
import { addressLines, landlordAddress } from './accounts';
import { auditEntry, type AuditContext } from './audit';
import type { Database } from './db';
import { insertInChunks, runBatch } from './db/batch';
import { documents, letterTemplates } from './db/schema';
import { indexDocumentBytes } from './document-text';
import { fitsDocumentQuota, MAX_DOCUMENT_BYTES } from './documents';
import { activePropertyLeases, isPartyOn } from './leases';
import { renderLetter } from './pdf';
import { assertQuota } from './quotas';
import { recipientLines } from './rent-adjustments';
import { getStorage, storageKey } from './storage';
import { createZipStream, sanitizeFilename } from './zip';

export function listTemplates(db: Database, accountId: string) {
	return db
		.select({
			id: letterTemplates.id,
			name: letterTemplates.name,
			subject: letterTemplates.subject,
			body: letterTemplates.body
		})
		.from(letterTemplates)
		.where(eq(letterTemplates.accountId, accountId))
		.orderBy(asc(letterTemplates.name));
}

type Result = { ok: true; id: string } | { ok: false; message: string };

export async function saveTemplate(
	db: Database,
	context: AuditContext,
	id: string,
	name: string,
	draft: LetterDraft
): Promise<Result> {
	if (!name || name.length > 80)
		return { ok: false, message: 'Gib der Vorlage einen Namen mit höchstens 80 Zeichen.' };
	const message = draftError(draft);
	if (message) return { ok: false, message };
	const { accountId } = context;
	const templates = await db
		.select({ id: letterTemplates.id, name: letterTemplates.name })
		.from(letterTemplates)
		.where(eq(letterTemplates.accountId, accountId));
	if (id && !templates.some((t) => t.id === id))
		return { ok: false, message: 'Diese Vorlage gibt es nicht mehr.' };
	if (templates.some((t) => t.name === name && t.id !== id))
		return { ok: false, message: 'Es gibt schon eine Vorlage mit diesem Namen.' };
	if (!id) await assertQuota(db, accountId, 'letterTemplates');
	const templateId = id || crypto.randomUUID();
	await runBatch(db, [
		id
			? db
					.update(letterTemplates)
					.set({ name, ...draft })
					.where(and(eq(letterTemplates.id, id), eq(letterTemplates.accountId, accountId)))
			: db.insert(letterTemplates).values({ id: templateId, accountId, name, ...draft }),
		auditEntry(
			db,
			context,
			'letter_template',
			templateId,
			id ? 'update' : 'create',
			`Briefvorlage „${name}“ ${id ? 'geändert' : 'angelegt'}`
		)
	]);
	return { ok: true, id: templateId };
}

export async function deleteTemplate(db: Database, context: AuditContext, id: string) {
	const where = and(eq(letterTemplates.accountId, context.accountId), eq(letterTemplates.id, id));
	const [template] = await db
		.select({ name: letterTemplates.name })
		.from(letterTemplates)
		.where(where);
	if (!template) return false;
	await runBatch(db, [
		db.delete(letterTemplates).where(where),
		auditEntry(
			db,
			context,
			'letter_template',
			id,
			'delete',
			`Briefvorlage „${template.name}“ gelöscht`
		)
	]);
	return true;
}

/** Only the fields used on the sheet cross the wire. The version binds the selection to the
 * addressee, address and sender the landlord saw, including across midnight or a tenant change. */
export async function letterAudience(db: Database, accountId: string, propertyId: string) {
	const day = today();
	const [landlord, leases] = await Promise.all([
		landlordAddress(db, accountId, propertyId),
		activePropertyLeases(db, accountId, propertyId, day)
	]);
	const sender = addressLines(landlord);
	const recipients = await Promise.all(
		leases
			.filter(
				(lease) =>
					!lease.property.archivedAt && lease.parties.some((party) => isPartyOn(party, day))
			)
			.map(async (lease) => {
				const { property, tenants } = lease;
				// Older records may have only part of a mailing address. Never combine a
				// tenant's street with the postal code of a different property.
				const postal =
					contactOrder(tenants).find((t) => t.street || t.postalCode || t.city) ?? property;
				const recipient: Recipient = {
					leaseId: lease.id,
					address: postal.street && postal.postalCode && postal.city ? recipientLines(lease) : null,
					fields: {
						Anrede: greeting(tenants),
						Mieter: leaseTenantName(tenants),
						Einheit: lease.unit.name,
						Objekt: property.name,
						Adresse: `${property.street}, ${property.postalCode} ${property.city}`,
						Mietbeginn: formatDate(lease.startDate),
						Datum: formatDate(day),
						Vermieter: landlord.name
					}
				};
				return { ...recipient, version: await sha256Hex(JSON.stringify([sender, recipient])) };
			})
	);
	return { sender, complete: landlord.complete, recipients };
}

/** Resolve every recipient again in this property. One invalid selection invalidates the batch. */
export async function fileLetters(
	db: Database,
	context: AuditContext,
	propertyId: string,
	draft: LetterDraft,
	versions: (string | { leaseId: string; version: string })[]
): Promise<Result> {
	if (
		!versions.length ||
		versions.length > MAX_LETTERS ||
		new Set(versions.map((entry) => (typeof entry === 'string' ? entry : entry.version))).size !==
			versions.length
	)
		return {
			ok: false,
			message: `Wähle zwischen 1 und ${MAX_LETTERS} verschiedene Mietverträge aus.`
		};
	const { accountId } = context;
	const { sender, complete, recipients } = await letterAudience(db, accountId, propertyId);
	if (!complete)
		return { ok: false, message: 'Bitte ergänze zuerst die Absenderadresse im Profil.' };
	const selected = recipients.filter((r) =>
		versions.some((entry) =>
			typeof entry === 'string'
				? entry === r.version
				: entry.leaseId === r.leaseId && entry.version === r.version
		)
	);
	if (selected.length !== versions.length) return { ok: false, message: changedLetterData };
	const letterBatchId = crypto.randomUUID();
	const files = [];
	for (const recipient of selected) {
		const result = mergeLetter(draft, sender, recipient);
		if (!result.ok) return result;
		const bytes = await renderLetter(result.letter);
		if (bytes.byteLength > MAX_DOCUMENT_BYTES)
			return { ok: false, message: 'Ein Brief ist zu groß für die Dokumentenablage.' };
		const id = crypto.randomUUID();
		const name = sanitizeFilename(
			`${recipient.fields.Einheit} – ${recipient.fields.Mieter} – ${result.letter.subject}`,
			'Brief'
		);
		files.push({
			bytes,
			row: {
				id,
				accountId,
				letterBatchId,
				propertyId,
				leaseId: recipient.leaseId,
				name: `${Array.from(name).slice(0, 95).join('')}.pdf`,
				mimeType: 'application/pdf',
				storageKey: storageKey(accountId, id),
				size: bytes.byteLength,
				uploadedBy: context.userId
			}
		});
	}
	if (
		!(await fitsDocumentQuota(
			db,
			accountId,
			files.length,
			files.reduce((sum, file) => sum + file.row.size, 0)
		))
	)
		return {
			ok: false,
			message: 'Für diese Briefe reicht der verfügbare Dokumentenspeicher nicht aus.'
		};

	// Write the objects first, then commit all document links and log entries together. No partial
	// run is visible in the history and no PDF is automatically shared with the tenant.
	const storage = await getStorage();
	const keys: string[] = [];
	try {
		const CONCURRENCY = 6;
		for (let i = 0; i < files.length; i += CONCURRENCY) {
			const batch = files.slice(i, i + CONCURRENCY);
			keys.push(...batch.map(({ row }) => row.storageKey));
			await Promise.all(
				batch.map(({ row, bytes }) => storage.put(row.storageKey, bytes, row.mimeType))
			);
		}
		await runBatch(db, [
			...insertInChunks(
				db,
				documents,
				files.map((file) => file.row)
			),
			...files.map(({ row }) =>
				auditEntry(db, context, 'document', row.id, 'create', `Brief „${row.name}“ abgelegt`)
			)
		]);
	} catch (error) {
		await storage.deleteMany(keys).catch(() => undefined);
		throw error;
	}
	for (const { row, bytes } of files) {
		await indexDocumentBytes(db, accountId, row.id, bytes, row.mimeType);
	}
	return { ok: true, id: letterBatchId };
}

function filedLetters(accountId: string, propertyId: string) {
	return and(
		eq(documents.accountId, accountId),
		eq(documents.propertyId, propertyId),
		isNotNull(documents.letterBatchId)
	);
}

export async function letterHistory(db: Database, accountId: string, propertyId: string) {
	const rows = await db
		.select({
			id: documents.id,
			name: documents.name,
			mimeType: documents.mimeType,
			leaseId: documents.leaseId,
			createdAt: documents.createdAt,
			batchId: documents.letterBatchId
		})
		.from(documents)
		.where(filedLetters(accountId, propertyId))
		.orderBy(desc(documents.createdAt), asc(documents.name));
	const batches = new Map<string, typeof rows>();
	for (const row of rows) {
		const id = row.batchId!;
		const existing = batches.get(id);
		if (existing) existing.push(row);
		else batches.set(id, [row]);
	}
	return Array.from(batches, ([id, letters]) => ({ id, letters }));
}

export async function letterZip(
	db: Database,
	accountId: string,
	propertyId: string,
	batchId: string
) {
	const rows = await db
		.select({ storageKey: documents.storageKey, name: documents.name })
		.from(documents)
		.where(and(filedLetters(accountId, propertyId), eq(documents.letterBatchId, batchId)))
		.orderBy(asc(documents.name), asc(documents.id));
	if (!rows.length) return;
	const storage = await getStorage();
	return createZipStream(({ zip, stream }) => {
		let next = 0;
		return {
			async step() {
				const row = rows[next++];
				if (!row) return zip.end();
				const file = await storage.get(row.storageKey);
				if (!file) throw new Error('Brief fehlt im Dokumentenspeicher.');
				stream(
					`${String(next).padStart(2, '0')} ${sanitizeFilename(row.name, 'Brief.pdf')}`,
					file.body
				);
			}
		};
	});
}
