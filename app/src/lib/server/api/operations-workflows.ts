import { matchingFieldIds, ruleDirectionIds } from '../../domain/bank-matching';
import { cappingPercents } from '../../domain/comparative-rent';
import { allocationOperations } from './operations-allocation';
import { reviewedAllocation, statementInputOperations } from './operations-statement-inputs';
import { regularCalibration2021 } from '../../domain/meter-calibration';
import { closedStatuses, openStatuses } from '../../domain/applicants';
import { rentOn } from '../../domain/rents';
import { PORTAL_MONTHS_AFTER_END } from '../../domain/tenant-portal';
import { maintenanceOperations } from './operations-maintenance';
import { repeatOptions } from '../../task-templates';
import { portalOperations } from './operations-portal';
import { PORTFOLIO_SCOPE } from '../../expense-scope';
import { MAX_SLOTS_PER_BLOCK } from '../../forms/appointments';
import { getContraAccount } from '../bank/contra-accounts';
import { getRule } from '../bank/rules';
import { accounts, providers, rules } from '../commands/records';
import {
	allocationKeyKinds,
	allocationKeyMeterKinds,
	comparisonSources,
	contraAccountKinds,
	expenseCategories,
	fuels,
	insuranceKinds,
	meterKinds,
	taskCategories,
	taxReliefKinds
} from '../db/schema';
import { listExpenses } from '../expenses';
import { getApplicant, getLetting } from '../lettings';
import { listLoans } from '../loans';
import { getCategory, getCostItem, getKey } from '../operating-costs';
import { getMeter } from '../operating-costs/meters';
import { getProperty } from '../properties';
import { listRentChanges } from '../rents';
import { getServiceProvider } from '../service-providers';
import { getTask } from '../tasks';
import { appointmentFields, appointmentManagement } from './operations-appointments';
import { handoverOperations } from './operations-handovers';
import { ApiError } from './errors';
import { heatingFields, unitAmountsField, validateHeatingFigures } from './cost-item-amounts';
import { cents, date, flag, id, ids, integer, number, oneOf, text, yesNo } from './fields';
import type { ApiContext, Operation } from './operations';
import {
	centsText,
	commandOperation,
	pageOperation,
	paramsFrom,
	type ActionField,
	type Input
} from './page-operation';

// The workflows around the master data: rent changes, the Mietkonto, dunning, operating costs and
// their statements, meters, insurance, tax, expenses, tasks, Dienstleister, the bank, general
// appointments and the Neuvermietung. Writes share commands or form actions with the web pages.

const KEEP = 'Fields left out keep their value; a field cannot be emptied here.';
const ALL = 'Send every field the record should keep: fields left out are emptied.';

/** `kind:id` of a select that offers records of several kinds, e.g. `property:<id>`. */
function tagged(input: Input, kinds: Record<string, string>): string | undefined {
	for (const [field, kind] of Object.entries(kinds)) {
		if (input[field]) return `${kind}:${String(input[field])}`;
	}
	return undefined;
}

const leaseId = id('lease');

// Rent changes (Miethöhe tab)

const rentOperations: Operation[] = [
	pageOperation({
		name: 'record_rent_change',
		description:
			'Records a new monthly rent from validFrom. Omitted parkingRent and prepayments keep their approved values on that date. Pass 0 to clear an amount. Use reason "statement" only to adjust prepayments. On a residential graduated or indexed lease a change of the Kaltmiete needs a note with its reason.',
		path: '/leases/{id}/rent-changes',
		fields: {
			id: leaseId,
			validFrom: date('From this day on.'),
			baseRent: cents('New monthly Kaltmiete of the unit, without a garage.'),
			parkingRent: cents('New monthly rent of a garage rented with it.'),
			operatingCostPrepayment: cents('New monthly Betriebskosten prepayment.'),
			heatingCostPrepayment: cents('New monthly heating cost prepayment.'),
			reason: oneOf(['manual', 'statement'], 'Why the rent changes.'),
			note: text('Reason or note.', 1000)
		},
		required: ['id', 'validFrom', 'baseRent', 'reason'],
		route: '/vertraege/[id]/miethoehe',
		action: 'change',
		current: async ({ db, caller }, input) => {
			const changes = await listRentChanges(db, caller.user.accountId, String(input.id));
			const rent = rentOn(changes, String(input.validFrom));
			// Leave an invalid date or missing lease to the form. Never copy a previous note.
			return {
				parkingRent: rent?.parkingRent,
				operatingCostPrepayment: rent?.operatingCostPrepayment,
				heatingCostPrepayment: rent?.heatingCostPrepayment
			};
		}
	}),
	pageOperation({
		name: 'add_graduated_rent_step',
		description:
			'Adds a step of a Staffelmiete (rentModel graduated): the Kaltmiete from a date on.',
		path: '/leases/{id}/rent-steps',
		fields: {
			id: leaseId,
			validFrom: date('From this day on.'),
			baseRent: cents('Monthly Kaltmiete of the unit at this step, excluding parking.')
		},
		required: ['id', 'validFrom', 'baseRent'],
		route: '/vertraege/[id]/miethoehe',
		action: 'step'
	}),
	pageOperation({
		name: 'propose_index_rent_change',
		description:
			'Proposes the next change of an Indexmiete (rentModel indexed) from the latest consumer price index. The proposal is a draft: approve it with approve_rent_change once the letter is delivered.',
		path: '/leases/{id}/rent-changes/propose',
		fields: { id: leaseId },
		required: ['id'],
		route: '/vertraege/[id]/miethoehe',
		action: 'propose'
	}),
	pageOperation({
		name: 'approve_rent_change',
		description:
			'Approves a proposed index rent change with the day the letter reached the tenant; validFrom only for a non-residential lease, which may choose it.',
		path: '/leases/{id}/rent-changes/approve',
		fields: {
			id: leaseId,
			changeId: id('rent change'),
			deliveredOn: date('The day the letter reached the tenant.'),
			validFrom: date('Non-residential leases only: from when the new rent applies.')
		},
		required: ['id', 'changeId', 'deliveredOn'],
		route: '/vertraege/[id]/miethoehe',
		action: 'approve'
	}),
	pageOperation({
		name: 'correct_rent_change_delivery',
		description: 'Corrects the delivery day of an approved index rent change.',
		path: '/leases/{id}/rent-changes/delivery',
		fields: {
			id: leaseId,
			changeId: id('rent change'),
			deliveredOn: date('The day the letter reached the tenant.')
		},
		required: ['id', 'changeId', 'deliveredOn'],
		route: '/vertraege/[id]/miethoehe',
		action: 'delivery'
	}),
	pageOperation({
		name: 'demand_comparative_rent_increase',
		description:
			'Records a demand to raise the rent to the local comparative rent (§ 558 BGB): checked against the Kappungsgrenze and the waiting periods. The tenant then has to consent (record_rent_increase_consent).',
		path: '/leases/{id}/rent-changes/demand',
		fields: {
			id: leaseId,
			deliveredOn: date('The day the demand reached the tenant.'),
			baseRent: cents('The demanded monthly Kaltmiete of the unit, excluding parking.', 1),
			comparativeRent: cents('The comparative rent per m² and month.', 1),
			cappingPercent: oneOf(cappingPercents.map(String), 'The Kappungsgrenze in percent.'),
			comparisonSource: oneOf(comparisonSources, 'How the comparative rent is shown.'),
			comparisonDetails: text('E.g. the Mietspiegel and its field, or the comparable flats.', 2000)
		},
		required: [
			'id',
			'deliveredOn',
			'baseRent',
			'comparativeRent',
			'cappingPercent',
			'comparisonSource',
			'comparisonDetails'
		],
		route: '/vertraege/[id]/miethoehe',
		action: 'demand'
	}),
	pageOperation({
		name: 'record_rent_increase_consent',
		description:
			'Records the tenant’s consent to a demanded rent increase, with the agreed Kaltmiete.',
		path: '/leases/{id}/rent-changes/consent',
		fields: {
			id: leaseId,
			changeId: id('rent change'),
			consentedOn: date('The day the tenant consented.'),
			baseRent: cents('The agreed monthly Kaltmiete of the unit, excluding parking.', 1)
		},
		required: ['id', 'changeId', 'consentedOn', 'baseRent'],
		route: '/vertraege/[id]/miethoehe',
		action: 'consent'
	}),
	pageOperation({
		name: 'delete_rent_change',
		description:
			'Deletes a rent change, a proposal or a demand of a lease (not the rent at its start).',
		path: '/leases/{id}/rent-changes/delete',
		destructive: true,
		fields: { id: leaseId, changeId: id('rent change') },
		required: ['id', 'changeId'],
		route: '/vertraege/[id]/miethoehe',
		action: 'delete'
	})
];

// Mietkonto, dunning, CO₂ split, tenant portal

const ledgerOperations: Operation[] = [
	pageOperation({
		name: 'record_ledger_adjustment',
		description:
			'Books a correction on the Mietkonto: a claim on the tenant (Forderung, e.g. a repair they owe) or a credit (Gutschrift). Payments are record_payment.',
		path: '/leases/{id}/adjustments',
		fields: {
			id: leaseId,
			date: date('The day it is due.'),
			side: oneOf(['claim', 'credit'], 'claim = the tenant owes more, credit = less.'),
			amount: cents('The amount, without sign.', 1),
			note: text('What it is for; shown in the Mietkonto.')
		},
		required: ['id', 'date', 'side', 'amount', 'note'],
		route: '/vertraege/[id]/mietkonto',
		action: 'adjustment'
	}),
	pageOperation({
		name: 'update_ledger_entry',
		description: `Changes a manual payment or a correction of the Mietkonto (ids from get_rent_ledger). For a payment side is received or refund, for a correction claim or credit. ${ALL}`,
		path: '/leases/{id}/ledger/update',
		fields: {
			id: leaseId,
			entryId: { ...id('payment or correction'), as: 'id' },
			date: date('The day.'),
			side: oneOf(['received', 'refund', 'claim', 'credit'], 'The side.'),
			amount: cents('The amount, without sign.', 1),
			note: text('Note.')
		},
		required: ['id', 'entryId', 'date', 'side', 'amount'],
		route: '/vertraege/[id]/mietkonto',
		action: 'update'
	}),
	pageOperation({
		name: 'delete_ledger_entry',
		description:
			'Deletes a manual payment or a correction of the Mietkonto. A payment from the bank is undone with undo_bank_transaction instead.',
		path: '/leases/{id}/ledger/delete',
		destructive: true,
		fields: { id: leaseId, entryId: { ...id('payment or correction'), as: 'id' } },
		required: ['id', 'entryId'],
		route: '/vertraege/[id]/mietkonto',
		action: 'delete'
	}),
	pageOperation({
		name: 'create_reminder',
		description:
			'Writes a reminder (Zahlungserinnerung, level 1) or dunning letter (Mahnung, level 2 or 3) for the arrears of a lease, see get_reminder_state. If an open bank transaction could cover the rent, the landlord must first review it in the Mietkonto. The letter is then in the app to print or send.',
		path: '/leases/{id}/reminders',
		fields: {
			id: leaseId,
			level: oneOf(['1', '2', '3'], 'The dunning level.'),
			date: date('The date of the letter.'),
			paymentDeadline: date('Pay by this day.')
		},
		required: ['id', 'level', 'date', 'paymentDeadline'],
		route: '/vertraege/[id]/mietkonto',
		action: 'reminder'
	}),
	pageOperation({
		name: 'delete_reminder',
		description: 'Deletes a reminder or dunning letter of a lease.',
		path: '/leases/{id}/reminders/delete',
		destructive: true,
		fields: { id: leaseId, reminderId: { ...id('reminder'), as: 'id' } },
		required: ['id', 'reminderId'],
		route: '/vertraege/[id]/mietkonto',
		action: 'deleteReminder'
	}),
	pageOperation({
		name: 'create_carbon_cost_split',
		description:
			'Splits the CO₂ cost of a heating bill between landlord and tenant by the CO2KostAufG (Stufenmodell), for a tenant with an own supply contract who claims the landlord’s share.',
		path: '/leases/{id}/co2',
		fields: {
			id: leaseId,
			year: integer('The billing year.', 2023, 9999),
			fuel: oneOf(fuels, 'The fuel.'),
			fuelKwh: number('Fuel used in kWh.', 0),
			co2Kg: number('CO₂ emissions in kg, from the bill.', 0),
			co2Cost: cents('CO₂ cost on the bill.', 1),
			area: number('Living area in m².', 0),
			invoiceDate: date('Date of the bill.'),
			claimedOn: date('The day the tenant claimed the share.')
		},
		required: ['id', 'year', 'fuel', 'co2Cost', 'area', 'claimedOn'],
		route: '/vertraege/[id]/co2',
		action: 'create'
	}),
	pageOperation({
		name: 'delete_carbon_cost_split',
		description: 'Deletes a CO₂ split of a lease.',
		path: '/leases/{id}/co2/delete',
		destructive: true,
		fields: { id: leaseId, splitId: id('CO₂ split') },
		required: ['id', 'splitId'],
		route: '/vertraege/[id]/co2',
		action: 'delete'
	}),
	...portalOperations,
	pageOperation({
		name: 'create_tenant_portal_link',
		destructive: true,
		description: `Creates the link to the Mieterportal of a lease, where tenants see shared documents and report meter readings and damage. Returns linkUrl and replaces any earlier link. Refused after the last day of access, ${PORTAL_MONTHS_AFTER_END} months after the lease ends.`,
		path: '/leases/{id}/portal',
		fields: { id: leaseId },
		required: ['id'],
		route: '/vertraege/[id]/mieterportal',
		action: 'link'
	}),
	pageOperation({
		name: 'revoke_tenant_portal_link',
		description: 'Switches off the Mieterportal link of a lease.',
		path: '/leases/{id}/portal/revoke',
		destructive: true,
		fields: { id: leaseId },
		required: ['id'],
		route: '/vertraege/[id]/mieterportal',
		action: 'revoke'
	}),
	pageOperation({
		name: 'share_document_with_tenant',
		description: 'Shows a document of the lease in its Mieterportal, or hides it again.',
		path: '/leases/{id}/portal/documents',
		fields: {
			id: leaseId,
			documentId: id('document'),
			shared: { ...flag('true to show, false to hide.'), on: '1' }
		},
		required: ['id', 'documentId', 'shared'],
		route: '/vertraege/[id]/mieterportal',
		action: 'share'
	}),
	pageOperation({
		name: 'accept_tenant_meter_report',
		description:
			'Takes a meter reading the tenant reported in the Mieterportal into the meter’s readings.',
		path: '/leases/{id}/portal/reports/accept',
		fields: { id: leaseId, reportId: id('meter report') },
		required: ['id', 'reportId'],
		route: '/vertraege/[id]/mieterportal',
		action: 'accept'
	}),
	pageOperation({
		name: 'discard_tenant_meter_report',
		description: 'Discards a meter reading the tenant reported in the Mieterportal.',
		path: '/leases/{id}/portal/reports/discard',
		destructive: true,
		fields: { id: leaseId, reportId: id('meter report') },
		required: ['id', 'reportId'],
		route: '/vertraege/[id]/mieterportal',
		action: 'discard'
	})
];

// Operating costs and their statements

const costItemFields: Record<string, ActionField> = {
	unitAmounts: { ...unitAmountsField, skip: true },
	propertyId: id('property'),
	categoryId: id('cost category'),
	allocationKeyId: id('allocation key that overrides the category’s'),
	billingCircleId: id('billing circle (Abrechnungskreis)'),
	description: text('E.g. "Grundsteuer 2026".'),
	supplier: text('Who issued the invoice.'),
	invoiceDate: date('The invoice’s date.'),
	periodStart: date('First day it covers.'),
	periodEnd: date('Last day it covers.'),
	amount: cents('Gross amount; negative for a credit note.', -100_000_000_00),
	allocable: flag('May be passed on to tenants.'),
	...heatingFields,
	co2Cost: { ...heatingFields.co2Cost, money: true },
	associationTotal: cents('WEG only: the cost of the whole WEG.', -100_000_000_00),
	associationKey: text('WEG only: the Verwalter’s key, e.g. "MEA".', 50),
	associationKeyTotal: number('WEG only: the key’s total in the WEG.', 0),
	associationKeyShare: number('WEG only: the unit’s share of the key.', 0),
	agreedKey: text('WEG only: allocation key agreed in the lease, e.g. "Wohnfläche".', 50),
	agreedKeyTotal: number('WEG only: total of the lease-agreed key for the building.', 0),
	agreedKeyShare: number('WEG only: the unit’s share of the lease-agreed key.', 0),
	taxRelief: oneOf(
		taxReliefKinds,
		'§ 35a EStG: household_service (e.g. gardening, cleaning, caretaker) or craftsman (e.g. maintenance, chimney sweep). Needs laborCost.'
	),
	laborCost: cents(
		'§ 35a EStG: the labor, travel and machine costs on the invoice, with VAT and without material; at most the amount. Needs taxRelief.',
		1
	)
};

const categoryFields: Record<string, ActionField> = {
	name: text('E.g. "Grundsteuer".', 100),
	betrkvItem: integer('The number of the cost type in § 2 BetrKV.', 1, 17),
	allocable: flag('May be passed on to tenants.'),
	consumptionBased: flag('Split by consumption (meters).'),
	allocationKeyId: id('default allocation key'),
	billingCircleId: id('default billing circle'),
	sortOrder: integer('Position in lists.', 0, 1000)
};

const keyFields: Record<string, ActionField> = {
	name: text('E.g. "Wohnfläche".', 100),
	kind: oneOf(allocationKeyKinds, 'How the key splits.'),
	propertyId: id('property it belongs to (needed for custom shares)'),
	meterKind: oneOf(
		allocationKeyMeterKinds,
		'For consumption or mixed keys: the meters it reads ("water" sums cold and hot water).'
	),
	consumptionPercent: integer(
		'For a mixed key: the share split by consumption, in percent.',
		0,
		100
	),
	heatedArea: flag('Split the area part by the heated area (§ 7 HeizKV).')
};

const meterFields: Record<string, ActionField> = {
	unitId: id('unit it measures; leave out for a main meter of the property'),
	kind: oneOf(meterKinds, 'What it measures.'),
	serialNumber: text('Serial number.', 100),
	unit: text('Unit of the readings, e.g. "m³", "kWh".', 20),
	location: text('Where it is.'),
	installedAt: date('Day it was installed.'),
	calibrationYear: integer(
		'Confirmed regular start year from marking, market placement or verification for ordinary water (m³) or heat meters (kWh, MWh) only. Never infer from installation. Omit for allocators, exceptions or uncertainty.',
		regularCalibration2021.firstYear
	),
	calibrationDueDate: date(
		'Individual end of the Eichfrist as documented. Overrides the suggested date.'
	)
};

const policyFields: Record<string, ActionField> = {
	kind: oneOf(insuranceKinds, 'The kind of insurance.'),
	insurer: text('The insurer.'),
	policyNumber: text('The policy number.'),
	annualPremium: cents('The yearly premium.'),
	renewalDate: date('Next renewal (Hauptfälligkeit).'),
	noticeMonths: integer('Notice period in months.', 0, 24),
	endDate: date('End of the policy, if it ends.'),
	note: text('Note.', 2000)
};

const associationStatementFields: Record<string, ActionField> = {
	periodStart: date('First day of the WEG’s billing year.'),
	periodEnd: date('Last day.'),
	allocableCosts: cents('Allocable costs of the unit (umlagefähig).'),
	nonAllocableCosts: cents('Non-allocable costs of the unit.'),
	associationIncome: cents(
		'Income credited to this unit in the WEG settlement, as a positive amount. Exclude income already netted against costs or retained in the reserve.'
	),
	reserveContribution: cents('Contribution to the Erhaltungsrücklage.'),
	reserveWithdrawal: cents('Withdrawal from the reserve.'),
	feesDue: cents('Hausgeld due for the year.'),
	statedBalance: cents('The balance the Verwalter states.'),
	balanceKind: oneOf(['due', 'credit'], 'Whether the balance is owed (due) or paid back (credit).'),
	note: text('Note.', 2000)
};

const UNIT_SHARE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\s*:\s*(\S+)$/i;

/**
 * The pairs of `unitId:share,unitId:share`. A pair ends only where the next unit id starts, so a
 * decimal comma ("85,5") stays in its share; anything else than pairs is refused, since leaving it
 * out would remove the shares of those units.
 */
export function sharePairs(text: string): [string, string][] {
	const seen = new Set<string>();
	return text
		.split(/[,;]\s*(?=[0-9a-f]{8}-)/i)
		.map((pair) => pair.trim())
		.filter(Boolean)
		.map((pair) => {
			const match = UNIT_SHARE.exec(pair);
			if (!match) {
				throw new ApiError(400, 'invalid_input', `"shares": "${pair}" is not "unitId:share".`);
			}
			const unitId = match[1].toLowerCase();
			if (seen.has(unitId))
				throw new ApiError(400, 'invalid_input', 'Pass each unit only once in "shares".');
			seen.add(unitId);
			return [unitId, match[2]];
		});
}

const costOperations: Operation[] = [
	pageOperation({
		name: 'update_cost_item',
		description:
			'Changes a cost item (Beleg). Fields left out keep their value. Moving to a different property or leaving a direct key drops the previous unitAmounts; moving to another property is refused if any approved statement includes this item.',
		path: '/cost-items/{id}',
		destructive: true,
		fields: { id: id('cost item'), ...costItemFields },
		required: ['id'],
		route: '/betriebskosten/belege/[id]',
		action: 'update',
		current: ({ db, caller }, input) => getCostItem(db, caller.user.accountId, String(input.id)),
		extraForm: (values) => {
			validateHeatingFigures(values);
			if ((values.taxRelief == null) !== (values.laborCost == null)) {
				throw new ApiError(400, 'invalid_input', 'Pass "taxRelief" and "laborCost" together.');
			}
			return { unitAmounts: JSON.stringify(values.unitAmounts), protectApproved: '1' };
		}
	}),
	pageOperation({
		name: 'create_cost_category',
		description: 'Creates a cost category (Kostenart) of the operating costs.',
		path: '/cost-categories',
		fields: categoryFields,
		required: ['name'],
		route: '/betriebskosten/kostenarten',
		action: 'create'
	}),
	pageOperation({
		name: 'update_cost_category',
		description: `Changes a cost category. ${KEEP}`,
		path: '/cost-categories/{id}',
		fields: { id: id('cost category'), ...categoryFields },
		required: ['id'],
		route: '/betriebskosten/kostenarten/[id]',
		action: 'update',
		current: ({ db, caller }, input) => getCategory(db, caller.user.accountId, String(input.id))
	}),
	pageOperation({
		name: 'delete_cost_category',
		description: 'Deletes a cost category no cost item uses.',
		path: '/cost-categories/{id}/delete',
		destructive: true,
		fields: { id: id('cost category') },
		required: ['id'],
		route: '/betriebskosten/kostenarten/[id]',
		action: 'delete'
	}),
	pageOperation({
		name: 'create_allocation_key',
		description:
			'Creates an allocation key (Umlageschlüssel). A custom key gets its shares per unit with set_allocation_key_shares.',
		path: '/allocation-keys',
		fields: keyFields,
		required: ['name', 'kind'],
		route: '/betriebskosten/schluessel',
		action: 'create'
	}),
	pageOperation({
		name: 'update_allocation_key',
		description: `Changes an allocation key. Changing the property or leaving kind "custom" removes all shares. ${KEEP}`,
		path: '/allocation-keys/{id}',
		destructive: true,
		fields: { id: id('allocation key'), ...keyFields },
		required: ['id'],
		route: '/betriebskosten/schluessel/[id]',
		action: 'update',
		current: ({ db, caller }, input) => getKey(db, caller.user.accountId, String(input.id))
	}),
	pageOperation({
		name: 'set_allocation_key_shares',
		description:
			'Replaces all shares of a custom allocation key (e.g. MEA). Omitted units and zero shares lose their share. Supply each unit of the key’s property at most once as "unitId:share,unitId:share". A semicolon also separates pairs and shares can use a decimal comma or point.',
		path: '/allocation-keys/{id}/shares',
		destructive: true,
		fields: {
			id: id('allocation key'),
			shares: { ...text('E.g. "<unitId>:85,<unitId>:120".', 20000), skip: true }
		},
		required: ['id', 'shares'],
		route: '/betriebskosten/schluessel/[id]',
		action: 'shares',
		extraForm: (input) =>
			Object.fromEntries(
				sharePairs(String(input.shares ?? '')).map(([unitId, share]) => [`share-${unitId}`, share])
			)
	}),
	pageOperation({
		name: 'delete_allocation_key',
		description: 'Deletes an allocation key nothing uses.',
		path: '/allocation-keys/{id}/delete',
		destructive: true,
		fields: { id: id('allocation key') },
		required: ['id'],
		route: '/betriebskosten/schluessel/[id]',
		action: 'delete'
	}),
	pageOperation({
		name: 'create_billing_circle',
		description:
			'Creates a billing circle (Abrechnungskreis) of a property: a group of units that share certain costs, e.g. the flats with a lift.',
		path: '/properties/{id}/billing-circles',
		fields: {
			id: id('property'),
			name: text('E.g. "Aufzug".', 100),
			unitIds: ids('The units in it.')
		},
		required: ['id', 'name', 'unitIds'],
		route: '/objekte/[id]/abrechnungskreise',
		action: 'create'
	}),
	pageOperation({
		name: 'update_billing_circle',
		description: `Changes a billing circle. ${ALL}`,
		path: '/billing-circles/{id}',
		fields: {
			id: id('billing circle'),
			propertyId: id('property'),
			name: text('Name.', 100),
			unitIds: ids('The units in it.')
		},
		required: ['id', 'propertyId', 'name', 'unitIds'],
		route: '/objekte/[id]/abrechnungskreise/[circleId]',
		action: 'update',
		params: paramsFrom({ id: 'propertyId', circleId: 'id' }),
		paramFields: ['id', 'propertyId']
	}),
	pageOperation({
		name: 'delete_billing_circle',
		description: 'Deletes a billing circle.',
		path: '/billing-circles/{id}/delete',
		destructive: true,
		fields: { id: id('billing circle'), propertyId: id('property') },
		required: ['id', 'propertyId'],
		route: '/objekte/[id]/abrechnungskreise/[circleId]',
		action: 'delete',
		params: paramsFrom({ id: 'propertyId', circleId: 'id' }),
		paramFields: ['id', 'propertyId']
	}),
	pageOperation({
		name: 'create_statement',
		description:
			'Creates the operating cost statement (Betriebskostenabrechnung) of a property for a period as a draft, from its cost items, keys and leases. See it with get_statement; approve it with approve_statement.',
		path: '/statements',
		fields: {
			propertyId: id('property'),
			periodStart: date('First day of the billing period.'),
			periodEnd: date('Last day, at most twelve months later.')
		},
		required: ['propertyId', 'periodStart', 'periodEnd'],
		route: '/betriebskosten',
		action: 'create'
	}),
	pageOperation({
		name: 'approve_statement',
		description:
			'Approves a draft statement, books the results on the Mietkonten and prepares the letters. Review get_statement first. For heating settings or room evidence read get_statement_allocation_review and confirm the exact allocationVersion with recipientVersion. A changed draft must be reviewed again. Late residential claims are capped (§ 556 Abs. 3 BGB) unless the landlord documents why the delay was beyond their control and sets lateApprovalJustified.',
		path: '/statements/{id}/approve',
		fields: {
			id: id('statement'),
			allocationVersion: {
				...text('Version from get_statement_allocation_review.', 64),
				skip: true
			},
			allocationConfirmed: {
				...flag(
					'Set only after reviewing and confirming the saved heating settings and WG evidence.'
				),
				skip: true
			},
			emptyConfirmed: flag(
				'Only after explicitly confirming an empty statement and providing a note.'
			),
			previousDeliveriesConfirmed: flag(
				'After checking delivery of the preceding statement for a late correction.'
			),
			recipientVersion: text(
				'Review recipients and paymentPreviews from get_statement. Send its recipientVersion to reject changes to parties, addresses, amounts or payment instructions. Required if any recipient has a reviewReason.',
				64
			),
			confirmedRecipientIds: ids(
				'Lease ids with a reviewReason in get_statement.recipients. Only after the landlord has explicitly confirmed each printed address (recipients[leaseId].printed).'
			),
			lateApprovalJustified: flag(
				'Late approval is allowed without this flag, using amount with the cap on late residential claims. Set it only if the landlord is not responsible for the delay. This uses justifiedAmount and requires a note.'
			),
			note: text(
				'Required when lateApprovalJustified is true. Explain why the delay is not the landlord’s fault.'
			)
		},
		required: ['id'],
		route: '/betriebskosten/abrechnungen/[id]',
		action: 'approve',
		destructive: true,
		extraForm: reviewedAllocation
	}),
	pageOperation({
		name: 'mark_statement_delivered',
		description:
			'Records the day a tenant received the statement of a lease; that starts the period for objections.',
		path: '/statements/{id}/delivered',
		fields: {
			id: id('statement'),
			leaseId: id('lease'),
			deliveredOn: date('The day the tenant received it.')
		},
		required: ['id', 'leaseId', 'deliveredOn'],
		route: '/betriebskosten/abrechnungen/[id]',
		action: 'deliver'
	}),
	pageOperation({
		name: 'correct_statement',
		description:
			'Starts a correction of an approved statement: a new draft that replaces it once approved.',
		path: '/statements/{id}/correct',
		fields: { id: id('statement') },
		required: ['id'],
		route: '/betriebskosten/abrechnungen/[id]',
		action: 'correct'
	}),
	pageOperation({
		name: 'delete_statement',
		description: 'Deletes a draft statement.',
		path: '/statements/{id}/delete',
		destructive: true,
		fields: { id: id('statement') },
		required: ['id'],
		route: '/betriebskosten/abrechnungen/[id]',
		action: 'delete'
	}),
	pageOperation({
		name: 'create_association_statement',
		description:
			'Records the Hausgeldabrechnung of the WEG for an Eigentumswohnung (property kind condominium), with the amounts of the unit.',
		path: '/properties/{id}/association-statements',
		fields: { id: id('property'), ...associationStatementFields },
		required: ['id', 'periodStart', 'periodEnd'],
		route: '/objekte/[id]/hausgeld',
		action: 'create'
	}),
	pageOperation({
		name: 'update_association_statement',
		description: `Changes a Hausgeldabrechnung. ${ALL}`,
		path: '/association-statements/{id}',
		fields: {
			id: id('Hausgeldabrechnung'),
			propertyId: id('property'),
			...associationStatementFields
		},
		required: ['id', 'propertyId', 'periodStart', 'periodEnd'],
		route: '/objekte/[id]/hausgeld/[statementId]',
		action: 'update',
		params: paramsFrom({ id: 'propertyId', statementId: 'id' }),
		paramFields: ['id', 'propertyId']
	}),
	pageOperation({
		name: 'delete_association_statement',
		description: 'Deletes a Hausgeldabrechnung.',
		path: '/association-statements/{id}/delete',
		destructive: true,
		fields: { id: id('Hausgeldabrechnung'), propertyId: id('property') },
		required: ['id', 'propertyId'],
		route: '/objekte/[id]/hausgeld/[statementId]',
		action: 'delete',
		params: paramsFrom({ id: 'propertyId', statementId: 'id' }),
		paramFields: ['id', 'propertyId']
	})
];

// Meters, insurance, financing

// A meter is named by its own id, as in record_meter_reading; the Zähler page of its property
// takes it as meterId.
const meterField: Record<string, ActionField> = { id: { ...id('meter'), as: 'meterId' } };
const meterRoute = {
	route: '/objekte/[id]/zaehler',
	params: async ({ db, caller }: ApiContext, input: Input) => {
		const meter = await getMeter(db, caller.user.accountId, String(input.id));
		if (!meter) throw new ApiError(404, 'not_found', 'Meter not found.');
		return { id: meter.propertyId };
	},
	paramFields: []
};

const propertyOperations: Operation[] = [
	pageOperation({
		name: 'create_meter',
		description: 'Adds a meter (Zähler) to a property, for a unit or as a main meter.',
		path: '/properties/{id}/meters',
		fields: { id: id('property'), ...meterFields },
		required: ['id', 'kind', 'unit'],
		route: '/objekte/[id]/zaehler',
		action: 'createMeter',
		// The page goes on to the new meter: /objekte/<property>/zaehler?meter=<id>.
		result: (_, outcome) => ({
			ok: true,
			id: new URLSearchParams(outcome.location?.split('?')[1]).get('meter')
		})
	}),
	pageOperation({
		name: 'update_meter',
		description:
			'Changes a meter (Zähler). Omitted fields keep their values. Use resetCalibration to clear the year and individual deadline together.',
		path: '/meters/{id}',
		fields: {
			...meterField,
			...meterFields,
			resetCalibration: flag('Clear both calibration fields.')
		},
		required: ['id'],
		...meterRoute,
		action: 'updateMeter',
		extraForm: (input) =>
			input.resetCalibration ? { calibrationYear: '', calibrationDueDate: '' } : {},
		current: ({ db, caller }, input) => {
			if (input.resetCalibration && (input.calibrationYear || input.calibrationDueDate))
				throw new ApiError(
					400,
					'invalid_input',
					'Reset the calibration or supply new values in separate requests.'
				);
			return getMeter(db, caller.user.accountId, String(input.id));
		}
	}),
	pageOperation({
		name: 'update_meter_reading',
		description: `Changes a reading of a meter. ${ALL}`,
		path: '/meters/{id}/readings/update',
		fields: {
			...meterField,
			readingId: id('reading'),
			readAt: date('The day of the reading.'),
			value: number('The value.', 0),
			estimated: flag('Estimated, not read.'),
			note: text('Note.')
		},
		required: ['id', 'readingId', 'readAt', 'value'],
		...meterRoute,
		action: 'updateReading'
	}),
	pageOperation({
		name: 'delete_meter_reading',
		description: 'Deletes a reading of a meter.',
		path: '/meters/{id}/readings/delete',
		destructive: true,
		fields: { ...meterField, readingId: id('reading') },
		required: ['id', 'readingId'],
		...meterRoute,
		action: 'deleteReading'
	}),
	pageOperation({
		name: 'remove_meter',
		description: 'Records that a meter was removed (Ausbau), e.g. when it was replaced.',
		path: '/meters/{id}/remove',
		fields: { ...meterField, removedAt: date('The day it was removed.') },
		required: ['id', 'removedAt'],
		...meterRoute,
		action: 'removeMeter'
	}),
	pageOperation({
		name: 'delete_meter',
		description: 'Deletes a meter with its readings.',
		path: '/meters/{id}/delete',
		destructive: true,
		fields: meterField,
		required: ['id'],
		...meterRoute,
		action: 'deleteMeter'
	}),
	...maintenanceOperations,
	pageOperation({
		name: 'create_insurance_policy',
		description: 'Records an insurance policy of a property.',
		path: '/properties/{id}/insurance',
		fields: { id: id('property'), ...policyFields },
		required: ['id', 'kind', 'insurer', 'annualPremium', 'renewalDate', 'noticeMonths'],
		route: '/objekte/[id]/versicherungen',
		action: 'create'
	}),
	pageOperation({
		name: 'update_insurance_policy',
		description: `Changes an insurance policy. ${ALL}`,
		path: '/insurance/{id}',
		fields: { id: id('insurance policy'), propertyId: id('property'), ...policyFields },
		required: [
			'id',
			'propertyId',
			'kind',
			'insurer',
			'annualPremium',
			'renewalDate',
			'noticeMonths'
		],
		route: '/objekte/[id]/versicherungen/[policyId]',
		action: 'update',
		params: paramsFrom({ id: 'propertyId', policyId: 'id' }),
		paramFields: ['id', 'propertyId']
	}),
	pageOperation({
		name: 'delete_insurance_policy',
		description: 'Deletes an insurance policy.',
		path: '/insurance/{id}/delete',
		destructive: true,
		fields: { id: id('insurance policy'), propertyId: id('property') },
		required: ['id', 'propertyId'],
		route: '/objekte/[id]/versicherungen/[policyId]',
		action: 'delete',
		params: paramsFrom({ id: 'propertyId', policyId: 'id' }),
		paramFields: ['id', 'propertyId']
	}),
	pageOperation({
		name: 'set_financing',
		description: `Sets the purchase price and the loan of a property, for the yield (Rendite) of the analysis. ${KEEP}`,
		path: '/financing',
		fields: {
			propertyId: id('property'),
			acquisitionCost: cents('Purchase price including incidental costs.'),
			loanAmount: cents('The loan amount for properties without individual loan plans.')
		},
		required: ['propertyId'],
		route: '/auswertung/rendite',
		action: 'financing',
		current: async ({ db, caller }, input) => {
			const propertyId = String(input.propertyId);
			const { accountId } = caller.user;
			if (input.loanAmount !== undefined && (await listLoans(db, accountId, propertyId)).length) {
				throw new ApiError(
					400,
					'invalid_input',
					'This property has individual loan plans. Omit "loanAmount" and edit the loans under Finanzierung.'
				);
			}
			return getProperty(db, accountId, propertyId);
		}
	})
];

// Expenses, tasks, Dienstleister

const scopeFields: Record<string, ActionField> = {
	propertyId: { ...id('property it was for'), skip: true },
	unitId: { ...id('unit it was for; instead of propertyId'), skip: true }
};

const expenseScope = (input: Input) => ({
	scope: tagged(input, { unitId: 'unit', propertyId: 'property' }) ?? PORTFOLIO_SCOPE
});

const taskFields: Record<string, ActionField> = {
	title: text('What to do, in German.'),
	category: oneOf(taskCategories, 'The kind of task.'),
	dueDate: date('When it is due.'),
	repeatMonths: oneOf(
		repeatOptions.map((option) => String(option.months)),
		'Repeat every this many months once done; needs dueDate.'
	),
	propertyId: { ...id('property it concerns'), skip: true },
	leaseId: { ...id('lease it concerns; instead of propertyId'), skip: true },
	serviceProviderId: id('Dienstleister who does it'),
	note: text('Details.', 2000)
};

const providerFields: Record<string, ActionField> = {
	name: text('Name of the firm or person.', 120),
	service: text('What they do, e.g. "Heizungswartung".', 80),
	phone: text('Phone.', 40),
	email: text('E-mail.', 254),
	note: text('Note.', 2000)
};

const everydayOperations: Operation[] = [
	pageOperation({
		name: 'update_expense',
		description: `Changes an expense (Ausgabe) or refund (Erstattung). One booked from the bank is changed there. ${KEEP}`,
		path: '/expenses/{id}',
		fields: {
			id: id('expense'),
			date: date('The day it was paid.'),
			amount: {
				...cents('Gross amount; positive = paid out, negative = refund.', -100_000_000_00),
				skip: true
			},
			category: oneOf(expenseCategories, 'The category.'),
			...scopeFields,
			description: text('What it was.'),
			serviceProviderId: id('Dienstleister who was paid')
		},
		required: ['id'],
		paramFields: [],
		route: '/auswertung/ausgaben',
		action: 'update',
		current: async ({ db, caller }, input) =>
			(await listExpenses(db, caller.user.accountId, { id: String(input.id) }))[0],
		keep: ['propertyId', 'unitId'],
		exclusive: ['propertyId', 'unitId'],
		extraForm: (values) => {
			const rawAmount = Number(values.amount);
			if (rawAmount === 0) {
				throw new ApiError(400, 'invalid_input', 'Amount must not be zero.');
			}
			return {
				...expenseScope(values),
				amount: centsText(Math.abs(rawAmount)),
				...(rawAmount < 0 ? { refund: 'on' } : {})
			};
		}
	}),
	pageOperation({
		name: 'delete_expense',
		description:
			'Deletes an expense. One booked from the bank is undone with undo_bank_transaction.',
		path: '/expenses/{id}/delete',
		destructive: true,
		fields: { id: id('expense') },
		required: ['id'],
		paramFields: [],
		route: '/auswertung/ausgaben',
		action: 'delete'
	}),
	pageOperation({
		name: 'update_task',
		description: `Changes a task. ${KEEP} Expense links are preserved. Change them separately with set_task_expenses.`,
		path: '/tasks/{id}',
		fields: { id: id('task'), ...taskFields },
		required: ['id'],
		paramFields: [],
		route: '/aufgaben',
		action: 'update',
		current: ({ db, caller }, input) => getTask(db, caller.user.accountId, String(input.id)),
		exclusive: ['propertyId', 'leaseId'],
		extraForm: (input) => {
			if (input.leaseId && input.propertyId)
				throw new ApiError(400, 'invalid_input', 'Link either "propertyId" or "leaseId".');
			return { link: tagged(input, { leaseId: 'lease', propertyId: 'property' }) };
		}
	}),
	pageOperation({
		name: 'reopen_task',
		description: 'Opens a task that was ticked off again.',
		path: '/tasks/{id}/reopen',
		fields: { id: id('task') },
		required: ['id'],
		paramFields: [],
		route: '/aufgaben',
		action: 'done',
		extraForm: () => ({ done: 'false' })
	}),
	pageOperation({
		name: 'delete_task',
		description: 'Deletes a task.',
		path: '/tasks/{id}/delete',
		destructive: true,
		fields: { id: id('task') },
		required: ['id'],
		paramFields: [],
		route: '/aufgaben',
		action: 'delete'
	}),
	commandOperation({
		name: 'create_service_provider',
		description: 'Records a Dienstleister (craftsman, service firm).',
		path: '/service-providers',
		fields: providerFields,
		required: ['name'],
		command: providers.create
	}),
	commandOperation({
		name: 'update_service_provider',
		description: `Changes a Dienstleister. ${KEEP}`,
		path: '/service-providers/{id}',
		fields: { id: id('Dienstleister'), ...providerFields },
		required: ['id'],
		command: providers.update,
		current: ({ db, caller }, input) =>
			getServiceProvider(db, caller.user.accountId, String(input.id))
	}),
	commandOperation({
		name: 'delete_service_provider',
		description: 'Deletes a Dienstleister; tasks and expenses keep their record without the name.',
		path: '/service-providers/{id}/delete',
		destructive: true,
		fields: { id: id('Dienstleister') },
		required: ['id'],
		command: providers.delete
	})
];

// Bank

const contraAccountFields: Record<string, ActionField> = {
	number: text('Account number in the chart of accounts, e.g. "4120".', 20),
	name: text('Name.', 100),
	kind: oneOf(contraAccountKinds, 'What is booked on it.'),
	expenseCategory: oneOf(expenseCategories, 'For kind expense: the category of the expenses.'),
	propertyId: id('property it belongs to')
};

const ruleFields: Record<string, ActionField> = {
	name: text('Name of the rule.', 100),
	leaseId: { ...id('lease the matching transactions go to'), skip: true },
	contraAccountId: { ...id('contra account they go to; instead of leaseId'), skip: true },
	field: oneOf(matchingFieldIds, 'The field of the transaction the pattern is looked for in.'),
	pattern: text('Text the field contains, at least two characters.'),
	direction: oneOf(
		ruleDirectionIds,
		'Money in or out. New contra account rules default to both. Lease rules are always incoming.'
	),
	confirmed: flag('Assign matching transactions without asking.')
};

function ruleTarget(input: Input) {
	if (input.leaseId && input.contraAccountId) {
		throw new ApiError(400, 'invalid_input', 'Pass only one of "leaseId" and "contraAccountId".');
	}
	return { target: tagged(input, { leaseId: 'lease', contraAccountId: 'contra' }) };
}

const bankTransactionId = { id: id('bank transaction') };

const bankOperations: Operation[] = [
	pageOperation({
		name: 'ignore_bank_transaction',
		description: 'Marks an open bank transaction as not relevant (e.g. a private transfer).',
		path: '/bank-transactions/{id}/ignore',
		fields: bankTransactionId,
		required: ['id'],
		paramFields: [],
		route: '/bank',
		action: 'ignore'
	}),
	pageOperation({
		name: 'undo_bank_transaction',
		description:
			'Reopens a bank transaction and removes the payment or expense it created. For a manual expense linked with match_bank_transaction only the link is removed.',
		path: '/bank-transactions/{id}/undo',
		destructive: true,
		fields: bankTransactionId,
		required: ['id'],
		paramFields: [],
		route: '/bank',
		action: 'undo'
	}),
	pageOperation({
		name: 'reopen_bank_transaction',
		description: 'Opens an ignored bank transaction again.',
		path: '/bank-transactions/{id}/reopen',
		fields: bankTransactionId,
		required: ['id'],
		paramFields: [],
		route: '/bank',
		action: 'reopen'
	}),
	commandOperation({
		name: 'create_contra_account',
		description: 'Creates a contra account (Gegenkonto) for bookings that are no rent.',
		path: '/contra-accounts',
		fields: contraAccountFields,
		required: ['name', 'kind'],
		command: accounts.create
	}),
	commandOperation({
		name: 'update_contra_account',
		description: `Changes a contra account. ${KEEP}`,
		path: '/contra-accounts/{id}',
		fields: { id: id('contra account'), ...contraAccountFields },
		required: ['id'],
		command: accounts.update,
		current: ({ db, caller }, input) =>
			getContraAccount(db, caller.user.accountId, String(input.id))
	}),
	commandOperation({
		name: 'delete_contra_account',
		description: 'Deletes a contra account. Existing bookings lose their link to it.',
		path: '/contra-accounts/{id}/delete',
		destructive: true,
		fields: { id: id('contra account') },
		required: ['id'],
		command: accounts.delete
	}),
	commandOperation({
		name: 'create_bank_rule',
		description:
			'Creates a rule for transactions whose field contains the pattern. Pass either leaseId for incoming rent or contraAccountId. Confirmed rules book matching transactions automatically.',
		path: '/bank-rules',
		fields: ruleFields,
		required: ['name', 'field', 'pattern'],
		command: rules.create,
		extraForm: ruleTarget
	}),
	commandOperation({
		name: 'confirm_bank_rule',
		description: 'Confirms a suggested rule, so it assigns without asking.',
		path: '/bank-rules/{id}/confirm',
		fields: { id: id('rule') },
		required: ['id'],
		command: rules.confirm
	}),
	commandOperation({
		name: 'update_bank_rule',
		description: `Changes a bank rule. A new leaseId or contraAccountId replaces the previous target (switching from a lease rule to a contraAccountId defaults direction to "both" unless direction is given). Confirmed rules book matching transactions automatically. ${KEEP}`,
		path: '/bank-rules/{id}',
		fields: { id: id('rule'), ...ruleFields },
		required: ['id'],
		command: rules.update,
		current: async ({ db, caller }, input) => {
			const rule = await getRule(db, caller.user.accountId, String(input.id));
			if (!rule) return undefined;
			return rule.leaseId && input.contraAccountId && input.direction === undefined
				? { ...rule, direction: 'both' }
				: rule;
		},
		exclusive: ['leaseId', 'contraAccountId'],
		extraForm: ruleTarget
	}),
	commandOperation({
		name: 'delete_bank_rule',
		description: 'Deletes a bank rule.',
		path: '/bank-rules/{id}/delete',
		destructive: true,
		fields: { id: id('rule') },
		required: ['id'],
		command: rules.delete
	})
];

// General appointments and viewing slots use the same time and capacity rules.
const slotFields = {
	date: date('The day, today or later.'),
	from: text('Start as HH:MM in Europe/Berlin.', 5),
	to: text('End as HH:MM in Europe/Berlin.', 5),
	minutes: integer('Length of a slot in minutes.', 5, 240),
	capacity: integer('Parties per slot.', 1, 50)
};

const appointmentOperations: Operation[] = [
	pageOperation({
		name: 'create_appointment',
		description:
			'Creates a self-service appointment schedule (Terminvergabe), e.g. for maintenance or meter readings. The title, property address, contact and note are visible to guests. Use the returned id with add_appointment_slots.',
		path: '/appointments',
		fields: appointmentFields,
		required: ['title'],
		route: '/fristen/termine',
		action: 'create'
	}),
	pageOperation({
		name: 'add_appointment_slots',
		description: `Adds up to ${MAX_SLOTS_PER_BLOCK} time slots (Zeitfenster) on one day to a Terminvergabe. Skips existing start times and returns slotsAdded (and linkRotated=true when an expired public link was replaced). Use get_appointment with includeBookingUrl to get the current public link.`,
		path: '/appointments/{id}/slots',
		fields: { id: id('appointment schedule'), ...slotFields },
		required: ['id', ...Object.keys(slotFields)],
		route: '/fristen/termine/[id]',
		action: 'addSlots'
	})
];

// Neuvermietung: lettings, viewings, applicants

// The unit of a Neuvermietung is fixed once it started, so the terms are all an update changes.
const lettingTermFields: Record<string, ActionField> = {
	availableFrom: date('From when it is free.'),
	baseRent: cents('Asked monthly Kaltmiete.'),
	operatingCostPrepayment: cents('Monthly Betriebskosten prepayment.'),
	heatingCostPrepayment: cents('Monthly heating cost prepayment.'),
	securityDeposit: cents('Kaution.'),
	requiresWbs: flag('Only with a Wohnberechtigungsschein.'),
	notes: text('Notes.', 2000)
};

const lettingFields: Record<string, ActionField> = {
	unitId: id('unit to let'),
	...lettingTermFields
};

const applicantFields: Record<string, ActionField> = {
	salutation: text('Salutation.', 50),
	firstName: text('First name.', 100),
	lastName: text('Last name.', 100),
	birthDate: date('Birth date.'),
	email: text('E-mail.', 254),
	phone: text('Phone.', 50),
	street: text('Street of their current address.'),
	postalCode: text('Postal code.', 5),
	city: text('City.', 100),
	adults: integer('Adults moving in.', 1, 20),
	children: integer('Children moving in.', 0, 20),
	occupation: text('Occupation.', 120),
	employer: text('Employer.', 120),
	netIncome: cents('Monthly net income of the household.'),
	pets: text('Pets.'),
	insolvency: yesNo('Whether they went through an insolvency in the last five years.'),
	hasWbs: yesNo('Whether they hold a Wohnberechtigungsschein.'),
	moveInDate: date('Wished move-in day.'),
	coFirstName: text('First name of a second adult.', 100),
	coLastName: text('Last name of a second adult.', 100),
	coBirthDate: date('Birth date of the second adult.'),
	coOccupation: text('Occupation of the second adult.', 120),
	coEmployer: text('Employer of the second adult.', 120),
	message: text('Their message.', 2000),
	viewingAt: text('Viewing as YYYY-MM-DDTHH:MM.', 16),
	notes: text('Your notes.', 2000),
	rating: integer('Your rating, 1 to 5.', 1, 5)
};

const applicantParams = paramsFrom({ id: 'lettingId', applicantId: 'id' });
const applicantKeys = { id: id('applicant'), lettingId: id('letting') };

const lettingOperations: Operation[] = [
	pageOperation({
		name: 'create_letting',
		description:
			'Starts a Neuvermietung of a unit: the terms offered. Then add viewing slots, applicants, and finally accept_applicant.',
		path: '/lettings',
		fields: lettingFields,
		required: ['unitId', 'availableFrom', 'baseRent'],
		route: '/vermietung/neu',
		action: 'create'
	}),
	pageOperation({
		name: 'update_letting',
		description: `Changes the terms of a Neuvermietung. ${KEEP}`,
		path: '/lettings/{id}',
		fields: { id: id('letting'), ...lettingTermFields },
		required: ['id'],
		route: '/vermietung/[id]',
		action: 'update',
		current: ({ db, caller }, input) => getLetting(db, caller.user.accountId, String(input.id))
	}),
	pageOperation({
		name: 'close_letting',
		description: 'Closes a Neuvermietung without a new lease, e.g. when the unit stays vacant.',
		path: '/lettings/{id}/close',
		fields: { id: id('letting') },
		required: ['id'],
		route: '/vermietung/[id]',
		action: 'close'
	}),
	pageOperation({
		name: 'delete_letting',
		description: 'Deletes a Neuvermietung with its applicants and viewing slots.',
		path: '/lettings/{id}/delete',
		destructive: true,
		fields: { id: id('letting') },
		required: ['id'],
		route: '/vermietung/[id]',
		action: 'delete'
	}),
	pageOperation({
		name: 'add_viewing_slots',
		description:
			'Adds viewing slots (Besichtigungstermine) of a Neuvermietung on a day: from–to in slots of the given minutes, each for up to capacity parties.',
		path: '/lettings/{id}/slots',
		fields: { id: id('letting'), ...slotFields },
		required: ['id', ...Object.keys(slotFields)],
		route: '/vermietung/[id]',
		action: 'addSlots'
	}),
	pageOperation({
		name: 'delete_viewing_slot',
		description: 'Deletes a viewing slot unless an active applicant has booked it. Sends no email.',
		path: '/lettings/{id}/slots/delete',
		destructive: true,
		fields: { id: id('letting'), slotId: id('viewing slot') },
		required: ['id', 'slotId'],
		route: '/vermietung/[id]',
		action: 'deleteSlot'
	}),
	pageOperation({
		name: 'create_booking_link',
		destructive: true,
		description:
			'Creates the public link where interested parties book a viewing slot. Replaces the previous link and returns bookingUrl once.',
		path: '/lettings/{id}/booking-link',
		fields: { id: id('letting') },
		required: ['id'],
		route: '/vermietung/[id]',
		action: 'bookingLink'
	}),
	pageOperation({
		name: 'revoke_booking_link',
		description: 'Switches off the booking link of a Neuvermietung.',
		path: '/lettings/{id}/booking-link/revoke',
		destructive: true,
		fields: { id: id('letting') },
		required: ['id'],
		route: '/vermietung/[id]',
		action: 'revokeBookingLink'
	}),
	pageOperation({
		name: 'add_applicant',
		description: 'Records an applicant (Interessent) of a Neuvermietung.',
		path: '/lettings/{id}/applicants',
		fields: { id: id('letting'), ...applicantFields },
		required: ['id', 'firstName', 'lastName'],
		route: '/vermietung/[id]',
		action: 'addApplicant'
	}),
	pageOperation({
		name: 'update_applicant',
		description: `Changes an applicant’s details, viewing, notes and rating. ${KEEP}`,
		path: '/applicants/{id}',
		fields: { ...applicantKeys, ...applicantFields },
		required: ['id', 'lettingId'],
		current: ({ db, caller }, input) =>
			getApplicant(db, caller.user.accountId, String(input.lettingId), String(input.id)),
		route: '/vermietung/[id]/interessenten/[applicantId]',
		action: 'update',
		params: applicantParams,
		paramFields: ['id', 'lettingId']
	}),
	pageOperation({
		name: 'set_applicant_status',
		description: 'Moves an applicant to another status.',
		path: '/applicants/{id}/status',
		fields: {
			...applicantKeys,
			status: oneOf([...openStatuses, ...closedStatuses], 'The new status.')
		},
		required: ['id', 'lettingId', 'status'],
		route: '/vermietung/[id]/interessenten/[applicantId]',
		action: 'status',
		params: applicantParams,
		paramFields: ['id', 'lettingId']
	}),
	pageOperation({
		name: 'set_applicant_proof',
		description: 'Records whether an applicant has shown a proof (ID, credit report, income, WBS).',
		path: '/applicants/{id}/proof',
		fields: {
			...applicantKeys,
			key: oneOf(['idCheckedOn', 'creditProofOn', 'incomeProofOn', 'wbsProofOn'], 'The proof.'),
			shown: { ...flag('true when shown, false to take it back.'), on: '1' }
		},
		required: ['id', 'lettingId', 'key', 'shown'],
		route: '/vermietung/[id]/interessenten/[applicantId]',
		action: 'proof',
		params: applicantParams,
		paramFields: ['id', 'lettingId']
	}),
	pageOperation({
		name: 'create_self_disclosure_link',
		destructive: true,
		description:
			'Creates the link where an applicant fills in the Mieterselbstauskunft. Replaces the previous link and returns linkUrl once with its expiry.',
		path: '/applicants/{id}/disclosure-link',
		fields: applicantKeys,
		required: ['id', 'lettingId'],
		route: '/vermietung/[id]/interessenten/[applicantId]',
		action: 'link',
		params: applicantParams,
		paramFields: ['id', 'lettingId']
	}),
	pageOperation({
		name: 'revoke_self_disclosure_link',
		description: 'Switches off an applicant’s self-disclosure link.',
		path: '/applicants/{id}/disclosure-link/revoke',
		destructive: true,
		fields: applicantKeys,
		required: ['id', 'lettingId'],
		route: '/vermietung/[id]/interessenten/[applicantId]',
		action: 'revoke',
		params: applicantParams,
		paramFields: ['id', 'lettingId']
	}),
	pageOperation({
		name: 'accept_applicant',
		destructive: true,
		description:
			'Gives an applicant the Zusage: the others are closed, the persons moving in become tenants, and the answer names the tenantIds and unitId for create_lease with the letting’s terms.',
		path: '/applicants/{id}/accept',
		fields: applicantKeys,
		required: ['id', 'lettingId'],
		route: '/vermietung/[id]/interessenten/[applicantId]',
		action: 'accept',
		params: applicantParams,
		paramFields: ['id', 'lettingId'],
		result: (_, outcome) => {
			const query = new URLSearchParams(outcome.location?.split('?')[1]);
			return { ok: true, unitId: query.get('unitId'), tenantIds: query.getAll('tenantId') };
		}
	}),
	pageOperation({
		name: 'delete_applicant',
		description: 'Deletes an applicant with their self-disclosure.',
		path: '/applicants/{id}/delete',
		destructive: true,
		fields: applicantKeys,
		required: ['id', 'lettingId'],
		route: '/vermietung/[id]/interessenten/[applicantId]',
		action: 'delete',
		params: applicantParams,
		paramFields: ['id', 'lettingId']
	})
];

export const workflowOperations: Operation[] = [
	...rentOperations,
	...ledgerOperations,
	...costOperations,
	...allocationOperations,
	...statementInputOperations,
	...propertyOperations,
	...everydayOperations,
	...bankOperations,
	...appointmentOperations,
	...appointmentManagement,
	...handoverOperations,
	...lettingOperations
];
