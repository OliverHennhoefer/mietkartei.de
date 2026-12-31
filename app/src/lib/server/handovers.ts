import { and, asc, between, eq, inArray, isNotNull } from 'drizzle-orm';
import { addDays, formatDate, today, type IsoDate } from '../dates';
import { EXACT_READING_DAYS, readingNear } from '../domain/consumption';
import { protocolBlocks, protocolTitle, type HandoverContent } from '../domain/handover';
import { handoverKindLabels } from '../labels';
import { auditEntry, type AuditContext } from './audit';
import type { Database } from './db';
import { runBatch, selectInChunks } from './db/batch';
import { deleteWithDependents } from './db/dependents';
import {
	documents,
	handoverProtocols,
	meterReadings,
	meters,
	type HandoverKey,
	type HandoverKind,
	type HandoverRoom
} from './db/schema';
import { getLease, leaseLabel } from './leases';
import { meterLabel } from './operating-costs/meters';
import type { Report } from './pdf';
import { assertQuota } from './quotas';
import { formatNumber, personName } from '../format';

// Übergabeprotokolle of a lease: one for the move-in and one for the move-out. Saving one stores
// its readings as Zählerstände on its date too, where the meter has none that day yet; deleting
// the protocol keeps them, as they were read all the same.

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

/** Photos stay in the document archive. Only send the links needed to preview them. */
export function handoverPhotos(db: Database, accountId: string, leaseId: string) {
	return db
		.select({ id: documents.id, name: documents.name, handoverId: documents.handoverId })
		.from(documents)
		.where(
			and(
				eq(documents.accountId, accountId),
				eq(documents.leaseId, leaseId),
				isNotNull(documents.handoverId)
			)
		)
		.orderBy(asc(documents.createdAt), asc(documents.name));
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
	await runBatch(db, [
		previous
			? db
					.update(handoverProtocols)
					.set(values)
					.where(and(eq(handoverProtocols.accountId, accountId), eq(handoverProtocols.id, id)))
			: db.insert(handoverProtocols).values({ id, accountId, leaseId, kind, ...values }),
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

export async function deleteHandover(
	db: Database,
	context: AuditContext,
	leaseId: string,
	kind: HandoverKind
): Promise<boolean> {
	const protocol = (await listHandovers(db, context.accountId, leaseId))[kind];
	if (!protocol) return false;
	await runBatch(db, [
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

/** The protocol as a report for renderReport; undefined when the lease has none of the kind. */
export async function handoverReport(
	db: Database,
	accountId: string,
	leaseId: string,
	kind: HandoverKind
): Promise<{ report: Report; filename: string } | undefined> {
	const protocols = await listHandovers(db, accountId, leaseId);
	const protocol = protocols[kind];
	if (!protocol) return undefined;
	const lease = await getLease(db, accountId, leaseId);
	if (!lease) return undefined;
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
		blocks: protocolBlocks(content, protocols.move_in)
	};
	const names = lease.tenants.map((tenant) => tenant.lastName).join(', ') || lease.unit.name;
	return {
		report,
		filename: `${protocolTitle(kind)} ${names} ${formatDate(protocol.date)}.pdf`
	};
}
