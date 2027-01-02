import { formatDate, type IsoDate } from '../dates';
import { formatArea, formatNumber } from '../format';
import { propertyKindLabels } from '../labels';
import { formatCents } from '../money';
import type { PropertyKind } from '../server/db/schema';
import type { Report } from '../server/pdf';
import type { LoanStatus } from './loans';

// Pure builder for the Bankmappe / Finanzierungs-Exposé PDF report.
// Formats portfolio KPIs, properties, active rent roll, and financing schedule
// into Report blocks rendered by renderReport (pdf-lib, Node + Cloudflare Workers).

export type BankDossierProperty = {
	id: string;
	name: string;
	address: string;
	kind: PropertyKind;
	unitCount: number;
	floorArea: number;
	acquisitionCost: number | null;
	annualBaseRent: number;
};

export type BankDossierLease = {
	leaseId: string;
	propertyName: string;
	unitName: string;
	tenants: string;
	startDate: IsoDate;
	baseRent: number;
	prepayments: number;
	warmRent: number;
	overdue: number;
	instalmentReview: boolean;
};

export type BankDossierLoan = {
	propertyName: string;
	bank: string;
	principal: number;
	annualRate: number;
	payment: number;
	fixedUntilDate: IsoDate;
	remainingBalance: number | null;
	status: LoanStatus;
};

export type BankDossier = {
	generatedAt: IsoDate;
	landlord: string;
	scopeLabel: string;
	rangeStart: IsoDate;
	rangeEnd: IsoDate;
	kpis: {
		propertyCount: number;
		unitCount: number;
		totalArea: number;
		monthlyBaseRent: number;
		annualBaseRent: number;
		vacancyRate: number | null;
		occupancyRate: number | null;
		totalArrears: number;
		totalFinancingVolume: number;
		estimatedRemainingDebt: number | null;
		annualCashflow: number;
		acquisitionCounted: number;
		grossYield: number | null;
		netYield: number | null;
	};
	properties: BankDossierProperty[];
	rentRoll: BankDossierLease[];
	loans: BankDossierLoan[];
};

const loanStatusLabels: Record<LoanStatus, string> = {
	upcoming: 'künftig',
	active: 'laufend',
	refinanced: 'abgelöst',
	repaid: 'getilgt',
	settled: 'abgelöst',
	fixation_ended: 'Zinsbindung beendet'
};

function formatPercentOrDash(value: number | null): string {
	return value === null ? '–' : `${formatNumber(value * 100, 1)} %`;
}

function moneyOrDash(cents: number | null): string {
	return cents === null ? '–' : formatCents(cents);
}

function paymentStatus(lease: BankDossierLease): string {
	if (lease.instalmentReview) return `vorläufig ${formatCents(lease.overdue)}`;
	if (lease.overdue > 0) return `Rückstand ${formatCents(lease.overdue)}`;
	return 'ausgeglichen';
}

/** Builds a clean DIN A4 Report structure for bank financing and refinancing discussions. */
export function bankDossierReport(dossier: BankDossier): Report {
	const { kpis } = dossier;
	const totalAcquisition = dossier.properties.reduce(
		(sum, row) => sum + (row.acquisitionCost ?? 0),
		0
	);
	const hasAcquisition = dossier.properties.some((row) => row.acquisitionCost !== null);
	const totalBase = dossier.rentRoll.reduce((sum, row) => sum + row.baseRent, 0);
	const totalPrepayments = dossier.rentRoll.reduce((sum, row) => sum + row.prepayments, 0);
	const totalWarm = dossier.rentRoll.reduce((sum, row) => sum + row.warmRent, 0);
	const totalOverdue = dossier.rentRoll.reduce((sum, row) => sum + row.overdue, 0);
	const activeLoans = dossier.loans.filter(
		(row) => row.status === 'active' || row.status === 'fixation_ended'
	);
	const hasInactiveLoans = activeLoans.length !== dossier.loans.length;
	const totalPayment = activeLoans.reduce((sum, row) => sum + row.payment, 0);
	const yieldScopeSuffix =
		kpis.acquisitionCounted < kpis.propertyCount
			? ` (${kpis.acquisitionCounted} von ${kpis.propertyCount} Objekten mit Kaufpreis)`
			: '';

	const blocks: Report['blocks'] = [
		{
			table: {
				title: '1. Kennzahlen im Überblick',
				columns: [
					{ label: 'Kennzahl', width: 0.64 },
					{ label: 'Wert', align: 'right', width: 0.36 }
				],
				rows: [
					['Objekte', String(kpis.propertyCount)],
					['Einheiten', String(kpis.unitCount)],
					['Gesamtfläche', kpis.totalArea > 0 ? formatArea(kpis.totalArea) : '–'],
					['Laufende Kaltmiete (monatlich)', formatCents(kpis.monthlyBaseRent)],
					['Laufende Kaltmiete (jährlich)', formatCents(kpis.annualBaseRent)],
					['Vermietungsquote', formatPercentOrDash(kpis.occupancyRate)],
					[
						`Leerstandsquote (${formatDate(dossier.rangeStart)} – ${formatDate(dossier.rangeEnd)})`,
						formatPercentOrDash(kpis.vacancyRate)
					],
					['Offene Rückstände (alle Verträge, Stichtag)', formatCents(kpis.totalArrears)],
					['Finanzierungsvolumen (ursprünglich)', formatCents(kpis.totalFinancingVolume)],
					['Geschätzte Restschuld (Stichtag)', moneyOrDash(kpis.estimatedRemainingDebt)],
					['Cashflow (12 Monate, nach Zins & Tilgung)', formatCents(kpis.annualCashflow)],
					[`Bruttomietrendite${yieldScopeSuffix}`, formatPercentOrDash(kpis.grossYield)],
					[`Nettomietrendite${yieldScopeSuffix}`, formatPercentOrDash(kpis.netYield)]
				]
			}
		}
	];

	if (dossier.properties.length > 0) {
		blocks.push({
			table: {
				title: '2. Objektportfolio',
				columns: [
					{ label: 'Objekt', width: 0.17 },
					{ label: 'Adresse', width: 0.21 },
					{ label: 'Art', width: 0.12 },
					{ label: 'Einh.', align: 'right', width: 0.07 },
					{ label: 'Fläche', align: 'right', width: 0.12 },
					{ label: 'Anschaffung', align: 'right', width: 0.16 },
					{ label: 'Kaltm. / Jahr', align: 'right', width: 0.15 }
				],
				rows: dossier.properties.map((row) => [
					row.name,
					row.address,
					propertyKindLabels[row.kind],
					String(row.unitCount),
					row.floorArea > 0 ? formatArea(row.floorArea) : '–',
					moneyOrDash(row.acquisitionCost),
					formatCents(row.annualBaseRent)
				]),
				footer: [
					'Summe',
					'',
					'',
					String(kpis.unitCount),
					kpis.totalArea > 0 ? formatArea(kpis.totalArea) : '–',
					hasAcquisition ? formatCents(totalAcquisition) : '–',
					formatCents(kpis.annualBaseRent)
				]
			}
		});
	} else {
		blocks.push({ paragraph: '2. Objektportfolio: Noch keine Objekte erfasst.' });
	}

	if (dossier.rentRoll.length > 0) {
		blocks.push({
			table: {
				title: '3. Aktuelle Mieterliste (Mietaufstellung)',
				columns: [
					{ label: 'Einheit', width: 0.16 },
					{ label: 'Mieter', width: 0.16 },
					{ label: 'Beginn', width: 0.11 },
					{ label: 'Kaltmiete', align: 'right', width: 0.14 },
					{ label: 'Vorausz.', align: 'right', width: 0.12 },
					{ label: 'Warmmiete', align: 'right', width: 0.14 },
					{ label: 'Status', align: 'right', width: 0.17 }
				],
				rows: dossier.rentRoll.map((row) => [
					`${row.unitName}\n${row.propertyName}`,
					row.tenants,
					formatDate(row.startDate),
					formatCents(row.baseRent),
					formatCents(row.prepayments),
					formatCents(row.warmRent),
					paymentStatus(row)
				]),
				footer: [
					'Summe',
					`${dossier.rentRoll.length} Verträge`,
					'',
					formatCents(totalBase),
					formatCents(totalPrepayments),
					formatCents(totalWarm),
					totalOverdue > 0 ? `Rückst. ${formatCents(totalOverdue)}` : 'ausgeglichen'
				]
			}
		});
	} else {
		blocks.push({
			paragraph: '3. Aktuelle Mieterliste: Keine laufenden Mietverträge zum Stichtag.'
		});
	}

	if (dossier.loans.length > 0) {
		blocks.push({
			table: {
				title: '4. Darlehensspiegel',
				columns: [
					{ label: 'Objekt / Bank', width: 0.22 },
					{ label: 'Urspr. Betrag', align: 'right', width: 0.15 },
					{ label: 'Zins', align: 'right', width: 0.08 },
					{ label: 'Rate / Monat', align: 'right', width: 0.14 },
					{ label: 'Zinsbind. bis', width: 0.12 },
					{ label: 'Restschuld', align: 'right', width: 0.15 },
					{ label: 'Status', align: 'right', width: 0.14 }
				],
				rows: dossier.loans.map((row) => [
					`${row.propertyName}\n${row.bank}`,
					formatCents(row.principal),
					`${formatNumber(row.annualRate, 2)} %`,
					formatCents(row.payment),
					formatDate(row.fixedUntilDate),
					moneyOrDash(row.remainingBalance),
					loanStatusLabels[row.status]
				]),
				footer: [
					hasInactiveLoans ? 'Summe (aktiv)' : 'Summe',
					formatCents(kpis.totalFinancingVolume),
					'',
					formatCents(totalPayment),
					'',
					moneyOrDash(kpis.estimatedRemainingDebt),
					''
				]
			}
		});
	} else {
		blocks.push({
			paragraph: '4. Darlehensspiegel: Keine einzelnen Darlehen erfasst.'
		});
	}

	blocks.push({
		paragraph:
			'Hinweis: Diese Bankmappe wurde aus den erfassten Bestands- und Buchungsdaten in mietkartei erzeugt. Geschätzte Restschulden basieren auf einer Annuitätenrechnung ohne Sondertilgungen. Maßgeblich für Finanzierungsgespräche sind die aktuellen Darlehenskontoauszüge und Verträge.'
	});

	return {
		title: `Bankmappe / Finanzierungs-Exposé · ${dossier.scopeLabel}`,
		subtitle: [
			...(dossier.landlord ? [`Vermieter: ${dossier.landlord}`] : []),
			`Stichtag: ${formatDate(dossier.generatedAt)} · Cashflow-Zeitraum: ${formatDate(dossier.rangeStart)} bis ${formatDate(dossier.rangeEnd)}`
		],
		blocks
	};
}
