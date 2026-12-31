import { cappingPercents } from '../../domain/comparative-rent';
import { formRentOf } from '../../forms/leases';
import { buildingUseLabels, stateLabels } from '../../labels';
import { unitKinds } from '../../units';
import {
	heatingCostModels,
	leaseKinds,
	letterLanguages,
	operatingCostModels,
	propertyKinds,
	rentModels,
	terminatedByParties,
	depositTransactionKinds
} from '../db/schema';
import { getLease, leaseInputOf } from '../leases';
import { getProperty, getUnit } from '../properties';
import { getTenant } from '../tenants';
import { ApiError } from './errors';
import { cents, date, flag, id, ids, integer, month, number, oneOf, text } from './fields';
import type { ApiContext, Operation } from './operations';
import { pageOperation, type ActionField, type Input } from './page-operation';

// The master data and leases: tenants, properties, units, leases with their parties, persons and
// deposit. Every write runs the form action of the page that offers it, see page-operation.ts.

const KEEP = 'Fields left out keep their value; a field cannot be emptied here.';
const REFUSED = 'A refused input answers with the messages of the form, in German.';

const tenantFields: Record<string, ActionField> = {
	salutation: text('E.g. "Frau", "Herr".', 50),
	companyName: text('For a company: its name; firstName and lastName are then its contact.'),
	firstName: text('First name.', 100),
	lastName: text('Last name.', 100),
	birthDate: date('Date of birth.'),
	email: text('E-mail address.', 254),
	phone: text('Phone number.', 50),
	street: text(
		'Street and number of a postal address of their own; leave out when letters go to the rented unit.'
	),
	postalCode: text('Postal code of that address.', 5),
	city: text('City of that address.', 100),
	notes: text('Notes.', 2000)
};

const propertyFields: Record<string, ActionField> = {
	name: text('A short name, e.g. "Lindenstraße 5".', 100),
	street: text('Street and number.'),
	postalCode: text('Five-digit postal code.', 5),
	city: text('City.', 100),
	kind: oneOf(propertyKinds, 'building (own building, default) or condominium (Eigentumswohnung).'),
	associationManager: text('For a condominium: the WEG-Verwalter.'),
	ownershipShare: number('For a condominium: its MEA, e.g. 85.', 0),
	ownershipShareTotal: number('For a condominium: the MEA of the whole WEG, e.g. 1000.', 0),
	buildingUse: oneOf(
		Object.keys(buildingUseLabels),
		'residential (default) or non_residential, for the CO₂ split.'
	),
	state: oneOf(Object.keys(stateLabels), 'The Bundesland, for public holidays.'),
	cappingPercent: oneOf(
		cappingPercents.map(String),
		'Kappungsgrenze under § 558 BGB in percent (default 20).'
	),
	vacancyPersons: integer(
		'Persons a vacant unit counts with in the persons key (default 1).',
		0,
		10
	),
	acquisitionDate: date(
		'Kaufdatum (Übergang von Nutzen und Lasten). Vacancy in the analysis counts from it; also the start of the AfA.'
	),
	notes: text('Notes.', 2000)
};

const unitFields: Record<string, ActionField> = {
	name: text('E.g. "EG links", "Garage 2".', 100),
	kind: oneOf(unitKinds, 'The kind of unit.'),
	floorArea: number('Living or usable area in m².', 0),
	heatedArea: number('Heated area in m² (§ 7 HeizKV), if it differs from the floor area.', 0),
	floor: text('E.g. "EG", "1. OG".', 50),
	rooms: number('Number of rooms, e.g. 2.5.', 0),
	notes: text('Notes.', 2000)
};

const leaseTermFields: Record<string, ActionField> = {
	mainTenantIds: ids(
		'Parties to address by name, including at least one main tenant for every day of the lease.'
	),
	contactTenantId: id('preferred contact among the parties, independent of the main tenants'),
	startDate: date('First day of the lease.'),
	endDate: date('Last day of a fixed-term lease; leave out for an open-ended one.'),
	kind: oneOf(leaseKinds, 'The kind of lease.'),
	rentModel: oneOf(
		rentModels,
		'fixed, graduated (Staffelmiete; steps via add_graduated_rent_step) or indexed (Indexmiete; needs indexBaseMonth and indexBaseValue).'
	),
	operatingCostModel: oneOf(
		operatingCostModels,
		'Betriebskosten: prepayment (Vorauszahlung, settled yearly), flat (Pauschale) or inclusive (in the rent).'
	),
	heatingCostModel: oneOf(
		heatingCostModels,
		'Heizkosten: prepayment, flat or tenant_contract (own supply contract of the tenant).'
	),
	baseRent: cents('Monthly Kaltmiete of the unit, without a garage rented with it.'),
	parkingRent: cents('Monthly rent of a garage or parking space rented with the unit.'),
	operatingCostPrepayment: cents('Monthly Betriebskosten prepayment or flat rate.'),
	heatingCostPrepayment: cents('Monthly heating cost prepayment or flat rate.'),
	securityDeposit: cents('Agreed Kaution.'),
	persons: integer('Persons living in the unit (default 1).', 0, 20),
	rentDueDay: integer('Rent is due on this working day of the month (default 3).', 1, 20),
	ledgerStart: date(
		'First day of the rent account (Mietkonto); for a lease that began earlier, by default the first of the current month.'
	),
	indexBaseMonth: month('For an indexed rent: the month of the base index value.'),
	indexBaseValue: number('For an indexed rent: the consumer price index of that month.', 0),
	indexBaseYear: text('For an indexed rent: the base year of the index (default 2020).', 4),
	indexThresholdPercent: number(
		'For a residential indexed rent: minimum VPI increase for a reminder, in percent (e.g. 2.5, at most two decimals). Omit for the annual date on creation.',
		0.01,
		100
	),
	letterLanguage: oneOf(
		letterLanguages,
		'Use de for a German operating cost statement (default) or en to append an English translation.'
	),
	notes: text('Notes.', 2000)
};

async function leaseValues(
	db: Parameters<typeof getLease>[0],
	accountId: string,
	leaseId: string
): Promise<Record<string, unknown> | undefined> {
	const lease = await getLease(db, accountId, leaseId);
	if (!lease) return undefined;
	const input = leaseInputOf(lease);
	return { ...input, baseRent: formRentOf(input) };
}

export const recordOperations: Operation[] = [
	// Tenants
	pageOperation({
		name: 'create_tenant',
		description: `Creates a tenant (Mieter). ${REFUSED}`,
		path: '/tenants',
		fields: tenantFields,
		required: ['firstName', 'lastName'],
		route: '/mieter/neu',
		action: 'create',
		// The page goes on to a new lease for the tenant: /vertraege/neu?tenantId=<id>.
		result: (_, outcome) => ({
			ok: true,
			id: new URLSearchParams(outcome.location?.split('?')[1]).get('tenantId')
		})
	}),
	pageOperation({
		name: 'update_tenant',
		description: `Changes a tenant's details. ${KEEP} ${REFUSED}`,
		path: '/tenants/{id}',
		fields: { id: id('tenant'), ...tenantFields },
		required: ['id'],
		route: '/mieter/[id]/bearbeiten',
		action: 'update',
		current: ({ db, caller }, input) => getTenant(db, caller.user.accountId, String(input.id))
	}),
	pageOperation({
		name: 'archive_tenant',
		description:
			'Archives a tenant who moved out: they leave lists and selects, their leases and records stay. Refused while one of their leases has not ended.',
		path: '/tenants/{id}/archive',
		fields: { id: id('tenant') },
		required: ['id'],
		route: '/mieter/[id]',
		action: 'archive'
	}),
	pageOperation({
		name: 'restore_tenant',
		description: 'Brings an archived tenant back.',
		path: '/tenants/{id}/restore',
		fields: { id: id('tenant') },
		required: ['id'],
		route: '/mieter/[id]',
		action: 'restore'
	}),
	pageOperation({
		name: 'delete_tenant',
		description:
			'Deletes a tenant for good. Only possible while nothing refers to them (no lease); otherwise archive them.',
		path: '/tenants/{id}/delete',
		destructive: true,
		fields: { id: id('tenant') },
		required: ['id'],
		route: '/mieter/[id]',
		action: 'delete'
	}),

	// Properties and units
	pageOperation({
		name: 'create_property',
		description: `Creates a property (Objekt): an own building or an Eigentumswohnung in a WEG. Add its units with create_unit. ${REFUSED}`,
		path: '/properties',
		fields: propertyFields,
		required: ['name', 'street', 'postalCode', 'city'],
		route: '/objekte/neu',
		action: 'create'
	}),
	pageOperation({
		name: 'update_property',
		description: `Changes a property's details. ${KEEP} ${REFUSED}`,
		path: '/properties/{id}',
		fields: { id: id('property'), ...propertyFields },
		required: ['id'],
		route: '/objekte/[id]/bearbeiten',
		action: 'update',
		current: ({ db, caller }, input) => getProperty(db, caller.user.accountId, String(input.id))
	}),
	pageOperation({
		name: 'archive_property',
		description:
			'Archives a property, e.g. after selling it: it leaves lists and selects, its records stay. Refused while a lease on its units has not ended.',
		path: '/properties/{id}/archive',
		fields: { id: id('property') },
		required: ['id'],
		route: '/objekte/[id]/bearbeiten',
		action: 'archive'
	}),
	pageOperation({
		name: 'restore_property',
		description: 'Brings an archived property back.',
		path: '/properties/{id}/restore',
		fields: { id: id('property') },
		required: ['id'],
		route: '/objekte/[id]/bearbeiten',
		action: 'restore'
	}),
	pageOperation({
		name: 'delete_property',
		description:
			'Deletes a property with its units for good. Only possible while nothing refers to it (leases, costs, statements); otherwise archive it.',
		path: '/properties/{id}/delete',
		destructive: true,
		fields: { id: id('property') },
		required: ['id'],
		route: '/objekte/[id]/bearbeiten',
		action: 'delete'
	}),
	pageOperation({
		name: 'create_unit',
		description: `Adds a unit (Einheit: flat, commercial unit, parking space) to a property. ${REFUSED}`,
		path: '/properties/{id}/units',
		fields: { id: id('property'), ...unitFields },
		required: ['id', 'name', 'kind'],
		route: '/objekte/[id]',
		action: 'createUnit'
	}),
	pageOperation({
		name: 'update_unit',
		description: `Changes a unit's details. ${KEEP} ${REFUSED}`,
		path: '/units/{id}',
		fields: { id: id('unit'), ...unitFields },
		required: ['id'],
		route: '/objekte/[id]/einheiten/[unitId]/bearbeiten',
		action: 'update',
		params: unitParams,
		current: ({ db, caller }, input) => getUnit(db, caller.user.accountId, String(input.id))
	}),
	pageOperation({
		name: 'delete_unit',
		description: 'Deletes a unit for good. Only possible while no lease or record refers to it.',
		path: '/units/{id}/delete',
		destructive: true,
		fields: { id: id('unit') },
		required: ['id'],
		route: '/objekte/[id]/einheiten/[unitId]',
		action: 'delete',
		params: unitParams
	}),

	pageOperation({
		name: 'create_room',
		description: `Adds a separately rentable room to an apartment. The dates describe when it is available for letting, including vacancies. Read the resulting room id with get_property. ${REFUSED}`,
		path: '/units/{id}/rooms',
		fields: {
			id: id('unit'),
			name: text('Room name.', 80),
			floorArea: number('Private area in m².', 0),
			startDate: date('First day available.'),
			endDate: date('Last day available.')
		},
		required: ['id', 'name', 'floorArea', 'startDate'],
		route: '/objekte/[id]/einheiten/[unitId]',
		action: 'room',
		params: unitParams
	}),
	// Leases
	pageOperation({
		name: 'create_lease',
		description: `Creates a lease (Mietvertrag) of a unit with one or more existing tenants (create them first with create_tenant). The rent charges of the Mietkonto follow from it. Without mainTenantIds, the legacy first-tenant or family addressing applies. ${REFUSED}`,
		path: '/leases',
		fields: {
			unitId: id('rented unit'),
			roomId: id('room of this apartment from get_property, omitted for the entire unit'),
			extraUnitIds: ids('Further units rented with it, e.g. a garage.'),
			tenantIds: ids('All tenants of this lease.'),
			...leaseTermFields,
			openingBalance: cents(
				'Anfangssaldo of the Mietkonto at its start: positive = the tenant owes it (Rückstand), negative = credit (Guthaben).',
				-100_000_000_00
			)
		},
		required: [
			'unitId',
			'tenantIds',
			'startDate',
			'kind',
			'rentModel',
			'operatingCostModel',
			'heatingCostModel',
			'baseRent'
		],
		route: '/vertraege/neu',
		action: 'create'
	}),
	pageOperation({
		name: 'update_lease',
		description: `Changes a lease's terms as agreed at its start. Changes of the rent later on are rent changes (record_rent_change, add_graduated_rent_step, …), changes of persons add_lease_persons, the end end_lease. The units cannot change: end the lease and create a new one. Omitted fields keep their values. Only the index reminder threshold can be cleared, with resetIndexThreshold. ${REFUSED}`,
		path: '/leases/{id}',
		fields: {
			id: id('lease'),
			...leaseTermFields,
			resetIndexThreshold: flag('Remove the reminder threshold and keep the indexed rent.')
		},
		required: ['id'],
		route: '/vertraege/[id]/bearbeiten',
		action: 'update',
		extraForm: (input) => (input.resetIndexThreshold ? { indexThresholdPercent: '' } : {}),
		current: ({ db, caller }, input) => {
			if (input.resetIndexThreshold && input.indexThresholdPercent !== undefined)
				throw new ApiError(
					400,
					'invalid_input',
					'Set or clear the index threshold in separate requests.'
				);
			return leaseValues(db, caller.user.accountId, String(input.id));
		},
		keep: ['tenantIds', 'terminatedAt', 'terminatedBy']
	}),
	pageOperation({
		name: 'end_lease',
		description:
			'Records a notice (Kündigung) and the end of the lease. An end before the legal notice period (§ 573c / § 580a BGB) is refused unless earlyEndAgreed. Months after the end leave the Mietkonto.',
		path: '/leases/{id}/end',
		destructive: true,
		fields: {
			id: id('lease'),
			terminatedAt: date('The day the notice was received.'),
			terminatedBy: oneOf(terminatedByParties, 'Who gave notice.'),
			endDate: date('The last day of the lease.'),
			earlyEndAgreed: flag('An earlier end was agreed with the other side (Aufhebungsvertrag).')
		},
		required: ['id', 'terminatedAt', 'terminatedBy', 'endDate'],
		route: '/vertraege/[id]',
		action: 'end'
	}),
	pageOperation({
		name: 'delete_lease',
		description:
			'Deletes a lease for good with its Mietkonto. Only possible while nothing else refers to it (payments, statements); a lease that really ran is ended instead.',
		path: '/leases/{id}/delete',
		destructive: true,
		fields: { id: id('lease') },
		required: ['id'],
		route: '/vertraege/[id]',
		action: 'delete'
	}),
	pageOperation({
		name: 'add_lease_tenant',
		description:
			'Adds an existing tenant to a lease as a further party, from the start or from the day they join.',
		path: '/leases/{id}/tenants',
		fields: {
			id: id('lease'),
			tenantId: id('tenant'),
			joinedOn: date('The day they join; leave out for from the start.')
		},
		required: ['id', 'tenantId'],
		route: '/vertraege/[id]',
		action: 'addParty'
	}),
	pageOperation({
		name: 'update_lease_tenant',
		description:
			'Sets the days a tenant joined and left a lease, e.g. when a co-tenant moves out. Both left out = a party for the whole term.',
		path: '/leases/{id}/tenants/update',
		fields: {
			id: id('lease'),
			tenantId: id('tenant'),
			joinedOn: date('The day they joined; leave out for from the start.'),
			leftOn: date('The day they left; leave out while they stay.')
		},
		required: ['id', 'tenantId'],
		route: '/vertraege/[id]',
		action: 'updateParty'
	}),
	pageOperation({
		name: 'add_lease_persons',
		description:
			'Records that a different number of persons lives in the unit from a date on (Personenstand), for the persons key of the operating costs.',
		path: '/leases/{id}/persons',
		fields: {
			id: id('lease'),
			validFrom: date('From this day on.'),
			persons: integer('Number of persons.', 0, 20),
			note: text('E.g. "Geburt", "Auszug Sohn".')
		},
		required: ['id', 'validFrom', 'persons'],
		route: '/vertraege/[id]',
		action: 'addPersons'
	}),
	pageOperation({
		name: 'update_lease_persons',
		description: 'Changes a later entry of the persons history (not the one at the start).',
		path: '/leases/{id}/persons/update',
		fields: {
			id: id('lease'),
			rowId: id('persons entry'),
			validFrom: date('From this day on.'),
			persons: integer('Number of persons.', 0, 20),
			note: text('Note.')
		},
		required: ['id', 'rowId', 'validFrom', 'persons'],
		route: '/vertraege/[id]',
		action: 'updatePersons'
	}),
	pageOperation({
		name: 'delete_lease_persons',
		description: 'Deletes a later entry of the persons history.',
		path: '/leases/{id}/persons/delete',
		destructive: true,
		fields: { id: id('lease'), rowId: id('persons entry') },
		required: ['id', 'rowId'],
		route: '/vertraege/[id]',
		action: 'deletePersons'
	}),

	// Deposit (Kaution)
	pageOperation({
		name: 'record_deposit_movement',
		description:
			'Books a movement of the Kaution of a lease: received from the tenant, interest, returned to the tenant or withheld.',
		path: '/leases/{id}/deposit',
		fields: {
			id: id('lease'),
			date: date('The day of the movement.'),
			kind: oneOf(depositTransactionKinds, 'What happened.'),
			amount: cents('The amount, without sign.', 1),
			note: text('Note.', 500)
		},
		required: ['id', 'date', 'kind', 'amount'],
		route: '/vertraege/[id]/kaution',
		action: 'add'
	}),
	pageOperation({
		name: 'update_deposit_movement',
		description: 'Changes a movement of the Kaution (see get_lease for the movements).',
		path: '/leases/{id}/deposit/update',
		fields: {
			id: id('lease'),
			movementId: id('deposit movement'),
			date: date('The day of the movement.'),
			kind: oneOf(depositTransactionKinds, 'What happened.'),
			amount: cents('The amount, without sign.', 1),
			note: text('Note.', 500)
		},
		required: ['id', 'movementId', 'date', 'kind', 'amount'],
		route: '/vertraege/[id]/kaution',
		action: 'update'
	}),
	pageOperation({
		name: 'delete_deposit_movement',
		description: 'Deletes a movement of the Kaution.',
		path: '/leases/{id}/deposit/delete',
		destructive: true,
		fields: { id: id('lease'), movementId: id('deposit movement') },
		required: ['id', 'movementId'],
		route: '/vertraege/[id]/kaution',
		action: 'delete'
	}),
	pageOperation({
		name: 'create_deposit_settlement',
		description:
			'Settles the Kaution after the end of the lease (Kautionsabrechnung): interest, up to five deductions (label1/amount1 …) and, with offsetArrears, the arrears of the Mietkonto. Refused while an instalment agreement requires review (instalmentReview); offsetting arrears with an instalment agreement requires today’s date. The letter is then in the app.',
		path: '/leases/{id}/deposit/settlement',
		fields: {
			id: id('lease'),
			date: date('The day of the settlement.'),
			interest: cents('Interest earned on the deposit.'),
			...Object.fromEntries(
				[1, 2, 3, 4, 5].flatMap((row) => [
					[`label${row}`, text(`Reason of deduction ${row}, e.g. "Malerarbeiten".`)],
					[`amount${row}`, cents(`Amount of deduction ${row}.`)]
				])
			),
			offsetArrears: flag('Offset the arrears of the Mietkonto against the deposit.')
		},
		required: ['id', 'date'],
		route: '/vertraege/[id]/kaution',
		action: 'settle'
	}),
	pageOperation({
		name: 'delete_deposit_settlement',
		description: 'Deletes the Kautionsabrechnung of a lease with its movements.',
		path: '/leases/{id}/deposit/settlement/delete',
		destructive: true,
		fields: { id: id('lease') },
		required: ['id'],
		route: '/vertraege/[id]/kaution',
		action: 'deleteSettlement'
	})
];

/** The route parameters of a unit's pages: its property and itself. */
async function unitParams(
	{ db, caller }: ApiContext,
	input: Input
): Promise<Record<string, string>> {
	const unit = await getUnit(db, caller.user.accountId, String(input.id));
	// An unknown unit still reaches the page, which answers 404.
	return { id: unit?.propertyId ?? 'unknown', unitId: String(input.id) };
}
