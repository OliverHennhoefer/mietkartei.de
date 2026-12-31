import { and, eq, inArray } from 'drizzle-orm';
import { ZipPassThrough } from 'fflate';
import { formatDate, today } from '../dates';
import type { PdfColumn } from '../domain/letters';
import { periodLabel, type PropertyItem } from '../domain/statement';
import { formatCents, proRata } from '../money';
import type { Database } from './db';
import { selectInChunks } from './db/batch';
import { documents } from './db/schema';
import { receiptLinks } from './document-cost-items';
import { renderReport, type Report } from './pdf';
import { getStatement } from './statements';
import { getStorage, hasStoredObject, type Storage } from './storage';
import { createZipStream, sanitizeFilename } from './zip';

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
	const links = receiptLinks(db);
	const rows = await selectInChunks(itemIds, (group) =>
		db
			.select({
				id: documents.id,
				name: documents.name,
				storageKey: documents.storageKey,
				costItemId: links.costItemId
			})
			.from(documents)
			.innerJoin(
				links,
				and(eq(links.documentId, documents.id), eq(links.accountId, documents.accountId))
			)
			.where(and(eq(documents.accountId, accountId), inArray(links.costItemId, group)))
	);
	return rows.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : 1));
}

const allocableIds = (items: readonly PropertyItem[]) =>
	items
		.filter((item) => item.allocable && !item.opening && !item.receiptId)
		.map((item) => item.itemId);

/** How many documents the Belegpaket of these items holds. */
export async function receiptCount(
	db: Database,
	accountId: string,
	items: readonly PropertyItem[]
): Promise<number> {
	return (await receiptCoverage(db, accountId, items)).count;
}

/** Missing attachments refer to the same bills as the ZIP. A split bill needs just one file.
 * Only building the ZIP actually reads storage. */
export async function receiptCoverage(
	db: Database,
	accountId: string,
	items: readonly PropertyItem[]
) {
	const ids = allocableIds(items);
	const rows = await receiptDocuments(db, accountId, ids);
	const attached = new Set(rows.map((row) => row.costItemId));
	return {
		count: new Set(rows.map((row) => row.id)).size,
		missing: ids.filter((id) => !attached.has(id))
	};
}

/** A file name for every system: path separators and reserved characters become underscores. */
function safeName(name: string): string {
	return sanitizeFilename(name, 'Beleg');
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
	// Older approvals have no invoice snapshots. Keep their original columns and numbering.
	const showReceipts = items.some((item) => item.receipt);
	const columns: PdfColumn[] = showReceipts
		? [
				{ label: 'Nr.', width: 0.06 },
				{ label: 'Kostenart und Beleg', width: 0.26 },
				{ label: 'Rechnungs-\nbetrag', align: 'right', width: 0.15 },
				{ label: 'Tage', align: 'right', width: 0.14 },
				{ label: 'Kosten im Zeitraum', align: 'right', width: 0.15 },
				{ label: 'Datei' }
			]
		: [
				{ label: 'Nr.', width: 0.06 },
				{ label: 'Beleg', width: 0.3 },
				{ label: 'Kostenart', width: 0.26 },
				{ label: 'Kosten', align: 'right', width: 0.13 },
				{ label: 'Datei' }
			];
	const rows = await receiptDocuments(db, accountId, allocableIds(items));
	// Opened on the first document, so a package without documents needs no storage.
	let storage = options.storage;

	const entries: { path: string; storageKey: string }[] = [];
	const tableRows: string[][] = [];
	const byItem = Map.groupBy(rows, (row) => row.costItemId);
	const included = new Map<string, string>();
	let count = 0;
	let missing = 0;
	for (const [index, item] of items.entries()) {
		const number = String(index + 1).padStart(2, '0');
		const own = byItem.get(item.itemId) ?? [];
		const names: string[] = [];
		for (const [position, document] of own.entries()) {
			const first = included.get(document.id);
			if (first) {
				names.push(`${document.name} (siehe Beleg ${first})`);
				continue;
			}
			included.set(document.id, number);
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
		// A separate portion (e.g. heating electricity) refers back to the original invoice.
		const receipt = item.receiptId ? undefined : item.receipt;
		const adjusted =
			receipt && item.total !== proRata(receipt.amount, receipt.periodDays, receipt.days);
		const costCell = adjusted
			? `${formatCents(item.total)}\n${item.co2?.fromStock ? 'davon verbraucht' : 'Teilbetrag'}`
			: formatCents(item.total);
		tableRows.push([
			number,
			...(showReceipts
				? [
						[
							item.categoryName,
							item.description !== item.categoryName && item.description,
							receipt && `${formatDate(receipt.start)} – ${formatDate(receipt.end)}`
						]
							.filter(Boolean)
							.join('\n'),
						receipt ? formatCents(receipt.amount) : '',
						receipt ? `${receipt.periodDays} von ${receipt.days}` : ''
					]
				: [item.description, item.categoryName]),
			costCell,
			item.receiptId
				? `siehe Beleg ${items.findIndex((other) => other.itemId === item.receiptId) + 1}`
				: item.opening
					? 'Übertrag aus dem Vorrat'
					: names.length > 0
						? names.join('\n')
						: 'kein Beleg hinterlegt'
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
					columns,
					rows: tableRows,
					footer: [
						'',
						'Summe',
						'',
						...(showReceipts ? [''] : []),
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
	const body = createZipStream(({ zip, stream }) => {
		let wroteOverview = false;
		let next = 0;

		return {
			async step() {
				if (!wroteOverview) {
					wroteOverview = true;
					const file = new ZipPassThrough(RECEIPTS_OVERVIEW);
					zip.add(file);
					file.push(overview, true);
					return;
				}
				if (next < entries.length) {
					const entry = entries[next++];
					const object = await storage!.get(entry.storageKey);
					if (!object) return;
					stream(entry.path, object.body);
					return;
				}
				zip.end();
			}
		};
	});

	return {
		filename: `Belege Betriebskostenabrechnung ${label} ${safeName(view.property.name)}.zip`,
		body,
		files: count,
		missing
	};
}
