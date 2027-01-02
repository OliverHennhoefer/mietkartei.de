import { strToU8, ZipPassThrough } from 'fflate';
import { addressLines, landlordAddress } from '../accounts';
import { auditEntry, type AuditContext } from '../audit';
import { datevFile, datevFilename } from '../bank/datev';
import type { Database } from '../db';
import { renderReport } from '../pdf';
import { getStorage, type Storage } from '../storage';
import { taxCsv, taxReportFor } from '../tax';
import { createZipStream, sanitizeFilename } from '../zip';
import { datevManifest, type Receipt } from './receipts';
import { correctionsCsv, journalCsv, journalReport, overviewReport } from './reports';
import { reviewTaxPackage } from './review';

type Entry = [string, string | Uint8Array | ReadableStream<Uint8Array>];

/** Both archives stream one entry at a time. Even the nested Belege.zip never sits in memory. */
function archive(entries: AsyncGenerator<Entry>) {
	return createZipStream(({ zip, stream }) => ({
		async step() {
			const next = await entries.next();
			if (next.done) {
				zip.end();
				return;
			}
			const [path, body] = next.value;
			if (typeof body === 'string' || body instanceof Uint8Array) {
				const file = new ZipPassThrough(path);
				zip.add(file);
				file.push(typeof body === 'string' ? strToU8(body) : body, true);
			} else {
				stream(path, body);
			}
		},
		async cancel() {
			await entries.return(undefined);
		}
	}));
}

export async function taxPackageZip(
	db: Database,
	context: AuditContext,
	year: number,
	storage?: Storage,
	options?: { includeOriginals?: boolean }
) {
	const { accountId } = context;
	const includeOriginals = options?.includeOriginals ?? true;
	const createdAt = new Date();
	const data = await reviewTaxPackage(db, accountId, year, storage);
	const { summary, datev, reports, receipts } = data;
	const linked = receipts.filter((file) => file.guid);

	async function original(file: Receipt) {
		storage ??= await getStorage();
		const object = await storage.get(file.key);
		// If a file disappeared since the check, abort instead of delivering a dangling link.
		if (!object) throw new Error('Receipt disappeared during export');
		return object.body;
	}

	async function* datevEntries(): AsyncGenerator<Entry> {
		yield ['document.xml', datevManifest(linked, year, createdAt)];
		for (const file of linked) yield [file.filename, await original(file)];
	}

	async function* entries(): AsyncGenerator<Entry> {
		yield [
			'00 Übersicht.pdf',
			await renderReport(overviewReport(data, createdAt, includeOriginals))
		];
		yield ['Belegjournal.csv', journalCsv(data)];
		if (summary.expenses) yield ['Belegjournal.pdf', await renderReport(journalReport(data))];
		if (summary.corrections) yield ['Stornoprotokoll.csv', correctionsCsv(data)];
		for (const [index, { property, page }] of reports.entries()) {
			const number = String(index + 1).padStart(3, '0');
			const name = sanitizeFilename(property.name, 'Objekt');
			const base = `Anlage V/${number} ${[...name].slice(0, 50).join('')} ${year}`;
			const landlord = addressLines(await landlordAddress(db, accountId, property.id)).join(', ');
			yield [`${base}.pdf`, await renderReport(taxReportFor(property, page, landlord))];
			yield [`${base}.csv`, taxCsv(property, page)];
		}
		if (datev) {
			const { numbers, data, from, to } = datev;
			yield [datevFilename(from, to), datevFile(numbers, data, from, to, createdAt)];
			if (includeOriginals && linked.length) yield ['Belege.zip', archive(datevEntries())];
		}
		if (includeOriginals) {
			for (const file of receipts) {
				if (!file.guid) yield [`Originale/${file.filename}`, await original(file)];
			}
		}
		await auditEntry(
			db,
			context,
			'account',
			accountId,
			'export',
			`Steuerberaterpaket ${year} exportiert (${includeOriginals ? 'mit Originalen' : 'ohne Originale'}, DATEV-Buchungen: ${summary.bookings}, Dateien zu Ausgaben: ${summary.files}, offene Punkte: ${summary.findings.length})`
		);
	}
	return archive(entries());
}
