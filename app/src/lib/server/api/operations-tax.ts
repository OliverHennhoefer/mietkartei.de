import { today } from '../../dates';
import type { ParseResult } from '../../forms/fields';
import {
	parseDepreciation,
	parseLoanInterest,
	parseRentalShare,
	parseSelfUse,
	parseTreatment,
	type TreatmentForm
} from '../../forms/tax';
import { formatCentsPlain } from '../../money';
import { getProperty } from '../properties';
import { saveDepreciation, saveLoanInterest, saveTaxYear } from '../tax';
import {
	deleteSelfUse,
	saveSelfUsePeriod,
	saveTreatment,
	selfUsePeriod,
	taxTreatment
} from '../tax-allocation';
import { reviewJanuaryRent, setJanuaryTaxYear } from '../tax-rent';
import { auditContextOf } from './audit';
import { ApiError } from './errors';
import { date, flag, id, integer, MAX_CENTS, number, oneOf } from './fields';
import { schema, type InputObject } from './input';
import type { Operation } from './operations';

const property = id('property from list_properties');
const year = integer('Calendar year for the Anlage V.', 1900, 2100);
const rentalShare = number(
	'Vermietungsanteil in percent, up to two decimal places. Zero means entirely private.',
	0,
	100
);
const periodId = id('self-use period from get_tax_overview.selfUse');
const path = '/properties/{id}/tax';

function missing(record = 'Property'): never {
	throw new ApiError(404, 'not_found', `${record} not found.`);
}

function invalid(message: string): never {
	throw new ApiError(400, 'invalid_input', message);
}

/** Reuse the page's cross-field validation. Money reaches these forms in euros. */
function validated<T>(
	parse: (form: FormData) => ParseResult<T>,
	values: Record<string, string | number | null | undefined>
) {
	const form = new FormData();
	for (const [name, value] of Object.entries(values)) {
		if (value != null) form.set(name, String(value));
	}
	const result = parse(form);
	if (!result.ok) invalid(Object.values(result.errors).join(' '));
	return result.data;
}

/** An omitted field retains its value. Creation and single-value changes require an explicit choice. */
function field(input: InputObject, name: string, clear: string, current?: string | number | null) {
	if (input[clear] === true) {
		if (input[name] !== undefined) invalid(`Pass either "${name}" or "${clear}".`);
		return null;
	}
	if (input[name] !== undefined) return input[name] as string | number;
	if (current === undefined) invalid(`Pass "${name}" or "${clear}" set to true.`);
	return current;
}

const euros = (cents: string | number | null) =>
	cents === null ? null : formatCentsPlain(Number(cents));

export const taxOperations: Operation[] = [
	{
		name: 'set_depreciation',
		description:
			'Changes the AfA basis. Omitted values stay unchanged. Building share and rate require all four fields. The acquisition date also affects vacancy, and the cost affects yield. clearDepreciation removes just the building share and rate.',
		method: 'POST',
		path: '/properties/{id}/depreciation',
		scope: 'write',
		readOnly: false,
		destructive: true,
		input: schema(
			{
				id: property,
				acquisitionDate: date('Day of acquisition (Übergang von Nutzen und Lasten).'),
				acquisitionCost: integer(
					'Acquisition cost including incidental costs in euro cents.',
					0,
					MAX_CENTS
				),
				buildingShare: number('Building share of acquisition cost in percent.', 0, 100),
				depreciationRate: number('AfA rate in percent, e.g. 2.', 0, 100),
				clearDepreciation: flag('Remove both building share and depreciation rate.'),
				clearAcquisitionDate: flag('Remove the acquisition date. Requires no active AfA.'),
				clearAcquisitionCost: flag('Remove the purchase price. Requires no active AfA.')
			},
			['id']
		),
		async run({ db, caller }, input) {
			const context = auditContextOf(caller);
			const id = String(input.id);
			const current = await getProperty(db, context.accountId, id);
			if (!current) missing();
			const data = validated(parseDepreciation, {
				acquisitionDate: field(
					input,
					'acquisitionDate',
					'clearAcquisitionDate',
					current.acquisitionDate
				),
				acquisitionCost: euros(
					field(input, 'acquisitionCost', 'clearAcquisitionCost', current.acquisitionCost)
				),
				buildingShare: field(input, 'buildingShare', 'clearDepreciation', current.buildingShare),
				depreciationRate: field(
					input,
					'depreciationRate',
					'clearDepreciation',
					current.depreciationRate
				)
			});
			if (!(await saveDepreciation(db, context, id, data))) missing();
			return { ok: true, id };
		}
	},
	{
		name: 'set_loan_interest',
		description:
			'Records the loan interest (Schuldzinsen) from the annual certificate for one property. Use clearLoanInterest to remove the manual figure. The rental share stays unchanged.',
		method: 'POST',
		path: '/properties/{id}/loan-interest',
		scope: 'write',
		readOnly: false,
		destructive: true,
		input: schema(
			{
				id: property,
				year,
				loanInterest: integer('Interest paid in that year in euro cents.', 0, MAX_CENTS),
				clearLoanInterest: flag('Remove the annual interest figure.')
			},
			['id', 'year']
		),
		async run({ db, caller }, input) {
			const id = String(input.id);
			const data = validated(parseLoanInterest, {
				year: Number(input.year),
				loanInterest: euros(field(input, 'loanInterest', 'clearLoanInterest'))
			});
			if (!(await saveLoanInterest(db, auditContextOf(caller), id, data.year, data.loanInterest)))
				missing();
			return { ok: true, id };
		}
	},
	{
		name: 'save_self_use',
		description:
			'Records private use (Eigennutzung) of one unit. Creation requires startDate. To edit, pass periodId from get_tax_overview.selfUse and the same unitId. Omitted dates stay unchanged. Overlapping leases or private use are refused. This changes rental shares and vacancy.',
		method: 'POST',
		path: path + '/self-use',
		scope: 'write',
		readOnly: false,
		destructive: true,
		input: schema(
			{
				id: property,
				unitId: id('unit of this property'),
				periodId,
				startDate: date('First day of private use.'),
				endDate: date('Last day, inclusive. Omit for a new open-ended period.'),
				clearEndDate: flag('Make the period open-ended.')
			},
			['id', 'unitId']
		),
		async run({ db, caller }, input) {
			const context = auditContextOf(caller);
			const id = String(input.id);
			const unitId = String(input.unitId);
			const existing = input.periodId
				? await selfUsePeriod(db, context.accountId, id, unitId, String(input.periodId))
				: undefined;
			if (input.periodId && !existing) missing('Self-use period');
			const data = validated(parseSelfUse, {
				id: existing?.id,
				unitId,
				startDate: (input.startDate as string | undefined) ?? existing?.startDate,
				endDate: field(input, 'endDate', 'clearEndDate', existing?.endDate ?? null)
			});
			const saved = await saveSelfUsePeriod(db, context, id, data);
			if (saved === 'missing') missing('Unit or self-use period');
			if (saved === 'leased')
				throw new ApiError(
					400,
					'refused',
					'In diesem Zeitraum besteht bereits ein Mietvertrag für die Einheit.'
				);
			if (saved === 'overlap')
				throw new ApiError(
					400,
					'refused',
					'Der Zeitraum überschneidet sich mit einer anderen Eigennutzung.'
				);
			return { ok: true, periodId: saved.id };
		}
	},
	{
		name: 'delete_self_use',
		description:
			'Deletes the entire private use period (Eigennutzung), including days outside the selected year. This affects rental shares and vacancy. Use save_self_use to change just its end date.',
		method: 'POST',
		path: path + '/self-use/delete',
		scope: 'write',
		readOnly: false,
		destructive: true,
		input: schema({ id: property, periodId }, ['id', 'periodId']),
		async run({ db, caller }, input) {
			if (
				!(await deleteSelfUse(db, auditContextOf(caller), String(input.id), String(input.periodId)))
			)
				missing('Self-use period');
			return { ok: true };
		}
	},
	{
		name: 'set_rental_share',
		description:
			'Sets the annual Vermietungsanteil for shared costs of this property. This also affects later § 82b instalments from this year. Use clearRentalShare to restore automatic allocation. Interest stays unchanged.',
		method: 'POST',
		path: path + '/rental-share',
		scope: 'write',
		readOnly: false,
		destructive: true,
		input: schema(
			{
				id: property,
				year,
				rentalShare,
				clearRentalShare: flag('Restore the calculated share for this year.')
			},
			['id', 'year']
		),
		async run({ db, caller }, input) {
			const data = validated(parseRentalShare, {
				year: Number(input.year),
				rentalShare: field(input, 'rentalShare', 'clearRentalShare')
			});
			if (
				!(await saveTaxYear(db, auditContextOf(caller), String(input.id), data.year, {
					rentalShare: data.rentalShare
				}))
			)
				missing();
			return { ok: true };
		}
	},
	{
		name: 'set_tax_treatment',
		description:
			'Changes the Vermietungsanteil or § 82b EStDV distribution of one cost in its payment year. Check get_tax_overview.costSources first. Omitted choices stay unchanged. Only eligible positive maintenance costs can be spread. A change affects all years of the plan. Ask the user to verify eligibility for spreading or early deduction.',
		method: 'POST',
		path: path + '/treatment',
		scope: 'write',
		readOnly: false,
		destructive: true,
		input: schema(
			{
				id: property,
				year,
				sourceId: id('source in get_tax_overview.costSources'),
				kind: oneOf(
					['expense', 'withdrawal'],
					'Use withdrawal for category withdrawal (WEG reserve withdrawal), expense otherwise.'
				),
				rentalShare,
				clearRentalShare: flag('Use the unit or property share again.'),
				maintenanceYears: integer(
					'Distribute over this many years, starting in the payment year.',
					2,
					5
				),
				maintenanceEndYear: integer(
					'Deduct the remainder early, before the final regular year. Only for a qualifying event.',
					1900,
					2100
				),
				clearMaintenanceYears: flag('Deduct immediately, removing the plan and any early end.'),
				clearMaintenanceEndYear: flag('Remove the early end and keep the regular plan.')
			},
			['id', 'year', 'kind', 'sourceId']
		),
		async run({ db, caller }, input) {
			const context = auditContextOf(caller);
			const id = String(input.id);
			const source = {
				id: String(input.sourceId),
				year: Number(input.year),
				kind: input.kind as TreatmentForm['kind']
			};
			const current = await taxTreatment(db, context.accountId, id, source);
			if (!current) missing('Cost source in this tax year');
			const data = validated(parseTreatment, {
				...source,
				rentalShare: field(input, 'rentalShare', 'clearRentalShare', current.rentalShare),
				maintenanceYears: field(
					input,
					'maintenanceYears',
					'clearMaintenanceYears',
					current.maintenanceYears
				),
				maintenanceEndYear: field(
					input,
					'maintenanceEndYear',
					input.clearMaintenanceYears ? 'clearMaintenanceYears' : 'clearMaintenanceEndYear',
					current.maintenanceEndYear
				)
			});
			const saved = await saveTreatment(db, context, id, data);
			if (saved === 'missing') missing('Cost source in this tax year');
			if (saved === 'ineligible')
				throw new ApiError(
					400,
					'refused',
					data.maintenanceYears
						? 'Nur positive Erhaltungsaufwendungen lassen sich verteilen.'
						: 'Für diesen Eintrag lässt sich kein Vermietungsanteil festlegen.'
				);
			return { ok: true };
		}
	},
	{
		name: 'list_january_rents',
		description:
			'Lists December payments to review for January rent (Januarmiete, Zehntagesregel, § 11 EStG) on either side of the selected year. Includes due dates, amounts in euro cents and confirmed assignments. A bank transfer may cover multiple entries. Check the actual rent period with the user before changing any tax year.',
		method: 'GET',
		path: path + '/january-rents',
		scope: 'read',
		readOnly: true,
		input: schema({ id: property, year }, ['id']),
		async run({ db, caller }, input) {
			const { accountId } = caller.user;
			const id = String(input.id);
			if (!(await getProperty(db, accountId, id))) missing();
			const year = Number(input.year ?? Number(today().slice(0, 4)) - 1);
			const rows = await reviewJanuaryRent(db, accountId, id, year);
			return rows.map(({ bankId, ...row }) => ({ ...row, bankTransfer: Boolean(bankId) }));
		}
	},
	{
		name: 'set_january_rent_year',
		description:
			'Confirm a reviewed December payment as January rent for tax, or undo that assignment. Applies to the entire transfer for this lease, including its split entries. Leaves the payment date, amount and Mietkonto unchanged. Use list_january_rents first. Do not decide based on amount alone.',
		method: 'POST',
		path: path + '/january-rents',
		scope: 'write',
		readOnly: false,
		destructive: true,
		input: schema(
			{
				id: property,
				paymentId: id('payment from list_january_rents'),
				january: integer('January year returned for that payment.', 1901),
				mode: oneOf(['confirm', 'undo'], 'Confirm attribution to January or revert to December.')
			},
			['id', 'paymentId', 'january', 'mode']
		),
		async run({ db, caller }, input) {
			const january = Number(input.january);
			const confirm = input.mode === 'confirm';
			if (
				!(await setJanuaryTaxYear(
					db,
					auditContextOf(caller),
					String(input.id),
					String(input.paymentId),
					january,
					confirm
				))
			) {
				throw new ApiError(
					400,
					'refused',
					'Bitte lade die Steuerübersicht neu und prüfe die Zahlung.'
				);
			}
			return { ok: true, taxYear: confirm ? january : january - 1 };
		}
	}
];
