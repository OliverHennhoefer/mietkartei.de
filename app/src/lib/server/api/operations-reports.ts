import { MIN_YEAR, today } from '../../dates';
import { datevPeriodOf, parseDatevNumbers } from '../../forms/bank';
import { datevExport, getDatevNumbers, setDatevNumbers } from '../bank/datev';
import { listIndexValues } from '../consumer-price-index';
import { ApiError } from './errors';
import { date, flag, id, integer, text } from './fields';
import { schema, type InputObject } from './input';
import type { Operation } from './operations';

const period = schema(
	{ from: date('First booking date.'), to: date('Last booking date in the same year.') },
	['from', 'to']
);
function periodOf(input: InputObject) {
	const result = datevPeriodOf(String(input.from), String(input.to), today());
	if (result.error) throw new ApiError(400, 'invalid_input', result.error);
	return result;
}
const year = integer('Calendar year up to and including the current year.', MIN_YEAR);
function yearOf(input: InputObject) {
	const value = Number(input.year);
	if (value > Number(today().slice(0, 4)))
		throw new ApiError(400, 'invalid_input', 'Choose a year no later than the current year.');
	return value;
}

export const reportOperations: Operation[] = [
	{
		name: 'list_consumer_price_index',
		description:
			'Returns the saved monthly Verbraucherpreisindex (VPI) values and base years, newest first. Use these to explain an index-linked rent calculation.',
		method: 'GET',
		path: '/consumer-price-index',
		scope: 'read',
		readOnly: true,
		input: schema(),
		async run({ db }) {
			return listIndexValues(db);
		}
	},
	{
		name: 'get_datev_export',
		description:
			'Previews the DATEV Buchungsstapel for an inclusive date range, including numbers, unequal account lengths and one page each of bookings and skipped transactions. Increase offset by limit while more is true. Download the EXTF file via GET /api/v1/datev/file.',
		method: 'GET',
		path: '/datev',
		scope: 'read',
		readOnly: true,
		input: {
			...period,
			properties: {
				...period.properties,
				limit: integer('Maximum rows per list, default 50.', 1, 200),
				offset: integer('Rows to skip in each list, default 0.', 0)
			}
		},
		async run({ db, caller }, input) {
			const { from, to } = periodOf(input);
			const { accountId } = caller.user;
			const [numbers, data] = await Promise.all([
				getDatevNumbers(db, accountId),
				datevExport(db, accountId, from, to)
			]);
			const offset = Number(input.offset ?? 0);
			const end = offset + Number(input.limit ?? 50);
			return {
				from,
				to,
				numbers,
				...data,
				bookingCount: data.bookings.length,
				skippedCount: data.skipped.length,
				bookings: data.bookings.slice(offset, end),
				skipped: data.skipped.slice(offset, end),
				more: end < data.bookings.length || end < data.skipped.length
			};
		}
	},
	{
		name: 'set_datev_numbers',
		description:
			'Sets the DATEV advisor and client numbers for the account. Requires owner management access.',
		method: 'POST',
		path: '/datev/numbers',
		scope: 'manage',
		ownerOnly: true,
		readOnly: false,
		input: schema(
			{
				advisorNumber: text('Beraternummer from 1001 to 9999999.', 7),
				clientNumber: text('Mandantennummer from 1 to 99999.', 5)
			},
			['advisorNumber', 'clientNumber']
		),
		async run({ db, caller }, input) {
			const form = new FormData();
			form.set('advisorNumber', String(input.advisorNumber));
			form.set('clientNumber', String(input.clientNumber));
			const parsed = parseDatevNumbers(form);
			if (!parsed.ok)
				throw new ApiError(400, 'invalid_input', Object.values(parsed.errors).join(' '));
			await setDatevNumbers(
				db,
				{ accountId: caller.user.accountId, userId: caller.user.id },
				parsed.data
			);
			return parsed.data;
		}
	},
	{
		name: 'download_datev_export',
		description:
			'Downloads the DATEV Buchungsstapel in Windows-1252 EXTF format for a single financial year.',
		method: 'GET',
		path: '/datev/file',
		scope: 'read',
		readOnly: true,
		restOnly: true,
		input: period,
		async run({ db, caller }, input) {
			const { datevDownload } = await import('../report-downloads');
			return datevDownload(db, caller.user.accountId, periodOf(input));
		}
	},
	{
		name: 'get_tax_package_review',
		description:
			'Reviews the Steuerberaterpaket for the year, with missing receipts, conflicts and counts. Only the account owner may review it. The ZIP requires a separate export key.',
		method: 'GET',
		path: '/tax-package',
		scope: 'read',
		ownerOnly: true,
		readOnly: true,
		input: schema({ year }, ['year']),
		async run({ db, caller }, input) {
			const { reviewTaxPackage } = await import('../tax-package/review');
			return (await reviewTaxPackage(db, caller.user.accountId, yearOf(input))).summary;
		}
	},
	{
		name: 'download_tax_package',
		description:
			'Streams a Steuerberaterpaket ZIP. Owner export key required. Includes original receipts by default.',
		method: 'GET',
		path: '/tax-package/file',
		scope: 'export',
		ownerOnly: true,
		readOnly: true,
		restOnly: true,
		input: schema(
			{ year, includeOriginals: flag('Include original receipt documents (default true).') },
			['year']
		),
		async run({ db, caller }, input) {
			const { taxPackageDownload } = await import('../report-downloads');
			return taxPackageDownload(
				db,
				{ accountId: caller.user.accountId, userId: caller.user.id },
				yearOf(input),
				input.includeOriginals !== false
			);
		}
	},
	...(['csv', 'pdf'] as const).map((format): Operation => ({
		name: `download_tax_${format}`,
		description: `Downloads a property's Anlage V overview for one year in ${format.toUpperCase()} format.`,
		method: 'GET',
		path: `/properties/{id}/tax/${format}`,
		scope: 'read',
		readOnly: true,
		restOnly: true,
		input: schema(
			{
				id: id('property'),
				year,
				...(format === 'pdf'
					? {
							coOwnerId: id(
								'co-owner whose private tax sheet to download, requires the account owner and manage scope'
							)
						}
					: {})
			},
			['id', 'year']
		),
		async run({ db, caller }, input) {
			// Unlike the overview, an individual sheet contains private tax and DATEV numbers.
			if (
				input.coOwnerId !== undefined &&
				(caller.user.role !== 'owner' || caller.scope !== 'manage')
			) {
				throw new ApiError(
					403,
					'forbidden',
					'Individual tax sheets require an owner key with manage access.'
				);
			}
			const { propertyTaxDownload } = await import('../report-downloads');
			return propertyTaxDownload(
				db,
				caller.user.accountId,
				String(input.id),
				yearOf(input),
				caller.user.role === 'owner',
				format,
				input.coOwnerId as string | undefined
			);
		}
	})),
	{
		name: 'download_statement_receipts',
		description:
			'Streams the Belegpaket for an operating cost statement, including the overview and linked receipts.',
		method: 'GET',
		path: '/statements/{id}/receipts',
		scope: 'read',
		readOnly: true,
		restOnly: true,
		input: schema({ id: id('statement') }, ['id']),
		async run({ db, caller }, input) {
			const { statementReceiptsDownload } = await import('../report-downloads');
			return statementReceiptsDownload(db, caller.user.accountId, String(input.id));
		}
	},
	{
		name: 'download_bank_dossier',
		description:
			'Downloads the Bankmappe / Finanzierungs-Exposé PDF summarizing portfolio KPIs, properties, active rent roll, and financing schedule. Optionally pass propertyId to limit to one property.',
		method: 'GET',
		path: '/analysis/bank-dossier/pdf',
		scope: 'read',
		readOnly: true,
		restOnly: true,
		input: schema({ propertyId: id('property') }),
		async run({ db, caller }, input) {
			const { bankDossierDownload } = await import('../bank-dossier');
			return bankDossierDownload(db, caller.user.accountId, {
				propertyId: input.propertyId ? String(input.propertyId) : null
			});
		}
	}
];
