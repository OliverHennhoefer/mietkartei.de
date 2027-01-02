import { and, asc, between, eq, inArray, isNotNull, isNull, notInArray, or } from 'drizzle-orm';
import { addDays, formatDate, today, type IsoDate } from '../dates';
import { EXACT_READING_DAYS, readingNear } from '../domain/consumption';
import { storedMimeType } from '../domain/documents';
import {
	HANDOVER_SIGNATURE_CATEGORIES,
	handoverSignatureCategoryValues,
	handoverSignatureRoleOf,
	protocolBlocks,
	protocolTitle,
	type HandoverContent,
	type HandoverSignatureRole
} from '../domain/handover';
import { handoverKindLabels } from '../labels';
import { auditEntry, type AuditContext } from './audit';
import type { Database } from './db';
import { runBatch, selectInChunks } from './db/batch';
import { deleteWithDependents } from './db/dependents';
import { discardFiles } from './document-safety';
import {
	documents,
	handoverProtocols,
	meterReadings,
	meters,
	type HandoverKey,
	type HandoverKind,
	type HandoverRoom
} from './db/schema';
import { deleteDocument, storeDocument } from './documents';
import { getLease, leaseLabel } from './leases';
import { meterLabel } from './operating-costs/meters';
import {
	MAX_EMBED_IMAGE_BYTES,
	MAX_EMBED_IMAGES,
	MAX_TOTAL_EMBED_BYTES,
	type Report,
	type ReportImage,
	type ReportSignature
} from './pdf';
import { assertQuota } from './quotas';
import { getStorage, type Storage } from './storage';
import { formatNumber, personName } from '../format';

// Übergabeprotokolle of a lease: one for the move-in and one for the move-out. Saving one stores
// its readings as Zählerstände on its date too, where the meter has none that day yet; deleting
// the protocol keeps them, as they were read all the same.

export const MAX_SIGNATURE_BYTES = 2 * 1024 * 1024;

export type HandoverRow = typeof handoverProtocols.$inferSelect;

export type HandoverInput = {
	date: IsoDate;
	attendees: string | null;
	rooms: HandoverRoom[];
	keys: HandoverKey[];
	/** Values by meter id. Omit on partial edits to keep the historical snapshot. */
	readings?: Record<string, number>;
	notes: string | null;
};

export type HandoverResult = { ok: true; id: string } | { ok: false; message: string };

/** Photos stay in the document archive, excluding captured signature PNGs. */
export function handoverPhotos(db: Database, accountId: string, leaseId: string) {
	return db
		.select({ id: documents.id, name: documents.name, handoverId: documents.handoverId })
		.from(documents)
		.where(
			and(
				eq(documents.accountId, accountId),
				eq(documents.leaseId, leaseId),
				isNotNull(documents.handoverId),
				or(
					isNull(documents.category),
					notInArray(documents.category, handoverSignatureCategoryValues)
				)
			)
		)
		.orderBy(asc(documents.createdAt), asc(documents.name));
}

/** Captured landlord/tenant signature PNGs linked to protocols of this lease. */
export async function handoverSignatures(db: Database, accountId: string, leaseId: string) {
	const rows = await db
		.select({
			id: documents.id,
			name: documents.name,
			category: documents.category,
			handoverId: documents.handoverId,
			createdAt: documents.createdAt
		})
		.from(documents)
		.where(
			and(
				eq(documents.accountId, accountId),
				eq(documents.leaseId, leaseId),
				isNotNull(documents.handoverId),
				inArray(documents.category, handoverSignatureCategoryValues)
			)
		)
		.orderBy(asc(documents.createdAt), asc(documents.name));
	return rows.flatMap((row) => {
		const role = handoverSignatureRoleOf(row.category);
		return role && row.handoverId ? [{ ...row, handoverId: row.handoverId, role }] : [];
	});
}

/** The protocols of the lease by kind. */
export async function listHandovers(
	db: Database,
	accountId: string,
	leaseId: string
): Promise<Partial<Record<HandoverKind, HandoverRow>>> {
	const rows = await db
		.select()
		.from(handoverProtocols)
		.where(and(eq(handoverProtocols.accountId, accountId), eq(handoverProtocols.leaseId, leaseId)));
	return Object.fromEntries(rows.map((row) => [row.kind, row]));
}

/** The meters of the lease's units in place on the day, or all of them without a day. */
export async function handoverMeters(
	db: Database,
	accountId: string,
	unitIds: string[],
	date?: IsoDate
) {
	if (unitIds.length === 0) return [];
	const rows = await db
		.select()
		.from(meters)
		.where(and(eq(meters.accountId, accountId), inArray(meters.unitId, unitIds)));
	return rows.filter(
		(meter) =>
			!date ||
			((meter.installedAt === null || meter.installedAt <= date) &&
				(meter.removedAt === null || meter.removedAt >= date))
	);
}

/** The nearest reading within the statement's three-day window, including manual readings. */
export async function handoverReadings(
	db: Database,
	accountId: string,
	meterIds: string[],
	date: IsoDate
) {
	const rows = await selectInChunks(meterIds, (ids) =>
		db
			.select({
				id: meterReadings.id,
				meterId: meterReadings.meterId,
				readAt: meterReadings.readAt,
				value: meterReadings.value,
				estimated: meterReadings.estimated
			})
			.from(meterReadings)
			.where(
				and(
					eq(meterReadings.accountId, accountId),
					inArray(meterReadings.meterId, ids),
					between(
						meterReadings.readAt,
						addDays(date, -EXACT_READING_DAYS),
						addDays(date, EXACT_READING_DAYS)
					)
				)
			)
	);
	const grouped = Map.groupBy(rows, (row) => row.meterId);
	return new Map(Array.from(grouped, ([id, group]) => [id, readingNear(group, date)]));
}

/** A later meter correction must not silently change a signed protocol.
 * Only a different reading on the very same day contradicts it. */
export async function handoverConflicts(
	db: Database,
	accountId: string,
	protocol: Pick<HandoverRow, 'date' | 'readings'> | undefined
) {
	if (!protocol?.readings.length) return [];
	const known = await handoverReadings(
		db,
		accountId,
		protocol.readings.map((row) => row.meterId),
		protocol.date
	);
	return protocol.readings
		.filter((row) => {
			const stored = known.get(row.meterId);
			return stored?.readAt === protocol.date && (stored.estimated || stored.value !== row.value);
		})
		.map((row) => row.label);
}

/** Creates or replaces a protocol. Undefined when the lease is not in the account. */
export async function saveHandover(
	db: Database,
	context: AuditContext,
	leaseId: string,
	kind: HandoverKind,
	input: HandoverInput
): Promise<HandoverResult | undefined> {
	const { accountId } = context;
	const lease = await getLease(db, accountId, leaseId);
	if (!lease) return undefined;
	if (input.date > today()) {
		return { ok: false, message: 'Das Protokoll kann nicht in der Zukunft liegen.' };
	}
	const existing = await listHandovers(db, accountId, leaseId);
	if (kind === 'move_out' && existing.move_in && input.date < existing.move_in.date) {
		return {
			ok: false,
			message: `Der Auszug kann nicht vor dem Einzug am ${formatDate(existing.move_in.date)} liegen.`
		};
	}
	if (kind === 'move_in' && existing.move_out && input.date > existing.move_out.date) {
		return {
			ok: false,
			message: `Der Einzug kann nicht nach dem Auszug am ${formatDate(existing.move_out.date)} liegen.`
		};
	}
	const unitIds = [lease.unitId, ...lease.extraUnits.map((unit) => unit.id)];
	const previous = existing[kind];
	// A correction to the text is not a new meter observation. Keep the original label
	// and unit even if the meter has since been replaced or renamed.
	const snapshot =
		input.readings === undefined && previous?.date === input.date ? previous.readings : undefined;
	const submitted = input.readings ?? {};
	const available = snapshot ? [] : await handoverMeters(db, accountId, unitIds, input.date);
	// A reading for a meter not in use on the day would be lost: the form showed other meters.
	const inUse = new Set(available.map((meter) => meter.id));
	if (Object.keys(submitted).some((meterId) => !inUse.has(meterId))) {
		return {
			ok: false,
			message: `Am ${formatDate(input.date)} sind andere Zähler in Betrieb. Prüfe die Zählerstände und speichere erneut.`
		};
	}
	const readings =
		snapshot ??
		available
			.filter((meter) => submitted[meter.id] !== undefined)
			.map((meter) => ({
				meterId: meter.id,
				label: meterLabel(meter),
				value: submitted[meter.id],
				unit: meter.unit
			}));
	// A second handover on the same day may confirm an existing reading. A different value
	// would silently put one figure on the signed protocol and another on the statement.
	const known = await handoverReadings(
		db,
		accountId,
		readings.map((row) => row.meterId),
		input.date
	);
	const missing = [];
	for (const reading of readings) {
		const stored = known.get(reading.meterId);
		if (stored?.readAt !== input.date) {
			if (!snapshot) missing.push(reading);
		} else if (stored.estimated || stored.value !== reading.value) {
			return {
				ok: false,
				message: `Für ${reading.label} ist am ${formatDate(input.date)} bereits ${formatNumber(stored.value, 6)} ${reading.unit}${stored.estimated ? ' (geschätzt)' : ''} erfasst. Prüfe den Stand unter „Zähler“ im Objekt und korrigiere ihn dort, falls nötig.`
			};
		}
	}
	if (missing.length > 0) await assertQuota(db, accountId, 'meterReadings', missing.length);

	const values = {
		date: input.date,
		attendees: input.attendees,
		rooms: input.rooms,
		keys: input.keys,
		readings,
		notes: input.notes
	};
	const id = previous?.id ?? crypto.randomUUID();
	const label = `Übergabeprotokoll ${handoverKindLabels[kind]} vom ${formatDate(input.date)}`;
	const sigWhere = previous ? protocolSignaturesWhere(accountId, leaseId, id) : undefined;
	const hadSignatures = previous
		? (await db.select({ id: documents.id }).from(documents).where(sigWhere)).length > 0
		: false;
	await runBatch(db, [
		previous
			? db
					.update(handoverProtocols)
					.set(values)
					.where(and(eq(handoverProtocols.accountId, accountId), eq(handoverProtocols.id, id)))
			: db.insert(handoverProtocols).values({ id, accountId, leaseId, kind, ...values }),
		...(hadSignatures
			? [
					discardFiles(db, sigWhere),
					...deleteWithDependents(db, documents, sigWhere),
					auditEntry(
						db,
						context,
						'lease',
						leaseId,
						'delete',
						`Digitale Unterschriften von ${label} nach Änderung entfernt`
					)
				]
			: []),
		...missing.map((reading) =>
			db.insert(meterReadings).values({
				accountId,
				meterId: reading.meterId,
				readAt: input.date,
				value: reading.value,
				note: label
			})
		),
		auditEntry(
			db,
			context,
			'lease',
			leaseId,
			previous ? 'update' : 'create',
			`${label} ${previous ? 'geändert' : 'angelegt'}`
		)
	]);
	return { ok: true, id };
}

function protocolSignaturesWhere(accountId: string, leaseId: string, protocolId: string) {
	return and(
		eq(documents.accountId, accountId),
		eq(documents.leaseId, leaseId),
		eq(documents.handoverId, protocolId),
		inArray(documents.category, handoverSignatureCategoryValues)
	);
}

export async function deleteHandover(
	db: Database,
	context: AuditContext,
	leaseId: string,
	kind: HandoverKind
): Promise<boolean> {
	const protocol = (await listHandovers(db, context.accountId, leaseId))[kind];
	if (!protocol) return false;
	const sigWhere = protocolSignaturesWhere(context.accountId, leaseId, protocol.id);
	const hadSignatures =
		(await db.select({ id: documents.id }).from(documents).where(sigWhere)).length > 0;
	await runBatch(db, [
		...(hadSignatures
			? [
					discardFiles(db, sigWhere),
					...deleteWithDependents(db, documents, sigWhere),
					auditEntry(
						db,
						context,
						'lease',
						leaseId,
						'delete',
						`Digitale Unterschriften von Übergabeprotokoll ${handoverKindLabels[kind]} vom ${formatDate(protocol.date)} gelöscht`
					)
				]
			: []),
		...deleteWithDependents(
			db,
			handoverProtocols,
			and(eq(handoverProtocols.accountId, context.accountId), eq(handoverProtocols.id, protocol.id))
		),
		auditEntry(
			db,
			context,
			'lease',
			leaseId,
			'delete',
			`Übergabeprotokoll ${handoverKindLabels[kind]} vom ${formatDate(protocol.date)} gelöscht`
		)
	]);
	return true;
}

const signatureDateFormatter = new Intl.DateTimeFormat('de-DE', {
	dateStyle: 'medium',
	timeStyle: 'short',
	timeZone: 'Europe/Berlin'
});

const photoDateFormatter = new Intl.DateTimeFormat('de-DE', {
	day: '2-digit',
	month: '2-digit',
	year: 'numeric',
	timeZone: 'Europe/Berlin'
});

function formatSignatureTime(date: Date): string {
	return `${signatureDateFormatter.format(date)} Uhr`;
}

async function readStorageBytes(storage: Storage, key: string): Promise<Uint8Array | undefined> {
	const object = await storage.get(key);
	if (!object) return undefined;
	return new Uint8Array(await new Response(object.body).arrayBuffer());
}

/**
 * Stores or replaces the landlord/tenant PNG signature linked to a handover protocol.
 * Stores the new file first so an existing signature is never lost if storage or quota fails.
 */
export async function saveHandoverSignature(
	db: Database,
	context: AuditContext,
	leaseId: string,
	kind: HandoverKind,
	role: HandoverSignatureRole,
	bytes: Uint8Array,
	options: { storage?: Storage } = {}
): Promise<HandoverResult | undefined> {
	const { accountId } = context;
	const lease = await getLease(db, accountId, leaseId);
	if (!lease) return undefined;
	const protocol = (await listHandovers(db, accountId, leaseId))[kind];
	if (!protocol) {
		return { ok: false, message: 'Speichere das Übergabeprotokoll, bevor du es unterschreibst.' };
	}
	if (bytes.byteLength === 0) {
		return { ok: false, message: 'Die Unterschrift ist leer.' };
	}
	if (bytes.byteLength > MAX_SIGNATURE_BYTES) {
		return { ok: false, message: 'Die Unterschrift ist zu groß (höchstens 2 MB).' };
	}
	if (storedMimeType('image/png', bytes) !== 'image/png') {
		return { ok: false, message: 'Die Unterschrift muss eine gültige PNG-Datei sein.' };
	}
	const category = HANDOVER_SIGNATURE_CATEGORIES[role];
	const existing = await db
		.select({ id: documents.id })
		.from(documents)
		.where(
			and(
				eq(documents.accountId, accountId),
				eq(documents.leaseId, leaseId),
				eq(documents.handoverId, protocol.id),
				eq(documents.category, category)
			)
		);
	const stored = await storeDocument(
		db,
		context,
		{
			name: `${category} ${protocolTitle(kind)}.png`,
			category,
			mimeType: 'image/png',
			bytes,
			handoverId: protocol.id,
			links: { leaseId: lease.id, propertyId: lease.property.id }
		},
		options
	);
	if (!stored.ok) {
		return {
			ok: false,
			message:
				stored.reason === 'quota'
					? 'Der Speicher dieses Kontos ist voll.'
					: 'Die Unterschrift konnte nicht gespeichert werden.'
		};
	}
	for (const old of existing) {
		await deleteDocument(db, context, old.id, options);
	}
	return { ok: true, id: stored.id };
}

/** Deletes stored PNG signature(s) for a role on a handover protocol. */
export async function deleteHandoverSignature(
	db: Database,
	context: AuditContext,
	leaseId: string,
	kind: HandoverKind,
	role: HandoverSignatureRole,
	options: { storage?: Storage } = {}
): Promise<boolean> {
	const protocol = (await listHandovers(db, context.accountId, leaseId))[kind];
	if (!protocol) return false;
	const category = HANDOVER_SIGNATURE_CATEGORIES[role];
	const existing = await db
		.select({ id: documents.id })
		.from(documents)
		.where(
			and(
				eq(documents.accountId, context.accountId),
				eq(documents.leaseId, leaseId),
				eq(documents.handoverId, protocol.id),
				eq(documents.category, category)
			)
		);
	if (!existing.length) return false;
	for (const row of existing) {
		await deleteDocument(db, context, row.id, options);
	}
	return true;
}

/** The protocol as a report for renderReport; undefined when the lease has none of the kind. */
export async function handoverReport(
	db: Database,
	accountId: string,
	leaseId: string,
	kind: HandoverKind,
	options: { storage?: Storage } = {}
): Promise<{ report: Report; filename: string } | undefined> {
	const protocols = await listHandovers(db, accountId, leaseId);
	const protocol = protocols[kind];
	if (!protocol) return undefined;
	const lease = await getLease(db, accountId, leaseId);
	if (!lease) return undefined;

	const linked = await db
		.select({
			id: documents.id,
			name: documents.name,
			category: documents.category,
			mimeType: documents.mimeType,
			size: documents.size,
			storageKey: documents.storageKey,
			createdAt: documents.createdAt
		})
		.from(documents)
		.where(
			and(
				eq(documents.accountId, accountId),
				eq(documents.leaseId, leaseId),
				eq(documents.handoverId, protocol.id)
			)
		)
		.orderBy(asc(documents.createdAt), asc(documents.name));

	const photoRows = linked.filter((row) => handoverSignatureRoleOf(row.category) === null);
	const latestSignature = new Map<HandoverSignatureRole, (typeof linked)[number]>();
	for (const row of linked) {
		const role = handoverSignatureRoleOf(row.category);
		if (role) latestSignature.set(role, row);
	}

	const hasAssets = photoRows.length > 0 || latestSignature.size > 0;
	const storage = hasAssets ? (options.storage ?? (await getStorage())) : undefined;

	const images: ReportImage[] = [];
	if (storage) {
		let embeddedCount = 0;
		let embeddedBytes = 0;
		for (const row of photoRows) {
			const date = photoDateFormatter.format(row.createdAt);
			if (row.mimeType !== 'image/jpeg' && row.mimeType !== 'image/png') {
				images.push({
					name: row.name,
					bytes: new Uint8Array(0),
					mimeType: row.mimeType,
					date,
					skipReason: 'format'
				});
				continue;
			}
			if (row.size > MAX_EMBED_IMAGE_BYTES) {
				images.push({
					name: row.name,
					bytes: new Uint8Array(0),
					mimeType: row.mimeType,
					date,
					skipReason: 'too-large'
				});
				continue;
			}
			if (embeddedCount >= MAX_EMBED_IMAGES) {
				images.push({
					name: row.name,
					bytes: new Uint8Array(0),
					mimeType: row.mimeType,
					date,
					skipReason: 'limit'
				});
				continue;
			}
			if (embeddedBytes + row.size > MAX_TOTAL_EMBED_BYTES) {
				images.push({
					name: row.name,
					bytes: new Uint8Array(0),
					mimeType: row.mimeType,
					date,
					skipReason: 'total-limit'
				});
				continue;
			}
			const bytes = await readStorageBytes(storage, row.storageKey).catch(() => undefined);
			if (!bytes) {
				images.push({
					name: row.name,
					bytes: new Uint8Array(0),
					mimeType: row.mimeType,
					date,
					skipReason: 'missing'
				});
				continue;
			}
			if (bytes.byteLength > MAX_EMBED_IMAGE_BYTES) {
				images.push({
					name: row.name,
					bytes: new Uint8Array(0),
					mimeType: row.mimeType,
					date,
					skipReason: 'too-large'
				});
				continue;
			}
			if (embeddedBytes + bytes.byteLength > MAX_TOTAL_EMBED_BYTES) {
				images.push({
					name: row.name,
					bytes: new Uint8Array(0),
					mimeType: row.mimeType,
					date,
					skipReason: 'total-limit'
				});
				continue;
			}
			embeddedCount += 1;
			embeddedBytes += bytes.byteLength;
			images.push({ name: row.name, bytes, mimeType: row.mimeType, date });
		}
	}

	const signatureSlot = async (
		role: HandoverSignatureRole,
		label: string
	): Promise<ReportSignature> => {
		const row = latestSignature.get(role);
		if (!row || !storage) return { label };
		const bytes = await readStorageBytes(storage, row.storageKey).catch(() => undefined);
		if (!bytes) return { label };
		return { label, bytes, signedAt: formatSignatureTime(row.createdAt) };
	};

	const signatures: ReportSignature[] = [
		await signatureSlot('landlord', 'Vermieter'),
		await signatureSlot('tenant', 'Mieter')
	];

	const tenants = lease.tenants.map(personName).join(', ');
	const content: HandoverContent = protocol;
	const report: Report = {
		title: protocolTitle(kind),
		subtitle: [
			leaseLabel(lease),
			...(tenants ? [`Mieter: ${tenants}`] : []),
			`Übergabe am ${formatDate(protocol.date)}`,
			...(protocol.attendees ? [`Anwesend: ${protocol.attendees}`] : [])
		],
		blocks: protocolBlocks(content, protocols.move_in, { includeSignatureLines: false }),
		signatures,
		...(images.length ? { images } : {})
	};
	const names = lease.tenants.map((tenant) => tenant.lastName).join(', ') || lease.unit.name;
	return {
		report,
		filename: `${protocolTitle(kind)} ${names} ${formatDate(protocol.date)}.pdf`
	};
}
