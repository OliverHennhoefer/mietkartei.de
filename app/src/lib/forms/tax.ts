import type { TaxSelfUse } from '../domain/tax-allocation';
import type { DepreciationInput } from '../server/tax';
import { FormParser, type ParseResult, type ParseResultWithValues } from './fields';

// The property comes from the route, never from the form.

/**
 * The AfA basis: the Kaufdatum and the Anschaffungskosten each alone (the date also starts the
 * vacancy in the Auswertung, the cost is the purchase price of the Rendite), all four together for
 * the AfA; all empty removes it.
 */
export function parseDepreciation(form: FormData): ParseResult<DepreciationInput> {
	const parser = new FormParser<DepreciationInput>(form);
	const acquisitionDate = parser.date('acquisitionDate', { required: false });
	const acquisitionCost = parser.money('acquisitionCost', { required: false });
	const buildingShare = parser.number('buildingShare', { required: false, min: 0, max: 100 });
	const depreciationRate = parser.number('depreciationRate', { required: false, min: 0, max: 100 });
	const values = { acquisitionDate, acquisitionCost, buildingShare, depreciationRate };
	// Gebäudeanteil or Satz make it an AfA, and that needs all four.
	const depreciates = ['buildingShare', 'depreciationRate'].some(
		(name) => String(form.get(name) ?? '').trim() !== ''
	);
	if (depreciates && Object.values(values).some((value) => value === null)) {
		for (const [name, value] of Object.entries(values)) {
			if (value === null && !parser.errors[name as keyof DepreciationInput]) {
				parser.fail(name as keyof DepreciationInput, 'Für die AfA braucht es alle vier Angaben.');
			}
		}
	}
	return parser.result(() => values);
}

export type LoanInterestForm = { year: number; loanInterest: number | null };

/** The interest of a year; empty removes it. */
export function parseLoanInterest(form: FormData): ParseResult<LoanInterestForm> {
	const parser = new FormParser<LoanInterestForm>(form);
	const year = parser.number('year', { min: 1900, max: 2100, integer: true });
	const loanInterest = parser.money('loanInterest', { required: false });
	return parser.result(() => ({ year: year!, loanInterest }));
}

export type SelfUseForm = TaxSelfUse & { id: string | null };

export function parseSelfUse(form: FormData): ParseResultWithValues<SelfUseForm> {
	const parser = new FormParser<SelfUseForm>(form);
	const id = parser.id('id', { required: false });
	const unitId = parser.id('unitId');
	const startDate = parser.date('startDate');
	const endDate = parser.date('endDate', { required: false });
	if (startDate && endDate && endDate < startDate) {
		parser.fail('endDate', 'Das Ende muss am oder nach dem ersten Tag liegen.');
	}
	return parser.resultWithValues(() => ({ id, unitId: unitId!, startDate: startDate!, endDate }));
}

export type RentalShareForm = { year: number; rentalShare: number | null };

function percentage<T extends { rentalShare: number | null }>(parser: FormParser<T>) {
	const raw = parser.raw('rentalShare');
	if (raw && !/^\d{1,3}([,.]\d{1,2})?$/.test(raw)) {
		parser.fail('rentalShare', 'Gib den Anteil mit höchstens zwei Nachkommastellen ein.');
	}
	return parser.number('rentalShare', { required: false, max: 100 });
}

export function parseRentalShare(form: FormData): ParseResult<RentalShareForm> {
	const parser = new FormParser<RentalShareForm>(form);
	const year = parser.number('year', { min: 1900, max: 2100, integer: true });
	const rentalShare = percentage(parser);
	return parser.result(() => ({ year: year!, rentalShare }));
}

export type TreatmentForm = RentalShareForm & {
	id: string;
	kind: 'expense' | 'withdrawal';
	maintenanceYears: number | null;
	maintenanceEndYear: number | null;
};

export function parseTreatment(form: FormData): ParseResultWithValues<TreatmentForm> {
	const parser = new FormParser<TreatmentForm>(form);
	const year = parser.number('year', { min: 1900, max: 2100, integer: true });
	const id = parser.id('id');
	const kind = parser.oneOf('kind', ['expense', 'withdrawal']);
	const rentalShare = percentage(parser);
	const options = { required: false, integer: true };
	const maintenanceYears = parser.number('maintenanceYears', { ...options, min: 2, max: 5 });
	const maintenanceEndYear = parser.number('maintenanceEndYear', {
		...options,
		min: 1900,
		max: 2100
	});
	if (
		maintenanceEndYear !== null &&
		year !== null &&
		(!maintenanceYears ||
			maintenanceEndYear < year ||
			maintenanceEndYear >= year + maintenanceYears - 1)
	) {
		parser.fail(
			'maintenanceEndYear',
			'Wähle ein Jahr innerhalb der Verteilung vor dem letzten regulären Jahresbetrag.'
		);
	}
	if (maintenanceYears && rentalShare === 0) {
		parser.fail('rentalShare', 'Bei rein privater Nutzung gibt es keinen Betrag zum Verteilen.');
	}
	return parser.resultWithValues(() => ({
		year: year!,
		id: id!,
		kind: kind!,
		rentalShare,
		maintenanceYears,
		maintenanceEndYear
	}));
}
