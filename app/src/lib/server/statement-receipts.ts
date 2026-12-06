import { and, eq, inArray } from 'drizzle-orm';
import { Zip, ZipPassThrough } from 'fflate';
import { formatDate, today } from '../dates';
import { periodLabel, type PropertyItem } from '../domain/statement';
import { formatCents } from '../money';
import type { Database } from './db';
import { selectInChunks } from './db/batch';
import { documents } from './db/schema';
import { renderReport, type Report } from './pdf';
import { getStatement } from './statements';
import { getStorage, type Storage } from './storage';

// The Belegpaket of a statement: one ZIP for the tenants' Belegeinsicht (§ 259 BGB) with an
// overview PDF and the documents attached to the allocable cost items, numbered like the
// overview. Non-allocable items stay out, the tenants have no claim to see them.

export const RECEIPTS_OVERVIEW = '00 Belegübersicht.pdf';

type ReceiptDocument = { id: string; name: string; storageKey: string; costItemId: string | null };

/**
 * The documents attached to the given cost items, by name. The ids go in chunks, so a statement
 * with many items stays within D1's limit of bound parameters.
 */
async function receiptDocuments(
	db: Database,
	accountId: string,
	itemIds: string[]
): Promise<ReceiptDocument[]> {
	const rows = await selectInChunks(itemIds, (group) =>
		db
			.select({
				id: documents.id,
				name: documents.name,
				storageKey: documents.storageKey,
				costItemId: documents.costItemId
			})
			.from(documents)
			.where(and(eq(documents.accountId, accountId), inArray(documents.costItemId, group)))
	);
	return rows.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : 1));
}

const allocableIds = (items: readonly PropertyItem[]) =>
	items.filter((item) => item.allocable).map((item) => item.itemId);

/** How many documents the Belegpaket of these items holds. */
export async function receiptCount(
	db: Database,
	accountId: string,
	items: readonly PropertyItem[]
): Promise<number> {
	return (await receiptDocuments(db, accountId, allocableIds(items))).length;
}

/** A file name for every system: path separators and reserved characters become underscores. */
function safeName(name: string): string {
	return (
		Array.from(name, (char) =>
			char.charCodeAt(0) < 32 || '\\/:*?"<>|'.includes(char) ? '_' : char
		)
			.join('')
			.trim() || 'Beleg'
	);
}

async function hasStoredObject(storage: Storage, key: string): Promise<boolean> {
	if (storage.exists) return storage.exists(key);
	const object = await storage.get(key);
	if (!object) return false;
	await object.body.cancel();
	return true;
}

export type ReceiptPackage = {
	filename: string;
	body: ReadableStream<Uint8Array>;
	/** Documents in the ZIP. */
	files: number;
	/** Documents whose file is gone from storage; the overview names them. */
	missing: number;
};

/**
 * The Belegpaket of a statement, draft or approved, streamed one chunk at a time: the overview
 * first, then `01 Grundsteuer - Bescheid.pdf` and so on, one number per cost item as in the
 * overview, with `-2`, `-3` for further documents of the same item. Undefined when the statement
 * is not in the account.
 */
export async function receiptPackage(
	db: Database,
	accountId: string,
	statementId: string,
	options: { storage?: Storage } = {}
): Promise<ReceiptPackage | undefined> {
	const view = await getStatement(db, accountId, statementId);
	if (!view) return undefined;
	const items = view.result.property.items.filter((item) => item.allocable);
	const rows = await receiptDocuments(db, accountId, allocableIds(items));
	// Opened on the first document, so a package without documents needs no storage.
	let storage = options.storage;

	const entries: { path: string; storageKey: string }[] = [];
	const tableRows: string[][] = [];
	let count = 0;
	let missing = 0;
	for (const [index, item] of items.entries()) {
		const number = String(index + 1).padStart(2, '0');
		const own = rows.filter((row) => row.costItemId === item.itemId);
		const names: string[] = [];
		for (const [position, document] of own.entries()) {
			storage ??= await getStorage();
			if (!(await hasStoredObject(storage, document.storageKey))) {
				missing++;
				names.push(`${document.name} (Datei fehlt)`);
				continue;
			}
			const suffix = position > 0 ? `-${position + 1}` : '';
			const path = `${number}${suffix} ${safeName(item.categoryName)} - ${safeName(document.name)}`;
			entries.push({ path, storageKey: document.storageKey });
			names.push(document.name);
			count++;
		}
		tableRows.push([
			number,
			item.description,
			item.categoryName,
			formatCents(item.total),
			names.length > 0 ? names.join('\n') : 'kein Beleg hinterlegt'
		]);
	}

	const label = periodLabel(view.statement.periodStart, view.statement.periodEnd);
	const draft = view.statement.status === 'draft';
	const report: Report = {
		title: `Belegübersicht zur Betriebskostenabrechnung ${label}`,
		subtitle: [
			view.property.name,
			`Zeitraum ${formatDate(view.statement.periodStart)} – ${formatDate(view.statement.periodEnd)}` +
				(draft ? ' · Entwurf' : ''),
			`Stand ${formatDate(today())}`
		],
		blocks: [
			{
				paragraph:
					'Diese Übersicht nennt jede umgelegte Kostenart der Abrechnung mit ihrem Beleg. Die Nummer vorn ist auch der Anfang des Dateinamens in diesem Paket.'
			},
			{
				table: {
					columns: [
						{ label: 'Nr.', width: 0.06 },
						{ label: 'Beleg', width: 0.3 },
						{ label: 'Kostenart', width: 0.26 },
						{ label: 'Kosten', align: 'right', width: 0.13 },
						{ label: 'Datei' }
					],
					rows: tableRows,
					footer: [
						'',
						'Summe',
						'',
						formatCents(items.reduce((sum, item) => sum + item.total, 0)),
						''
					]
				}
			},
			...(missing > 0
				? [
						{
							paragraph:
								missing === 1
									? 'Zu einem Beleg fehlt die Datei im Speicher; er ist nicht in diesem Paket.'
									: `Zu ${missing} Belegen fehlt die Datei im Speicher; sie sind nicht in diesem Paket.`
						}
					]
				: [])
		]
	};
	const overview = await renderReport(report);

	// Stream the archive chunk by chunk (like exportZip), so large receipt bundles stay well
	// within the Worker's memory limit. Documents are mostly PDFs and photos, already compressed:
	// stored, not deflated.
	const pending: Uint8Array[] = [];
	let finished = false;
	let failure: Error | undefined;
	const zip = new Zip((error, piece, final) => {
		if (error) failure = error;
		else pending.push(piece);
		if (final) finished = true;
	});
	let wroteOverview = false;
	let next = 0;
	let current:
		{ file: ZipPassThrough; reader: ReadableStreamDefaultReader<Uint8Array> } | undefined;

	async function step(): Promise<void> {
		if (!wroteOverview) {
			wroteOverview = true;
			const file = new ZipPassThrough(RECEIPTS_OVERVIEW);
			zip.add(file);
			file.push(overview, true);
			return;
		}
		if (current) {
			const { done, value } = await current.reader.read();
			if (done) {
				current.file.push(new Uint8Array(0), true);
				current = undefined;
			} else {
				current.file.push(value);
			}
			return;
		}
		if (next < entries.length) {
			const entry = entries[next++];
			const object = await storage!.get(entry.storageKey);
			if (!object) return;
			const file = new ZipPassThrough(entry.path);
			zip.add(file);
			current = { file, reader: object.body.getReader() };
			return;
		}
		zip.end();
	}

	const body = new ReadableStream<Uint8Array>(
		{
			async pull(controller) {
				try {
					while (pending.length === 0 && !finished && !failure) await step();
				} catch (error) {
					await current?.reader.cancel(error).catch(() => undefined);
					current = undefined;
					zip.terminate();
					controller.error(error);
					return;
				}
				if (failure) {
					await current?.reader.cancel(failure).catch(() => undefined);
					current = undefined;
					controller.error(failure);
					return;
				}
				for (const piece of pending.splice(0)) controller.enqueue(piece);
				if (finished) controller.close();
			},
			async cancel(reason) {
				await current?.reader.cancel(reason);
				current = undefined;
				zip.terminate();
			}
		},
		{ highWaterMark: 0 }
	);

	return {
		filename: `Belege Betriebskostenabrechnung ${label} ${safeName(view.property.name)}.zip`,
		body,
		files: count,
		missing
	};
}
