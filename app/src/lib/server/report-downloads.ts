import { error } from '@sveltejs/kit';
import { contentDisposition } from '../domain/documents';
import type { AuditContext } from './audit';
import { datevExport, datevFile, datevFilename, getDatevNumbers } from './bank/datev';
import type { Database } from './db';
import { pdfResponse, renderReport } from './pdf';
import { getProperty } from './properties';
import { receiptPackage } from './statement-receipts';
import {
	csvResponse,
	loadTaxOverview,
	ownerTaxReport,
	taxCsv,
	taxFilename,
	taxReport
} from './tax';
import { taxPackageZip } from './tax-package/archive';
import { sanitizeFilename } from './zip';

/** Callers check access and parse dates. Both web and REST stream the same files. */
export async function propertyTaxDownload(
	db: Database,
	accountId: string,
	propertyId: string,
	year: number,
	owner: boolean,
	format: 'pdf' | 'csv',
	shareId?: string | null
) {
	const property = await getProperty(db, accountId, propertyId);
	if (!property) error(404, 'Dieses Objekt gibt es nicht.');
	const page = await loadTaxOverview(db, accountId, property, year, owner);
	if (format === 'csv')
		return csvResponse(taxCsv(property, page), taxFilename(property, year, 'csv'));
	if (shareId != null) {
		const share = page.owners?.find((row) => row.coOwnerId === shareId);
		if (!share) error(404, 'Diesen Anteil gibt es nicht.');
		const report = await ownerTaxReport(db, accountId, property, page, share);
		const filename = sanitizeFilename(
			`Anteil ${share.name} ${property.name} ${year}.pdf`,
			'Anteil.pdf'
		);
		return pdfResponse(await renderReport(report), filename);
	}
	const report = await taxReport(db, accountId, property, page);
	return pdfResponse(await renderReport(report), taxFilename(property, year, 'pdf'));
}

export async function datevDownload(
	db: Database,
	accountId: string,
	period: { from: string; to: string }
) {
	const numbers = await getDatevNumbers(db, accountId);
	if (!numbers.advisorNumber || !numbers.clientNumber) {
		error(400, 'Trage zuerst Beraternummer und Mandantennummer ein.');
	}
	const data = await datevExport(db, accountId, period.from, period.to);
	const file = datevFile(
		{ advisorNumber: numbers.advisorNumber, clientNumber: numbers.clientNumber },
		data,
		period.from,
		period.to
	);
	const filename = datevFilename(period.from, period.to);
	return new Response(file, {
		headers: {
			'Content-Type': 'text/csv; charset=windows-1252',
			'Content-Disposition': `attachment; filename="${filename}"`,
			'Cache-Control': 'private, no-store'
		}
	});
}

export async function taxPackageDownload(
	db: Database,
	context: AuditContext,
	year: number,
	includeOriginals: boolean
) {
	const body = await taxPackageZip(db, context, year, undefined, {
		includeOriginals
	});
	return new Response(body, {
		headers: {
			'Content-Type': 'application/zip',
			'Content-Encoding': 'identity',
			'Content-Disposition': `attachment; filename="Steuerberaterpaket-${year}.zip"`,
			'Cache-Control': 'private, no-store'
		}
	});
}

export async function statementReceiptsDownload(
	db: Database,
	accountId: string,
	statementId: string
) {
	const receipts = await receiptPackage(db, accountId, statementId);
	if (!receipts) error(404, 'Diese Abrechnung gibt es nicht.');
	return new Response(receipts.body, {
		headers: {
			'content-type': 'application/zip',
			'content-disposition': contentDisposition(receipts.filename),
			'cache-control': 'private, no-store'
		}
	});
}
