import { error } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { today, type IsoDate } from '../dates';
import { leaseTenantName } from '../domain/addressee';
import { bankDossierReport, type BankDossier } from '../domain/bank-dossier';
import { balanceAt, loanChains, loanStatus, loanTotals } from '../domain/loans';
import { total } from '../domain/rents';
import { addressLines, landlordAddress } from './accounts';
import { loadAnalysis } from './analysis';
import type { Database } from './db';
import { units } from './db/schema';
import { listLeases } from './leases';
import { listBalances } from './ledger';
import { listLoans } from './loans';
import { pdfResponse, renderReport } from './pdf';
import { listProperties } from './properties';
import { loadReturns, windowRange } from './returns';
import { sanitizeFilename } from './zip';

// Loads active portfolio, rent roll, return metrics, and financing data for the Bankmappe PDF.
// Excludes archived properties consistently across KPIs, yields, vacancy, and tables.

export async function loadBankDossier(
	db: Database,
	accountId: string,
	options: { propertyId?: string | null; today?: IsoDate } = {}
): Promise<BankDossier> {
	const date = options.today ?? today();
	const propertyId = options.propertyId || null;
	const range = windowRange('last12', date);
	const [landlord, propertyRows, unitRows, leaseRows, balances, loanRows, analysis, returnsPage] =
		await Promise.all([
			landlordAddress(db, accountId, propertyId ?? undefined),
			listProperties(db, accountId),
			db
				.select({
					id: units.id,
					propertyId: units.propertyId,
					floorArea: units.floorArea
				})
				.from(units)
				.where(eq(units.accountId, accountId)),
			listLeases(db, accountId),
			listBalances(db, accountId, { asOf: date }),
			listLoans(db, accountId, propertyId ?? undefined),
			loadAnalysis(db, accountId, {
				period: Number(date.slice(0, 4)),
				propertyId,
				today: date,
				excludeArchived: true,
				range
			}),
			loadReturns(db, accountId, {
				window: 'last12',
				propertyId,
				today: date,
				excludeArchived: true
			})
		]);

	const selectedProperties = propertyId
		? propertyRows.filter((row) => row.id === propertyId)
		: propertyRows;
	if (propertyId && selectedProperties.length === 0) {
		error(404, 'Dieses Objekt gibt es nicht.');
	}
	const propertyIds = new Set(selectedProperties.map((row) => row.id));
	const propertyById = new Map(selectedProperties.map((row) => [row.id, row]));
	const selectedUnits = unitRows.filter((unit) => propertyIds.has(unit.propertyId));
	const balanceByLease = new Map(balances.map((row) => [row.leaseId, row]));

	const propertyLeases = leaseRows.filter((lease) => propertyIds.has(lease.property.id));
	const activeLeases = propertyLeases.filter((lease) => lease.active);
	const propertyLeaseIds = new Set(propertyLeases.map((lease) => lease.id));

	const annualBaseByProperty = new Map<string, number>();
	for (const lease of activeLeases) {
		const current = annualBaseByProperty.get(lease.property.id) ?? 0;
		annualBaseByProperty.set(lease.property.id, current + lease.currentRent.baseRent * 12);
	}

	const dossierProperties = selectedProperties.map((property) => {
		const ownUnits = selectedUnits.filter((unit) => unit.propertyId === property.id);
		const floorArea = ownUnits.reduce((sum, unit) => sum + (unit.floorArea ?? 0), 0);
		return {
			id: property.id,
			name: property.name,
			address: `${property.street}, ${property.postalCode} ${property.city}`,
			kind: property.kind,
			unitCount: ownUnits.length,
			floorArea,
			acquisitionCost: property.acquisitionCost,
			annualBaseRent: annualBaseByProperty.get(property.id) ?? 0
		};
	});

	const rentRoll = activeLeases.map((lease) => {
		const balance = balanceByLease.get(lease.id);
		const warmRent = total(lease.currentRent);
		const prepayments = warmRent - lease.currentRent.baseRent;
		return {
			leaseId: lease.id,
			propertyName: lease.property.name,
			unitName: lease.unit.name,
			tenants: leaseTenantName(lease.tenants) || 'Mieter',
			startDate: lease.startDate,
			baseRent: lease.currentRent.baseRent,
			prepayments,
			warmRent,
			overdue: balance?.overdue ?? 0,
			instalmentReview: Boolean(balance?.instalmentReview)
		};
	});

	const loansByProperty = Map.groupBy(
		loanRows.filter((loan) => propertyIds.has(loan.propertyId)),
		(loan) => loan.propertyId
	);
	const dossierLoans = [...loansByProperty.entries()].flatMap(([pid, rows]) => {
		const propName = propertyById.get(pid)?.name ?? '';
		return loanChains(rows).flatMap((chain) =>
			chain.map((loan, index) => {
				const status = loanStatus(loan, chain[index + 1], date);
				const remainingBalance = status === 'refinanced' ? null : balanceAt(loan, date);
				return {
					propertyName: propName,
					bank: loan.bank,
					principal: loan.principal,
					annualRate: loan.annualRate,
					payment: loan.payment,
					fixedUntilDate: loan.fixedUntilDate,
					remainingBalance,
					status
				};
			})
		);
	});

	let totalFinancingVolume = 0;
	let remainingSum = 0;
	let remainingKnown = true;
	for (const property of selectedProperties) {
		const rows = loansByProperty.get(property.id) ?? [];
		if (rows.length > 0) {
			const totals = loanTotals(rows, date);
			totalFinancingVolume += totals.principal;
			if (totals.remaining === null) remainingKnown = false;
			else remainingSum += totals.remaining;
		} else if (property.loanAmount !== null) {
			totalFinancingVolume += property.loanAmount;
			remainingKnown = false;
		}
	}
	const estimatedRemainingDebt =
		totalFinancingVolume === 0 ? 0 : remainingKnown ? remainingSum : null;

	const monthlyBaseRent = activeLeases.reduce((sum, lease) => sum + lease.currentRent.baseRent, 0);
	const totalArea = dossierProperties.reduce((sum, row) => sum + row.floorArea, 0);
	const vacancyRate = analysis.totals.vacancyRate;
	const occupancyRate = vacancyRate === null ? null : Math.max(0, Math.min(1, 1 - vacancyRate));
	const totalArrears = balances
		.filter((row) => propertyLeaseIds.has(row.leaseId))
		.reduce((sum, row) => sum + row.overdue, 0);

	const scopeLabel = propertyId ? selectedProperties[0].name : 'Gesamtbestand';

	return {
		generatedAt: date,
		landlord: addressLines(landlord).join(', '),
		scopeLabel,
		rangeStart: returnsPage.range.start,
		rangeEnd: returnsPage.range.end,
		kpis: {
			propertyCount: dossierProperties.length,
			unitCount: selectedUnits.length,
			totalArea,
			monthlyBaseRent,
			annualBaseRent: monthlyBaseRent * 12,
			vacancyRate,
			occupancyRate,
			totalArrears,
			totalFinancingVolume,
			estimatedRemainingDebt,
			annualCashflow: returnsPage.totals.cashflow,
			acquisitionCounted: returnsPage.rates.counted,
			grossYield: returnsPage.rates.gross,
			netYield: returnsPage.rates.net
		},
		properties: dossierProperties,
		rentRoll,
		loans: dossierLoans
	};
}

/** Streams the generated Bankmappe PDF inline for PreviewLink and REST downloads. */
export async function bankDossierDownload(
	db: Database,
	accountId: string,
	options: { propertyId?: string | null; today?: IsoDate } = {}
): Promise<Response> {
	const dossier = await loadBankDossier(db, accountId, options);
	const bytes = await renderReport(bankDossierReport(dossier));
	const filename = sanitizeFilename(
		`Bankmappe ${dossier.scopeLabel} ${dossier.generatedAt}.pdf`,
		'Bankmappe.pdf'
	);
	return pdfResponse(bytes, filename);
}
