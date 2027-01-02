import type { Instalment } from '../../domain/instalments';
import { roomKeys } from '../../domain/room-allocation';
import { sql } from 'drizzle-orm';
import {
	type AnySQLiteColumn,
	index,
	integer,
	primaryKey,
	real,
	sqliteTable,
	text,
	uniqueIndex
} from 'drizzle-orm/sqlite-core';
import { lineKinds } from '../../domain/association-import';
import type { CappingPercent } from '../../domain/comparative-rent';
import { amountInputs } from '../../money';
import { unitKinds } from '../../units';
import { germanStates, type GermanState } from '../../working-days';

// Every record belongs to an account. The hosted variant serves many accounts from one database;
// a self-hosted instance simply has a single account. Amounts are integer euro cents, dates are
// ISO strings (YYYY-MM-DD). Every foreign key column leads an index. No foreign key has a delete
// action: what deleting a row does to the rows pointing at it is in dependents.ts. Schema changes
// must keep the existing data, see .github/MIGRATIONS.md.

const id = () =>
	text('id')
		.primaryKey()
		.$defaultFn(() => crypto.randomUUID());

const createdAt = () =>
	integer('created_at', { mode: 'timestamp_ms' })
		.notNull()
		.default(sql`(unixepoch('subsec') * 1000)`);

const accountId = () =>
	text('account_id')
		.notNull()
		.references(() => accounts.id, { onDelete: 'no action' });

const bool = (name: string, fallback: boolean) =>
	integer(name, { mode: 'boolean' }).notNull().default(fallback);

export const subscriptionStatuses = ['none', 'trialing', 'active', 'past_due', 'canceled'] as const;
export type SubscriptionStatus = (typeof subscriptionStatuses)[number];

/** What the chat assistant may do in an account, see accounts.assistantRole. */
export const assistantRoles = ['help', 'read', 'write'] as const;
export type AssistantRole = (typeof assistantRoles)[number];

export const accounts = sqliteTable(
	'accounts',
	{
		id: id(),
		name: text('name').notNull(),
		/** Legacy default sender fields mirrored from the default sender_profiles row for older installations. */
		landlordName: text('landlord_name'),
		street: text('street'),
		postalCode: text('postal_code'),
		city: text('city'),
		/** Legacy sender fields retained for older installations and letters issued before 0099. */
		iban: text('iban'),
		bankName: text('bank_name'),
		/** Beraternummer and Mandantennummer for the DATEV Buchungsstapel, both optional. */
		datevAdvisorNumber: text('datev_advisor_number'),
		datevClientNumber: text('datev_client_number'),
		/** Set once the standard cost categories and keys are seeded, so they are seeded only once. */
		operatingCostDefaultsSeeded: bool('operating_cost_defaults_seeded', false),
		/** When the free trial ends; null: 30 days after the account was created. */
		trialEndsAt: integer('trial_ends_at', { mode: 'timestamp_ms' }),
		stripeCustomerId: text('stripe_customer_id'),
		stripeSubscriptionId: text('stripe_subscription_id'),
		subscriptionStatus: text('subscription_status', { enum: subscriptionStatuses })
			.notNull()
			.default('none'),
		currentPeriodEnd: integer('current_period_end', { mode: 'timestamp_ms' }),
		/** The Stripe price of the subscription, kept after it ends. */
		stripePriceId: text('stripe_price_id'),
		/**
		 * The Checkout session last opened for the account, until its webhook arrives. Another
		 * Checkout reuses it while it is open, so two sessions cannot both start a subscription.
		 */
		stripeCheckoutSessionId: text('stripe_checkout_session_id'),
		/**
		 * What the chat assistant may do in the account, set by the owner under Zugänge: answer from
		 * the documentation only ('help'), also read the account's data ('read'), or also change it
		 * after the user confirmed each change ('write').
		 */
		assistantRole: text('assistant_role', { enum: assistantRoles }).notNull().default('help'),
		createdAt: createdAt()
	},
	(table) => [
		// The webhook looks accounts up by these, so they identify exactly one account.
		uniqueIndex('accounts_stripe_customer_unique')
			.on(table.stripeCustomerId)
			.where(sql`${table.stripeCustomerId} is not null`),
		uniqueIndex('accounts_stripe_subscription_unique')
			.on(table.stripeSubscriptionId)
			.where(sql`${table.stripeSubscriptionId} is not null`)
	]
);

/** Reusable landlord sender profile (Vermieter / Absender) for letters, statements and reports. */
export const senderProfiles = sqliteTable(
	'sender_profiles',
	{
		/** Unique identifier of the sender profile. */
		id: id(),
		/** Owning account of the sender profile. */
		accountId: accountId(),
		/** Name of the landlord or management company; nullable so legacy defaults without a name migrate cleanly. */
		landlordName: text('landlord_name'),
		/** Street and house number of the sender address. */
		street: text('street'),
		/** Five-digit German postal code of the sender address. */
		postalCode: text('postal_code'),
		/** City of the sender address. */
		city: text('city'),
		/** Whether this profile is the account's default sender (at most one per account). */
		isDefault: bool('is_default', false),
		/** When the sender profile was created. */
		createdAt: createdAt()
	},
	(table) => [
		index('sender_profiles_account_id_idx').on(table.accountId),
		uniqueIndex('sender_profiles_account_default_unique')
			.on(table.accountId)
			.where(sql`${table.isDefault} = 1`)
	]
);

/** Stripe webhook events already processed, so a retried delivery changes nothing twice. */
export const stripeEvents = sqliteTable('stripe_events', {
	/** The Stripe event id (evt_…). */
	id: text('id').primaryKey(),
	type: text('type').notNull(),
	receivedAt: createdAt()
});

/**
 * Addresses that have had a free trial, as keyed fingerprints (see trials.ts). They outlive the
 * account, so deleting it and registering again with the same address starts no second trial.
 */
export const trialClaims = sqliteTable('trial_claims', {
	/** HMAC-SHA-256 of the canonical address, hex. */
	id: text('id').primaryKey(),
	createdAt: createdAt()
});

/**
 * Accounts that were deleted, by id only. A restore of the database brings them back from a
 * backup, so the hourly job deletes every account listed here again (see redeleteAccounts). Kept
 * as long as a backup can still hold the account.
 */
export const deletedAccounts = sqliteTable('deleted_accounts', {
	id: text('id').primaryKey(),
	createdAt: createdAt()
});

export const buildingUses = ['residential', 'non_residential'] as const;
export type BuildingUse = (typeof buildingUses)[number];

/**
 * building = the landlord's own building, whose bills they receive themselves; condominium = an
 * Eigentumswohnung in a WEG, whose costs come from the Verwalter's Hausgeldabrechnung.
 */
export const propertyKinds = ['building', 'condominium'] as const;
export type PropertyKind = (typeof propertyKinds)[number];

/** Objekt: a building or plot with one or more units, or an Eigentumswohnung in a WEG. */
export const properties = sqliteTable(
	'properties',
	{
		id: id(),
		accountId: accountId(),
		/** A lease can override its property's rent account. */
		rentBankAccountId: text('rent_bank_account_id').references(() => bankAccounts.id, {
			onDelete: 'no action'
		}),
		/** Optional sender profile overriding the account's default landlord sender for this property. */
		senderProfileId: text('sender_profile_id').references(() => senderProfiles.id, {
			onDelete: 'no action'
		}),
		name: text('name').notNull(),
		street: text('street').notNull(),
		postalCode: text('postal_code').notNull(),
		city: text('city').notNull(),
		kind: text('kind', { enum: propertyKinds }).notNull().default('building'),
		/** For a condominium: the WEG-Verwalter, who sends the Hausgeldabrechnung. */
		associationManager: text('association_manager'),
		/** For a condominium: its Miteigentumsanteil (MEA) and the MEA of the whole WEG, e.g. 85 of 1000. */
		ownershipShare: real('ownership_share'),
		ownershipShareTotal: real('ownership_share_total'),
		/** Wohngebäude or Nichtwohngebäude (§ 8 CO2KostAufG: 50/50 split for the latter). */
		buildingUse: text('building_use', { enum: buildingUses }).notNull().default('residential'),
		/** Bundesland, for its public holidays in due dates and deadlines; null counts nationwide only. */
		state: text('state', { enum: germanStates }).$type<GermanState>(),
		/** Kappungsgrenze for § 558 BGB increases over three years, 20 or 15 percent. */
		cappingPercent: integer('capping_percent').$type<CappingPercent>().notNull().default(20),
		/** Persons a vacant unit counts with in the persons key; that share stays with the landlord. */
		vacancyPersons: integer('vacancy_persons').notNull().default(1),
		/**
		 * For the AfA in the tax overview: the day of acquisition (Übergang von Nutzen und Lasten),
		 * the Anschaffungskosten in cents (price plus Nebenkosten), the share of the building in
		 * percent (the rest is land, which is not depreciated) and the yearly AfA rate in percent.
		 */
		acquisitionDate: text('acquisition_date'),
		acquisitionCost: integer('acquisition_cost'),
		buildingShare: real('building_share'),
		depreciationRate: real('depreciation_rate'),
		/** For the Rendite: what the bank lent for the purchase, in cents; the rest is equity. */
		loanAmount: integer('loan_amount'),
		notes: text('notes'),
		/**
		 * Where the address lies, from the geocoder (see geocoding.ts), and the address it was asked
		 * for; a changed address is asked again. Null coordinates with an address: it found nothing.
		 */
		latitude: real('latitude'),
		longitude: real('longitude'),
		geocodedAddress: text('geocoded_address'),
		/** The day it was archived (e.g. sold); hidden from lists and selects, its history stays. */
		archivedAt: text('archived_at'),
		createdAt: createdAt()
	},
	(table) => [
		index('properties_rent_bank_account_id_idx').on(table.rentBankAccountId),
		index('properties_sender_profile_id_idx').on(table.senderProfileId),
		index('properties_account_id_idx').on(table.accountId)
	]
);

/** Einheit: an apartment, commercial unit or parking space within a property. */
export const units = sqliteTable(
	'units',
	{
		id: id(),
		accountId: accountId(),
		propertyId: text('property_id')
			.notNull()
			.references(() => properties.id, { onDelete: 'no action' }),
		name: text('name').notNull(),
		kind: text('kind', { enum: unitKinds }).notNull(),
		/** Floor area in square metres. */
		floorArea: real('floor_area'),
		/**
		 * The floor area of the heated rooms (§ 7 Abs. 1 Satz 5 HeizKV), for keys that split heating
		 * by it; null: the floor area.
		 */
		heatedArea: real('heated_area'),
		floor: text('floor'),
		rooms: real('rooms'),
		notes: text('notes'),
		createdAt: createdAt()
	},
	(table) => [
		index('units_account_id_idx').on(table.accountId),
		index('units_property_id_idx').on(table.propertyId)
	]
);

/** Separately rentable room of an apartment (WG-Zimmer). units.rooms stays a room count. */
export const unitRooms = sqliteTable(
	'unit_rooms',
	{
		id: id(),
		accountId: accountId(),
		unitId: text('unit_id')
			.notNull()
			.references(() => units.id, { onDelete: 'no action' }),
		/** Room name unique within the apartment over overlapping availability periods. */
		name: text('name').notNull(),
		/** Private floor area of the room in m², excluding shared spaces. */
		floorArea: real('floor_area').notNull(),
		/** First day the room is available for individual letting (ISO date). */
		startDate: text('start_date').notNull(),
		/** Last day the room is available for individual letting; null while open-ended. */
		endDate: text('end_date')
	},
	(table) => [
		index('unit_rooms_account_idx').on(table.accountId),
		index('unit_rooms_unit_idx').on(table.unitId)
	]
);

/** Mieter: a party to a lease. */
export const tenants = sqliteTable(
	'tenants',
	{
		id: id(),
		accountId: accountId(),
		salutation: text('salutation'),
		/**
		 * A company that rents (a shop, an office, a garage for a business): it is the tenant the
		 * lists and letters name, and the person below is its contact. Null for a private person.
		 */
		companyName: text('company_name'),
		firstName: text('first_name').notNull(),
		lastName: text('last_name').notNull(),
		/** ISO date, optional: e.g. for a Wohnberechtigungsschein or the Mieterselbstauskunft. */
		birthDate: text('birth_date'),
		email: text('email'),
		phone: text('phone'),
		/** Postal address for letters; usually the rented unit, so optional. */
		street: text('street'),
		postalCode: text('postal_code'),
		city: text('city'),
		notes: text('notes'),
		/** The day it was archived (moved out); hidden from lists and selects, its history stays. */
		archivedAt: text('archived_at'),
		createdAt: createdAt()
	},
	(table) => [index('tenants_account_id_idx').on(table.accountId)]
);

export const leaseKinds = ['residential', 'commercial', 'parking'] as const;
export type LeaseKind = (typeof leaseKinds)[number];

export const rentModels = ['fixed', 'graduated', 'indexed'] as const;
export type RentModel = (typeof rentModels)[number];

/** Vorauszahlung (billed in the statement), Pauschale (never billed) or Inklusivmiete. */
export const operatingCostModels = ['prepayment', 'flat', 'inclusive'] as const;
export type OperatingCostModel = (typeof operatingCostModels)[number];

/**
 * Heizkosten: Vorauszahlung, Pauschale, or tenant_contract: the tenant buys gas or heat directly
 * from the supplier (e.g. for an Etagenheizung), so no heating prepayment is paid to the landlord
 * and the landlord's remaining heating costs (Wartung, § 2 Nr. 4d BetrKV) follow the operating
 * cost model.
 */
export const heatingCostModels = ['prepayment', 'flat', 'tenant_contract'] as const;
export type HeatingCostModel = (typeof heatingCostModels)[number];

export const terminatedByParties = ['tenant', 'landlord'] as const;
export type TerminatedBy = (typeof terminatedByParties)[number];

/**
 * Language of generated letters for a lease. German (`de`) is always the legally binding original;
 * any other language appends a translation with the same figures.
 */
export const letterLanguages = ['de', 'en'] as const;
export type LetterLanguage = (typeof letterLanguages)[number];

/**
 * Mietvertrag: a lease for one main unit (plus extra units in lease_units). The rent and persons
 * columns hold the initial values; the values valid on a day come from rent_changes and
 * lease_persons. Amounts in euro cents.
 */
export const leases = sqliteTable(
	'leases',
	{
		id: id(),
		accountId: accountId(),
		roomId: text('room_id').references(() => unitRooms.id, { onDelete: 'no action' }),
		/** A lease can override its property's rent account. */
		rentBankAccountId: text('rent_bank_account_id').references(() => bankAccounts.id, {
			onDelete: 'no action'
		}),
		unitId: text('unit_id')
			.notNull()
			.references(() => units.id, { onDelete: 'no action' }),
		/** ISO date (YYYY-MM-DD). */
		startDate: text('start_date').notNull(),
		/** ISO date (YYYY-MM-DD); null while the lease runs indefinitely. */
		endDate: text('end_date'),
		baseRent: integer('base_rent').notNull(),
		/** The part of baseRent for a parking space or garage rented with the unit. */
		parkingRent: integer('parking_rent').notNull().default(0),
		operatingCostPrepayment: integer('operating_cost_prepayment').notNull().default(0),
		heatingCostPrepayment: integer('heating_cost_prepayment').notNull().default(0),
		securityDeposit: integer('security_deposit').notNull().default(0),
		kind: text('kind', { enum: leaseKinds }).notNull().default('residential'),
		rentModel: text('rent_model', { enum: rentModels }).notNull().default('fixed'),
		operatingCostModel: text('operating_cost_model', { enum: operatingCostModels })
			.notNull()
			.default('prepayment'),
		heatingCostModel: text('heating_cost_model', { enum: heatingCostModels })
			.notNull()
			.default('prepayment'),
		/** Occupants at the start, for the persons allocation key; later values in lease_persons. */
		persons: integer('persons').notNull().default(1),
		/** The rent is due on the n-th working day of the month (§ 556b BGB: the third). */
		rentDueDay: integer('rent_due_day').notNull().default(3),
		/**
		 * The ledger starts here instead of at startDate when the lease is entered later, so a
		 * lease from 2015 does not show ten years of arrears. Null = startDate.
		 */
		ledgerStart: text('ledger_start'),
		/** ISO date notice was given and by whom, null while none. */
		terminatedAt: text('terminated_at'),
		terminatedBy: text('terminated_by', { enum: terminatedByParties }),
		/** For indexed rents: the VPI month and value the current rent is based on. */
		indexBaseMonth: text('index_base_month'),
		indexBaseValue: real('index_base_value'),
		/** The base year (= 100) of indexBaseValue; a proposal needs VPI values of the same year. */
		indexBaseYear: text('index_base_year').notNull().default('2020'),
		/** Minimum VPI increase for an index rent reminder, in percent. Null keeps the annual date. */
		indexThresholdPercent: real('index_threshold_percent'),
		/** Language for generated letters; `de` prints German only, others append a translation. */
		letterLanguage: text('letter_language', { enum: letterLanguages }).notNull().default('de'),
		notes: text('notes'),
		/**
		 * Legacy addressing only: the tenant named unless all parties share a surname. If absent
		 * or no longer a party, the first by name. Explicit roles live in lease_tenants.
		 */
		mainTenantId: text('main_tenant_id').references((): AnySQLiteColumn => tenants.id, {
			onDelete: 'no action'
		}),
		createdAt: createdAt()
	},
	(table) => [
		index('leases_rent_bank_account_id_idx').on(table.rentBankAccountId),
		index('leases_account_id_idx').on(table.accountId),
		index('leases_room_id_idx').on(table.roomId),
		index('leases_unit_id_idx').on(table.unitId),
		index('leases_main_tenant_id_idx').on(table.mainTenantId)
	]
);

/** Personenstand: how many people live in the unit from a date on, for the persons key. */
export const leasePersons = sqliteTable(
	'lease_persons',
	{
		id: id(),
		accountId: accountId(),
		leaseId: text('lease_id')
			.notNull()
			.references(() => leases.id, { onDelete: 'no action' }),
		validFrom: text('valid_from').notNull(),
		persons: integer('persons').notNull(),
		note: text('note'),
		createdAt: createdAt()
	},
	(table) => [
		index('lease_persons_account_id_idx').on(table.accountId),
		uniqueIndex('lease_persons_unique').on(table.leaseId, table.validFrom)
	]
);

/** A lease can have several tenants, and a tenant can have several leases. */
export const leaseTenants = sqliteTable(
	'lease_tenants',
	{
		leaseId: text('lease_id')
			.notNull()
			.references(() => leases.id, { onDelete: 'no action' }),
		tenantId: text('tenant_id')
			.notNull()
			.references(() => tenants.id, { onDelete: 'no action' }),
		/**
		 * The day a tenant became a party to the lease after its start (a Nachtrag), and the last
		 * day of one who left it before its end. Null: from the start, and to the end.
		 */
		joinedOn: text('joined_on'),
		leftOn: text('left_on'),
		/** Named main tenant for this lease. Null keeps the legacy mainTenantId and family rule. */
		isMainTenant: integer('is_main_tenant', { mode: 'boolean' }),
		/** Preferred contact while a party, independent of the main tenant role. */
		isContact: bool('is_contact', false)
	},
	(table) => [
		primaryKey({ columns: [table.leaseId, table.tenantId] }),
		index('lease_tenants_tenant_id_idx').on(table.tenantId),
		uniqueIndex('lease_tenants_contact_idx')
			.on(table.leaseId)
			.where(sql`${table.isContact} = 1`)
	]
);

/**
 * Extra units rented with the main unit, e.g. a parking space. The main unit is not repeated.
 * Changing the units of a running lease means ending it and starting a new one.
 */
export const leaseUnits = sqliteTable(
	'lease_units',
	{
		accountId: accountId(),
		leaseId: text('lease_id')
			.notNull()
			.references(() => leases.id, { onDelete: 'no action' }),
		unitId: text('unit_id')
			.notNull()
			.references(() => units.id, { onDelete: 'no action' })
	},
	(table) => [
		primaryKey({ columns: [table.leaseId, table.unitId] }),
		index('lease_units_account_id_idx').on(table.accountId),
		index('lease_units_unit_id_idx').on(table.unitId)
	]
);

export const rentChangeReasons = [
	'initial',
	'manual',
	'graduated',
	'indexed',
	'statement',
	'comparative'
] as const;
export type RentChangeReason = (typeof rentChangeReasons)[number];

/** § 558a Abs. 2 BGB: how an increase to the ortsübliche Vergleichsmiete is justified. */
export const comparisonSources = [
	'rent_index',
	'rent_database',
	'expert_opinion',
	'comparable_flats'
] as const;
export type ComparisonSource = (typeof comparisonSources)[number];

export const rentChangeStatuses = ['approved', 'proposed'] as const;

/**
 * Mietänderung: the rent history. The rent valid on a day is the approved row with the latest
 * validFrom on or before that day. Creating a lease inserts the `initial` row.
 */
export const rentChanges = sqliteTable(
	'rent_changes',
	{
		id: id(),
		accountId: accountId(),
		leaseId: text('lease_id')
			.notNull()
			.references(() => leases.id, { onDelete: 'no action' }),
		validFrom: text('valid_from').notNull(),
		baseRent: integer('base_rent').notNull(),
		/** The part of baseRent for a parking space or garage, see leases.parkingRent. */
		parkingRent: integer('parking_rent').notNull().default(0),
		operatingCostPrepayment: integer('operating_cost_prepayment').notNull().default(0),
		heatingCostPrepayment: integer('heating_cost_prepayment').notNull().default(0),
		reason: text('reason', { enum: rentChangeReasons }).notNull(),
		status: text('status', { enum: rentChangeStatuses }).notNull().default('approved'),
		note: text('note'),
		/** For indexed changes: the VPI month and value the new rent is based on. */
		indexMonth: text('index_month'),
		indexValue: real('index_value'),
		/** The base year (= 100) of indexValue. */
		indexBaseYear: text('index_base_year').notNull().default('2020'),
		/**
		 * For indexed changes: the generated letter as approved, its paragraphs and the rows of its
		 * old/new table, and when it was (or is to be) delivered.
		 */
		letterText: text('letter_text'),
		letterTable: text('letter_table', { mode: 'json' }).$type<string[][]>(),
		deliveredOn: text('delivered_on'),
		/**
		 * For a § 558 increase (reason 'comparative'): the ortsübliche Vergleichsmiete in cents per
		 * m², how it is justified, the Kappungsgrenze in percent and the day the tenant consented.
		 * Until the consent the change is proposed; deliveredOn is the day the demand reached the
		 * tenant, and validFrom the day the new rent is due (§ 558b Abs. 1 BGB).
		 */
		comparativeRent: integer('comparative_rent'),
		comparisonSource: text('comparison_source', { enum: comparisonSources }),
		comparisonDetails: text('comparison_details'),
		cappingPercent: integer('capping_percent'),
		consentedOn: text('consented_on'),
		createdBy: text('created_by').references(() => users.id, { onDelete: 'no action' }),
		createdAt: createdAt()
	},
	(table) => [
		index('rent_changes_account_id_idx').on(table.accountId),
		index('rent_changes_lease_id_valid_from_idx').on(table.leaseId, table.validFrom),
		// "The rent on a day" must be one row, so two approved changes never share a date.
		uniqueIndex('rent_changes_approved_unique')
			.on(table.leaseId, table.validFrom)
			.where(sql`${table.status} = 'approved'`),
		index('rent_changes_created_by_idx').on(table.createdBy)
	]
);

export const handoverKinds = ['move_in', 'move_out'] as const;
export type HandoverKind = (typeof handoverKinds)[number];
export const roomConditions = ['good', 'worn', 'damaged'] as const;
export type RoomCondition = (typeof roomConditions)[number];

export type HandoverRoom = { name: string; condition: RoomCondition; note: string | null };
export type HandoverKey = { label: string; count: number };
export type HandoverReading = { meterId: string; label: string; value: number; unit: string };

/**
 * Übergabeprotokoll: the state of the flat when the tenant moves in or out, one of each per
 * lease. The readings are also stored as Zählerstände on its date.
 */
export const handoverProtocols = sqliteTable(
	'handover_protocols',
	{
		id: id(),
		accountId: accountId(),
		leaseId: text('lease_id')
			.notNull()
			.references(() => leases.id, { onDelete: 'no action' }),
		kind: text('kind', { enum: handoverKinds }).notNull(),
		date: text('date').notNull(),
		/** Who was there, as typed. */
		attendees: text('attendees'),
		rooms: text('rooms', { mode: 'json' }).notNull().$type<HandoverRoom[]>(),
		keys: text('keys', { mode: 'json' }).notNull().$type<HandoverKey[]>(),
		readings: text('readings', { mode: 'json' }).notNull().$type<HandoverReading[]>(),
		notes: text('notes'),
		createdAt: createdAt()
	},
	(table) => [
		index('handover_protocols_account_id_idx').on(table.accountId),
		uniqueIndex('handover_protocols_lease_kind_unique').on(table.leaseId, table.kind)
	]
);

/**
 * Kautionsabrechnung: the settlement of the deposit after the lease ended, one per lease, with its
 * letter. Its bookings (interest, Einbehalte, the offset against arrears and the payout) are
 * deposit movements and a payment that point to it and go with it.
 */
export const depositSettlements = sqliteTable(
	'deposit_settlements',
	{
		id: id(),
		accountId: accountId(),
		leaseId: text('lease_id')
			.notNull()
			.references(() => leases.id, { onDelete: 'no action' }),
		/** The date of the letter and of its bookings. */
		date: text('date').notNull(),
		/** Paid back to the tenant; 0 when the deductions take the whole deposit. */
		payout: integer('payout').notNull(),
		/** Arrears left on the rent ledger after the offset. */
		remaining: integer('remaining').notNull(),
		/** Rows of the letter's table: item and amount. */
		items: text('items', { mode: 'json' }).notNull().$type<string[][]>(),
		paymentIban: text('payment_iban'),
		paymentHolder: text('payment_holder'),
		letterText: text('letter_text').notNull(),
		createdAt: createdAt()
	},
	(table) => [
		index('deposit_settlements_account_id_idx').on(table.accountId),
		uniqueIndex('deposit_settlements_lease_unique').on(table.leaseId)
	]
);

export const depositTransactionKinds = ['received', 'interest', 'returned', 'withheld'] as const;
export type DepositTransactionKind = (typeof depositTransactionKinds)[number];

/** Kaution: movements on the deposit, kept apart from the rent ledger. Positive = received. */
export const depositTransactions = sqliteTable(
	'deposit_transactions',
	{
		id: id(),
		accountId: accountId(),
		leaseId: text('lease_id')
			.notNull()
			.references(() => leases.id, { onDelete: 'no action' }),
		date: text('date').notNull(),
		amount: integer('amount').notNull(),
		kind: text('kind', { enum: depositTransactionKinds }).notNull(),
		note: text('note'),
		/**
		 * Set when the movement was assigned from a bank transaction, which is never deleted while
		 * referenced (undo deletes the movement first, a bank account with matched transactions is
		 * kept).
		 */
		bankTransactionId: text('bank_transaction_id').references(() => bankTransactions.id, {
			// Checked at the end of the batch, so deleting the whole account still works; a bank
			// account with assigned transactions is refused by the banking module before that.
			onDelete: 'no action'
		}),
		/**
		 * Set when the movement is a booking of the Kautionsabrechnung; deleting the settlement
		 * deletes its bookings first.
		 */
		settlementId: text('settlement_id').references(() => depositSettlements.id, {
			onDelete: 'no action'
		}),
		/** The Gegenkonto of kind deposit, optional. */
		contraAccountId: text('contra_account_id').references(
			(): AnySQLiteColumn => contraAccounts.id,
			{ onDelete: 'no action' }
		),
		createdAt: createdAt()
	},
	(table) => [
		index('deposit_transactions_account_id_idx').on(table.accountId),
		index('deposit_transactions_lease_id_idx').on(table.leaseId),
		uniqueIndex('deposit_transactions_bank_transaction_unique')
			.on(table.bankTransactionId)
			.where(sql`${table.bankTransactionId} is not null`),
		index('deposit_transactions_settlement_id_idx').on(table.settlementId),
		index('deposit_transactions_contra_account_id_idx').on(table.contraAccountId)
	]
);

/**
 * Verbraucherpreisindex values for Germany, shared by all accounts: fetched from Destatis (GENESIS
 * table 61111-0002), see consumer-price-index.ts.
 */
export const consumerPriceIndex = sqliteTable(
	'consumer_price_index',
	{
		baseYear: text('base_year').notNull(),
		/** YYYY-MM */
		month: text('month').notNull(),
		value: real('value').notNull()
	},
	(table) => [primaryKey({ columns: [table.baseYear, table.month] })]
);

/** The single row (id `destatis`) of the last fetch of the consumer price index. */
export const consumerPriceIndexFetches = sqliteTable('consumer_price_index_fetches', {
	id: text('id').primaryKey(),
	attemptedAt: integer('attempted_at', { mode: 'timestamp_ms' }).notNull(),
	succeededAt: integer('succeeded_at', { mode: 'timestamp_ms' }),
	/** Why the last attempt failed; null after a success. */
	error: text('error')
});

/**
 * Basiszinssatz (§ 247 BGB), one table for all accounts: one row per half-year from its first day
 * (1 January, 1 July), in basis points (152 = 1,52 %). Seeded with the values since 2015 and
 * fetched from the Deutsche Bundesbank when the current half-year is missing, see base-rate.ts.
 */
export const baseRates = sqliteTable('base_rates', {
	validFrom: text('valid_from').primaryKey(),
	rate: integer('rate').notNull()
});

/** The last fetch of a public data source, one row per source (id `bundesbank-base-rate`). */
export const publicDataFetches = sqliteTable('public_data_fetches', {
	id: text('id').primaryKey(),
	attemptedAt: integer('attempted_at', { mode: 'timestamp_ms' }).notNull(),
	succeededAt: integer('succeeded_at', { mode: 'timestamp_ms' }),
	/** Why the last attempt failed; null after a success. */
	error: text('error')
});

// Rent ledger (Mietkonto)

export const rentChargeKinds = [
	'rent',
	'statement_balance',
	'co2_reimbursement',
	'adjustment'
] as const;
export type RentChargeKind = (typeof rentChargeKinds)[number];

/**
 * Sollstellung: what the tenant owes for a month (kind `rent`, derived from the rent history and
 * kept in sync by the ledger module) or from a statement, a CO₂ split or a manual adjustment.
 * Positive = the tenant owes, negative = a credit to the tenant.
 */
export const rentCharges = sqliteTable(
	'rent_charges',
	{
		id: id(),
		accountId: accountId(),
		leaseId: text('lease_id')
			.notNull()
			.references(() => leases.id, { onDelete: 'no action' }),
		/** YYYY-MM */
		period: text('period').notNull(),
		/**
		 * Null while the charge is not due yet: a statement's Nachzahlung is due 30 days after the
		 * statement reached the tenant, which is not known before the delivery date is recorded.
		 */
		dueDate: text('due_date'),
		baseRent: integer('base_rent').notNull().default(0),
		/** The part of baseRent for a parking space or garage, see leases.parkingRent. */
		parkingRent: integer('parking_rent').notNull().default(0),
		operatingCostPrepayment: integer('operating_cost_prepayment').notNull().default(0),
		heatingCostPrepayment: integer('heating_cost_prepayment').notNull().default(0),
		/** The total of the charge. */
		amount: integer('amount').notNull(),
		kind: text('kind', { enum: rentChargeKinds }).notNull(),
		/** The statement or CO₂ split this charge comes from. */
		referenceId: text('reference_id'),
		/** A correction or a late delivery reverses a statement's charge: a row of its own. */
		reversesChargeId: text('reverses_charge_id').references((): AnySQLiteColumn => rentCharges.id, {
			onDelete: 'no action'
		}),
		note: text('note'),
		createdAt: createdAt()
	},
	(table) => [
		index('rent_charges_account_id_idx').on(table.accountId),
		index('rent_charges_lease_id_period_idx').on(table.leaseId, table.period),
		// One rent charge per month, so generating charges is idempotent.
		uniqueIndex('rent_charges_rent_unique')
			.on(table.leaseId, table.period)
			.where(sql`${table.kind} = 'rent'`),
		// A statement or CO₂ split is posted once per lease; a statement reverses a charge at most once.
		uniqueIndex('rent_charges_reference_unique')
			.on(table.leaseId, table.referenceId)
			.where(sql`${table.referenceId} is not null and ${table.reversesChargeId} is null`),
		uniqueIndex('rent_charges_reversal_unique')
			.on(table.reversesChargeId, table.referenceId)
			.where(sql`${table.reversesChargeId} is not null`),
		index('rent_charges_account_reference_idx')
			.on(table.accountId, table.referenceId)
			.where(sql`${table.referenceId} is not null`)
	]
);

/** deposit: the offset of arrears against the deposit in the Kautionsabrechnung. */
export const paymentSources = ['manual', 'bank', 'deposit'] as const;
export type PaymentSource = (typeof paymentSources)[number];

/**
 * Zahlung: money received for a lease. Positive = received, negative = refunded. One bank
 * transaction can be split over several leases (flat and separately leased garage).
 */
export const payments = sqliteTable(
	'payments',
	{
		id: id(),
		/** The month expressly designated for a rent payment. Null leaves it to FIFO. */
		rentPeriod: text('rent_period'),
		/** Optional confirmed tax year of an early recurring January rent (§ 11 EStG). */
		taxRentYear: integer('tax_rent_year'),
		accountId: accountId(),
		leaseId: text('lease_id')
			.notNull()
			.references(() => leases.id, { onDelete: 'no action' }),
		date: text('date').notNull(),
		amount: integer('amount').notNull(),
		note: text('note'),
		source: text('source', { enum: paymentSources }).notNull().default('manual'),
		/** The bank transaction the payment was assigned from. */
		bankTransactionId: text('bank_transaction_id').references(() => bankTransactions.id, {
			// Checked at the end of the batch, so deleting the whole account still works; a bank
			// account with assigned transactions is refused by the banking module before that.
			onDelete: 'no action'
		}),
		/** The Kautionsabrechnung of an offset (source deposit). */
		settlementId: text('settlement_id').references(() => depositSettlements.id, {
			onDelete: 'no action'
		}),
		/**
		 * The Gegenkonto (e.g. 8005 Mieten Rudolf) the payment was booked to, optional; deleting a
		 * Gegenkonto clears it first.
		 */
		contraAccountId: text('contra_account_id').references(
			(): AnySQLiteColumn => contraAccounts.id,
			{ onDelete: 'no action' }
		),
		createdAt: createdAt()
	},
	(table) => [
		index('payments_account_id_idx').on(table.accountId),
		index('payments_lease_id_date_idx').on(table.leaseId, table.date),
		index('payments_bank_transaction_id_idx').on(table.bankTransactionId),
		index('payments_settlement_id_idx').on(table.settlementId),
		index('payments_contra_account_id_idx').on(table.contraAccountId)
	]
);

/**
 * A change of due dates, never a posting. Rent is derived and can disappear on a lease edit.
 * Keep its identity and face value as signed, even after a correction or cancellation.
 */
export const instalmentAgreements = sqliteTable(
	'instalment_agreements',
	{
		id: id(),
		accountId: accountId(),
		leaseId: text('lease_id')
			.notNull()
			.references(() => leases.id, { onDelete: 'no action' }),
		/** Original rent charge id, preserved even if the charge is later removed. */
		chargeId: text('charge_id').notNull(),
		/** Month of the agreed rent. */
		rentMonth: text('rent_month').notNull(),
		/** Original due date of the rent. */
		chargeDueDate: text('charge_due_date').notNull(),
		/** Full rent before payments and credits. */
		chargeAmount: integer('charge_amount').notNull(),
		/** Payments already allocated explicitly to this rent month at the start. */
		designatedAtStart: integer('designated_at_start').notNull(),
		/** Unpaid part of the rent when the agreement took effect. */
		amount: integer('amount').notNull(),
		/** First day the agreed dates apply. */
		startDate: text('start_date').notNull(),
		/** Ordered array of two to six instalments, each with a `dueDate` and an `amount` in cents. */
		terms: text('terms', { mode: 'json' }).notNull().$type<Instalment[]>(),
		/** Explicit closure date. Any later instalments become due on this day. */
		endDate: text('end_date'),
		createdAt: createdAt()
	},
	(table) => [
		index('instalment_agreements_account_idx').on(table.accountId),
		uniqueIndex('instalment_agreements_rent_unique').on(table.leaseId, table.rentMonth),
		uniqueIndex('instalment_agreements_active_unique')
			.on(table.leaseId)
			.where(sql`${table.endDate} is null`)
	]
);

/** 1 = Zahlungserinnerung, 2 = Mahnung, 3 = letzte Mahnung. */
export const reminderLevels = [1, 2, 3] as const;
export type ReminderLevel = (typeof reminderLevels)[number];

/**
 * Zahlungserinnerung or Mahnung: a letter about the overdue amounts of a lease. The open items
 * and the paragraphs are stored as written, so a later payment or correction cannot change a
 * letter that was already sent.
 */
export const paymentReminders = sqliteTable(
	'payment_reminders',
	{
		id: id(),
		accountId: accountId(),
		leaseId: text('lease_id')
			.notNull()
			.references(() => leases.id, { onDelete: 'no action' }),
		level: integer('level').$type<ReminderLevel>().notNull(),
		/** The date of the letter; the open items are those on this day. */
		date: text('date').notNull(),
		/** The day the tenant is asked to pay by. */
		paymentDeadline: text('payment_deadline').notNull(),
		/** The overdue total on `date`. */
		amount: integer('amount').notNull(),
		/** Rows of the open items table: due date, posting, open amount. */
		items: text('items', { mode: 'json' }).notNull().$type<string[][]>(),
		paymentIban: text('payment_iban'),
		paymentHolder: text('payment_holder'),
		letterText: text('letter_text').notNull(),
		createdAt: createdAt()
	},
	(table) => [
		index('payment_reminders_account_id_idx').on(table.accountId),
		index('payment_reminders_lease_id_date_idx').on(table.leaseId, table.date)
	]
);

// Banking

export const bankAccounts = sqliteTable(
	'bank_accounts',
	{
		id: id(),
		accountId: accountId(),
		name: text('name').notNull(),
		iban: text('iban').notNull(),
		bic: text('bic'),
		holder: text('holder').notNull(),
		/** Recipients from the sender, property or lease profile need no bank imports until first used. */
		fromProfile: bool('from_profile', false),
		/** The account number of the bank account in the landlord's bookkeeping, e.g. „1200“. */
		ledgerNumber: text('ledger_number'),
		createdAt: createdAt()
	},
	(table) => [uniqueIndex('bank_accounts_iban_unique').on(table.accountId, table.iban)]
);

/**
 * Bankabruf: the access to a bank account through Enable Banking. Pending while the landlord
 * authorizes it at the bank (only `state` is set), then with the session and the account at the
 * bank until `validUntil`, when the bank wants a new authorization.
 */
export const bankConnections = sqliteTable(
	'bank_connections',
	{
		id: id(),
		accountId: accountId(),
		bankAccountId: text('bank_account_id')
			.notNull()
			.references(() => bankAccounts.id, { onDelete: 'no action' }),
		/** The bank as Enable Banking names it. */
		aspspName: text('aspsp_name').notNull(),
		aspspCountry: text('aspsp_country').notNull(),
		/** The random value the bank's redirect brings back; null once authorized. */
		state: text('state'),
		sessionId: text('session_id'),
		/** The account's id within the session. */
		accountUid: text('account_uid'),
		validUntil: integer('valid_until', { mode: 'timestamp_ms' }),
		/** When a fetch last started; claims the fetch so two page loads do not both fetch. */
		lastAttemptAt: integer('last_attempt_at', { mode: 'timestamp_ms' }),
		/** When a fetch last worked; the next one starts from here. */
		lastSyncedAt: integer('last_synced_at', { mode: 'timestamp_ms' }),
		/** Why the last fetch failed; null after one that worked. */
		lastError: text('last_error'),
		createdAt: createdAt()
	},
	(table) => [
		uniqueIndex('bank_connections_bank_account_unique').on(table.bankAccountId),
		uniqueIndex('bank_connections_state_unique')
			.on(table.state)
			.where(sql`${table.state} is not null`),
		index('bank_connections_account_id_idx').on(table.accountId)
	]
);

export const bankImports = sqliteTable(
	'bank_imports',
	{
		id: id(),
		accountId: accountId(),
		bankAccountId: text('bank_account_id')
			.notNull()
			.references(() => bankAccounts.id, { onDelete: 'no action' }),
		fileName: text('file_name').notNull(),
		rowCount: integer('row_count').notNull(),
		importedCount: integer('imported_count').notNull(),
		duplicateCount: integer('duplicate_count').notNull(),
		importedBy: text('imported_by').references(() => users.id, { onDelete: 'no action' }),
		createdAt: createdAt()
	},
	(table) => [
		index('bank_imports_account_id_idx').on(table.accountId),
		index('bank_imports_bank_account_id_idx').on(table.bankAccountId),
		index('bank_imports_imported_by_idx').on(table.importedBy)
	]
);

export const bankTransactionStatuses = ['unmatched', 'matched', 'ignored'] as const;
export type BankTransactionStatus = (typeof bankTransactionStatuses)[number];

/** Umsatz: one line of a bank statement. Amount is signed cents; incoming rent is positive. */
export const bankTransactions = sqliteTable(
	'bank_transactions',
	{
		id: id(),
		accountId: accountId(),
		bankAccountId: text('bank_account_id')
			.notNull()
			.references(() => bankAccounts.id, { onDelete: 'no action' }),
		importId: text('import_id').references(() => bankImports.id, { onDelete: 'no action' }),
		bookingDate: text('booking_date').notNull(),
		valueDate: text('value_date'),
		amount: integer('amount').notNull(),
		counterpartName: text('counterpart_name').notNull().default(''),
		counterpartIban: text('counterpart_iban'),
		purpose: text('purpose').notNull().default(''),
		/**
		 * SHA-256 of bookingDate|amount|counterpartName|counterpartIban|purpose|occurrence, over
		 * the normalized fields. Two identical lines in one file get occurrence 0 and 1, so a
		 * tenant paying twice on one day is kept while a re-import of the file adds nothing.
		 */
		fingerprint: text('fingerprint').notNull(),
		occurrence: integer('occurrence').notNull().default(0),
		/** The bank's own transaction id, when the export has one. */
		externalId: text('external_id'),
		/** matched = assigned to payments or a deposit movement; set by the banking module. */
		status: text('status', { enum: bankTransactionStatuses }).notNull().default('unmatched'),
		createdAt: createdAt()
	},
	(table) => [
		index('bank_transactions_account_id_idx').on(table.accountId),
		index('bank_transactions_status_idx').on(table.accountId, table.status),
		// The same statement line is never imported twice.
		uniqueIndex('bank_transactions_fingerprint_unique').on(table.bankAccountId, table.fingerprint),
		index('bank_transactions_import_id_idx').on(table.importId),
		index('bank_transactions_bank_account_status_idx').on(table.bankAccountId, table.status)
	]
);

export const matchingFields = ['counterpartIban', 'counterpartName', 'purpose'] as const;
export type MatchingField = (typeof matchingFields)[number];

/** Which transactions a rule takes: money coming in, going out, or both. Lease rules: incoming. */
export const ruleDirections = ['both', 'incoming', 'outgoing'] as const;
export type RuleDirection = (typeof ruleDirections)[number];

/**
 * A rule "transactions whose <field> contains <pattern> belong to this lease" or "… are booked to
 * this Gegenkonto". Exactly one of leaseId and contraAccountId is set.
 */
export const matchingRules = sqliteTable(
	'matching_rules',
	{
		id: id(),
		accountId: accountId(),
		leaseId: text('lease_id').references(() => leases.id, { onDelete: 'no action' }),
		contraAccountId: text('contra_account_id').references(
			(): AnySQLiteColumn => contraAccounts.id,
			{ onDelete: 'no action' }
		),
		/** What the rule is for, e.g. „Miete Müller“; null for rules from before names. */
		name: text('name'),
		field: text('field', { enum: matchingFields }).notNull(),
		pattern: text('pattern').notNull(),
		/**
		 * Which transactions the rule takes, so a tenant who also gets money (e.g. for the
		 * Hausordnung) has a rule for each direction. Always incoming for a lease rule.
		 */
		direction: text('direction', { enum: ruleDirections }).notNull().default('both'),
		/** Confirmed rules assign automatically on import; others only suggest. */
		confirmed: bool('confirmed', false),
		createdAt: createdAt()
	},
	(table) => [
		index('matching_rules_account_id_idx').on(table.accountId),
		index('matching_rules_lease_id_idx').on(table.leaseId),
		index('matching_rules_contra_account_id_idx').on(table.contraAccountId)
	]
);

// Expenses (Ausgaben)

/**
 * loan_payment = a Darlehensrate with interest and repayment in one (the interest per year comes
 * from the bank's Zinsbescheinigung, see taxYears); loan_interest and loan_repayment = either part
 * booked on its own. special_levy = a Sonderumlage of the WEG spent on Erhaltung right away,
 * special_levy_reserve = one paid into the Erhaltungsrücklage.
 */
export const expenseCategories = [
	'operating_costs',
	'association_fee',
	'special_levy',
	'special_levy_reserve',
	'maintenance',
	'loan_payment',
	'loan_interest',
	'loan_repayment',
	'management',
	'modernization',
	'other'
] as const;
export type ExpenseCategory = (typeof expenseCategories)[number];

/**
 * Ausgabe: money the landlord paid out, entered by hand or assigned from an outgoing bank
 * transaction. Positive = paid out, negative = a refund. Belongs to a unit, to a whole property
 * or (both null) to the portfolio as a whole; propertyId is set whenever unitId is.
 */
export const expenses = sqliteTable(
	'expenses',
	{
		id: id(),
		accountId: accountId(),
		propertyId: text('property_id').references(() => properties.id, { onDelete: 'no action' }),
		unitId: text('unit_id').references(() => units.id, { onDelete: 'no action' }),
		date: text('date').notNull(),
		amount: integer('amount').notNull(),
		category: text('category', { enum: expenseCategories }).notNull(),
		description: text('description').notNull(),
		/** Explicit rental percentage, otherwise use the unit or property in the year paid. */
		taxRentalShare: real('tax_rental_share'),
		/** § 82b EStDV. Null for immediate deduction, otherwise 2–5 years. */
		maintenanceYears: integer('maintenance_years'),
		/** Year in which the outstanding balance is deducted under § 82b (2). */
		maintenanceEndYear: integer('maintenance_end_year'),
		/** The bank transaction the expense was assigned from. */
		bankTransactionId: text('bank_transaction_id').references(() => bankTransactions.id, {
			// Checked at the end of the batch, so deleting the whole account still works; a bank
			// account with assigned transactions is refused by the banking module before that.
			onDelete: 'no action'
		}),
		/**
		 * The task (usually a Reparatur) the expense paid for; deleting a task clears it first.
		 */
		taskId: text('task_id').references((): AnySQLiteColumn => tasks.id, { onDelete: 'no action' }),
		/**
		 * The Dienstleister who was paid, optional ("unbekannt" without); deleting a Dienstleister
		 * clears it first.
		 */
		serviceProviderId: text('service_provider_id').references(
			(): AnySQLiteColumn => serviceProviders.id,
			{ onDelete: 'no action' }
		),
		/** The Gegenkonto (e.g. 4401 Grundsteuer), optional. */
		contraAccountId: text('contra_account_id').references(
			(): AnySQLiteColumn => contraAccounts.id,
			{ onDelete: 'no action' }
		),
		/**
		 * The Beleg the money paid, optional: the twelve Abschläge and the Nachzahlung of a
		 * Jahresrechnung each name it. Of the same property; deleting the Beleg clears it first.
		 */
		costItemId: text('cost_item_id').references((): AnySQLiteColumn => costItems.id, {
			onDelete: 'no action'
		}),
		/**
		 * Entered by hand and matched to its bank transaction later: undoing the assignment keeps
		 * the expense and only drops the link, where an expense booked from the bank goes with it.
		 */
		enteredByHand: bool('entered_by_hand', false),
		createdAt: createdAt()
	},
	(table) => [
		index('expenses_account_id_date_idx').on(table.accountId, table.date),
		index('expenses_cost_item_id_idx').on(table.costItemId),
		index('expenses_task_id_idx').on(table.taskId),
		index('expenses_service_provider_id_idx').on(table.serviceProviderId),
		// Several expenses per bank transaction when it is split (Hausgeld, Darlehensrate).
		index('expenses_bank_transaction_id_idx').on(table.bankTransactionId),
		index('expenses_property_id_idx').on(table.propertyId),
		index('expenses_unit_id_idx').on(table.unitId),
		index('expenses_contra_account_id_idx').on(table.contraAccountId)
	]
);

/**
 * What a Gegenkonto books to. The lease kinds take payments of a tenant: rent = the Kaltmiete
 * (Mieteinnahmen), operating_costs = the Betriebskostenvorauszahlungen (Nebenkosten),
 * statement_balance = a Nachzahlung or Guthaben of a Betriebskostenabrechnung (Nebenkosten
 * Vorjahr); deposit = Kautionen. expense = an Ausgabe of its category. The rest are other
 * bookings, which stay out of the Auswertung and the Anlage V: capital_income = Kapitalerträge
 * such as interest on the Rücklage, private = Privatentnahme or Privateinlage, other_income = any
 * other money received.
 */
export const contraAccountKinds = [
	'rent',
	'operating_costs',
	'statement_balance',
	'deposit',
	'expense',
	'capital_income',
	'private',
	'other_income'
] as const;
export type ContraAccountKind = (typeof contraAccountKinds)[number];

/** The kinds a payment of a tenant is booked to, picked by the lease's property. */
export const paymentContraAccountKinds = ['rent', 'operating_costs', 'statement_balance'] as const;
export type PaymentContraAccountKind = (typeof paymentContraAccountKinds)[number];

/** The kinds booked as an other booking rather than a payment or an expense. */
export const otherBookingKinds = ['capital_income', 'private', 'other_income'] as const;
export type OtherBookingKind = (typeof otherBookingKinds)[number];

/**
 * Gegenkonto: the landlord's own account of their bookkeeping, e.g. „4401 Grundsteuer“ or
 * „8005 Mieten Rudolf“, that a bank transaction is booked to. The number is the landlord's own
 * and optional. An expense account carries the expense category; any account may name the
 * property it belongs to, which a booking then defaults to.
 */
export const contraAccounts = sqliteTable(
	'contra_accounts',
	{
		id: id(),
		accountId: accountId(),
		number: text('number'),
		name: text('name').notNull(),
		kind: text('kind', { enum: contraAccountKinds }).notNull(),
		/** Set for kind expense only. */
		expenseCategory: text('expense_category', { enum: expenseCategories }),
		propertyId: text('property_id').references(() => properties.id, { onDelete: 'no action' }),
		createdAt: createdAt()
	},
	(table) => [
		index('contra_accounts_account_id_idx').on(table.accountId),
		uniqueIndex('contra_accounts_number_unique')
			.on(table.accountId, table.number)
			.where(sql`${table.number} is not null`),
		index('contra_accounts_property_id_idx').on(table.propertyId)
	]
);

/**
 * Sonstige Buchung: a bank transaction booked neither to a lease nor as an expense, e.g. interest
 * received (capital_income) or money the landlord took out for themselves (private). Amount is
 * signed as on the bank statement: positive = received.
 */
export const otherBookings = sqliteTable(
	'other_bookings',
	{
		id: id(),
		accountId: accountId(),
		kind: text('kind', { enum: otherBookingKinds }).notNull(),
		contraAccountId: text('contra_account_id').references(() => contraAccounts.id, {
			// Deleting a Gegenkonto clears it first, in the same batch.
			onDelete: 'no action'
		}),
		propertyId: text('property_id').references(() => properties.id, { onDelete: 'no action' }),
		date: text('date').notNull(),
		amount: integer('amount').notNull(),
		description: text('description').notNull().default(''),
		bankTransactionId: text('bank_transaction_id')
			.notNull()
			.references(() => bankTransactions.id, { onDelete: 'no action' }),
		createdAt: createdAt()
	},
	(table) => [
		index('other_bookings_account_id_date_idx').on(table.accountId, table.date),
		uniqueIndex('other_bookings_bank_transaction_unique').on(table.bankTransactionId),
		index('other_bookings_contra_account_id_idx').on(table.contraAccountId),
		index('other_bookings_property_id_idx').on(table.propertyId)
	]
);

// Operating costs (Betriebskosten)

/** Kostenart, usually one of the 17 items of § 2 BetrKV. */
export const costCategories = sqliteTable(
	'cost_categories',
	{
		id: id(),
		accountId: accountId(),
		name: text('name').notNull(),
		/** Number in § 2 BetrKV, null for costs outside the list. */
		betrkvItem: integer('betrkv_item'),
		/** Whether the cost may be passed on to tenants at all. */
		allocable: bool('allocable', true),
		/** Heating, hot water and water are split by consumption. */
		consumptionBased: bool('consumption_based', false),
		/** Defaults copied into a new cost item of this category (the agreed key). */
		allocationKeyId: text('allocation_key_id').references(() => allocationKeys.id, {
			onDelete: 'no action'
		}),
		billingCircleId: text('billing_circle_id').references(() => billingCircles.id, {
			onDelete: 'no action'
		}),
		sortOrder: integer('sort_order').notNull().default(0),
		createdAt: createdAt()
	},
	(table) => [
		index('cost_categories_account_id_idx').on(table.accountId),
		// Seeding the standard categories is idempotent.
		uniqueIndex('cost_categories_name_unique').on(table.accountId, table.name),
		index('cost_categories_allocation_key_id_idx').on(table.allocationKeyId),
		index('cost_categories_billing_circle_id_idx').on(table.billingCircleId)
	]
);

/**
 * area = by floor area, persons = by person-days, units = equal per unit, consumption = by meter,
 * mixed = consumption percent by meter and the rest by area (HeizKV), custom = fixed shares,
 * direct = amounts per unit entered on the cost item (e.g. the result of a Messdienstleister).
 */
export const allocationKeyKinds = [
	'area',
	'persons',
	'units',
	'consumption',
	'mixed',
	'custom',
	'direct'
] as const;
export type AllocationKeyKind = (typeof allocationKeyKinds)[number];

export const meterKinds = ['cold_water', 'hot_water', 'heat', 'gas', 'electricity'] as const;
export type MeterKind = (typeof meterKinds)[number];

/** Meter selections for consumption and mixed allocation keys: one physical kind, or total water. */
export const allocationKeyMeterKinds = ['water', ...meterKinds] as const;
export type AllocationKeyMeterKind = (typeof allocationKeyMeterKinds)[number];

/** Umlageschlüssel: how a cost is split over the units. */
export const allocationKeys = sqliteTable(
	'allocation_keys',
	{
		id: id(),
		accountId: accountId(),
		/** Null: usable for every property of the account. */
		propertyId: text('property_id').references(() => properties.id, { onDelete: 'no action' }),
		name: text('name').notNull(),
		kind: text('kind', { enum: allocationKeyKinds }).notNull(),
		/** For consumption and mixed keys: which meters count; "water" sums cold and hot water. */
		meterKind: text('meter_kind', { enum: allocationKeyMeterKinds }),
		/** For mixed keys: percent by consumption, the rest by area (§§ 7, 8 HeizKV: 50–70). */
		consumptionPercent: integer('consumption_percent'),
		/**
		 * For area and mixed keys of heating: weigh the units by the floor area of their heated rooms
		 * (§ 7 Abs. 1 Satz 5 HeizKV) instead of their whole floor area.
		 */
		heatedArea: bool('heated_area', false),
		createdAt: createdAt()
	},
	(table) => [
		index('allocation_keys_account_id_idx').on(table.accountId),
		uniqueIndex('allocation_keys_name_unique').on(table.accountId, table.name),
		index('allocation_keys_property_id_idx').on(table.propertyId)
	]
);

/** Shares of a custom key, e.g. Miteigentumsanteile. */
export const allocationKeyShares = sqliteTable(
	'allocation_key_shares',
	{
		accountId: accountId(),
		keyId: text('key_id')
			.notNull()
			.references(() => allocationKeys.id, { onDelete: 'no action' }),
		unitId: text('unit_id')
			.notNull()
			.references(() => units.id, { onDelete: 'no action' }),
		share: real('share').notNull()
	},
	(table) => [
		primaryKey({ columns: [table.keyId, table.unitId] }),
		index('allocation_key_shares_account_id_idx').on(table.accountId),
		index('allocation_key_shares_unit_id_idx').on(table.unitId)
	]
);

/** Abrechnungskreis: the subset of a property's units that shares a cost. */
export const billingCircles = sqliteTable(
	'billing_circles',
	{
		id: id(),
		accountId: accountId(),
		propertyId: text('property_id')
			.notNull()
			.references(() => properties.id, { onDelete: 'no action' }),
		name: text('name').notNull(),
		createdAt: createdAt()
	},
	(table) => [
		index('billing_circles_property_id_idx').on(table.propertyId),
		index('billing_circles_account_id_idx').on(table.accountId)
	]
);

export const billingCircleUnits = sqliteTable(
	'billing_circle_units',
	{
		accountId: accountId(),
		circleId: text('circle_id')
			.notNull()
			.references(() => billingCircles.id, { onDelete: 'no action' }),
		unitId: text('unit_id')
			.notNull()
			.references(() => units.id, { onDelete: 'no action' })
	},
	(table) => [
		primaryKey({ columns: [table.circleId, table.unitId] }),
		index('billing_circle_units_account_id_idx').on(table.accountId),
		index('billing_circle_units_unit_id_idx').on(table.unitId)
	]
);

export const fuels = ['gas', 'oil', 'lpg', 'district_heating', 'other'] as const;

/**
 * § 35a EStG: a haushaltsnahe Dienstleistung (Abs. 2, e.g. Gartenpflege, Treppenhausreinigung,
 * Hauswart) or a Handwerkerleistung (Abs. 3, e.g. Wartung des Aufzugs, Schornsteinfeger).
 */
export const taxReliefKinds = ['household_service', 'craftsman'] as const;
export type TaxReliefKind = (typeof taxReliefKinds)[number];
export type Fuel = (typeof fuels)[number];

/** Beleg: an invoice or cost of a property for a period. Originals are linked via documents.costItemId and document_cost_items. */
export const costItems = sqliteTable(
	'cost_items',
	{
		id: id(),
		accountId: accountId(),
		propertyId: text('property_id')
			.notNull()
			.references(() => properties.id, { onDelete: 'no action' }),
		categoryId: text('category_id')
			.notNull()
			.references(() => costCategories.id, { onDelete: 'no action' }),
		allocationKeyId: text('allocation_key_id')
			.notNull()
			.references(() => allocationKeys.id, { onDelete: 'no action' }),
		billingCircleId: text('billing_circle_id').references(() => billingCircles.id, {
			onDelete: 'no action'
		}),
		description: text('description').notNull(),
		supplier: text('supplier'),
		invoiceDate: text('invoice_date'),
		/** The period the cost covers; prorated by days into a statement period. */
		periodStart: text('period_start').notNull(),
		periodEnd: text('period_end').notNull(),
		amount: integer('amount').notNull(),
		allocable: bool('allocable', true),
		/**
		 * For a fuel bill of a central heating: what the supplier printed, so the statement can
		 * deduct the landlord's CO₂ share (CO2KostAufG) before allocating. All optional.
		 */
		fuel: text('fuel', { enum: fuels }),
		fuelKwh: real('fuel_kwh'),
		co2Kg: real('co2_kg'),
		co2Cost: integer('co2_cost'),
		/** Direct bills only: the provider already deducted the landlord CO₂ share from amount and unit shares. */
		co2AlreadyDeducted: bool('co2_already_deducted', false),
		/**
		 * For a cost of a WEG, from the Hausgeldabrechnung: the cost of the whole WEG, the key the
		 * Verwalter split it by and the property's share of that key (e.g. 4200 € by MEA, 85 of
		 * 1000), so the tenant can follow how `amount` came about (§ 556a Abs. 3 BGB). All or none.
		 */
		associationTotal: integer('association_total'),
		associationKey: text('association_key'),
		associationKeyTotal: real('association_key_total'),
		associationKeyShare: real('association_key_share'),
		/**
		 * Optional key agreed with the tenant (§ 556a Abs. 3 BGB) when it differs from the WEG's
		 * key (e.g. Wohnfläche 72.3 of 900 instead of MEA 85 of 1000). The statement computes the
		 * tenant's share from `associationTotal` using this key; Hausgeld reconciliation keeps
		 * using `amount`. All or none, only with `associationTotal`.
		 */
		agreedKey: text('agreed_key'),
		agreedKeyTotal: real('agreed_key_total'),
		agreedKeyShare: real('agreed_key_share'),
		/**
		 * § 35a EStG: the kind of the service and the labor cost of the invoice (Arbeits-, Fahrt- und
		 * Maschinenkosten with VAT, without material), so the statement can tell each tenant their
		 * share for the income tax return. Both or none.
		 */
		taxRelief: text('tax_relief', { enum: taxReliefKinds }),
		laborCost: integer('labor_cost'),
		/** The Versicherung whose premium this Beleg holds, when it was entered from the policy. */
		insurancePolicyId: text('insurance_policy_id').references(() => insurancePolicies.id, {
			onDelete: 'no action'
		}),
		createdAt: createdAt()
	},
	(table) => [
		index('cost_items_account_id_idx').on(table.accountId),
		index('cost_items_property_id_period_idx').on(table.propertyId, table.periodStart),
		index('cost_items_category_id_idx').on(table.categoryId),
		index('cost_items_allocation_key_id_idx').on(table.allocationKeyId),
		index('cost_items_billing_circle_id_idx').on(table.billingCircleId),
		index('cost_items_insurance_policy_id_idx').on(table.insurancePolicyId)
	]
);

/**
 * Amounts per unit for a cost item with a `direct` key, e.g. from a Messdienstleister. A unit that
 * changed tenants in the item's period has either one row for the unit (split by days between
 * its leases) or one row per lease (the Messdienst's amount per Nutzer after a Zwischenablesung,
 * § 9b HeizKV); the vacancy has no row and stays with the landlord.
 */
export const costItemUnitAmounts = sqliteTable(
	'cost_item_unit_amounts',
	{
		accountId: accountId(),
		costItemId: text('cost_item_id')
			.notNull()
			.references(() => costItems.id, { onDelete: 'no action' }),
		unitId: text('unit_id')
			.notNull()
			.references(() => units.id, { onDelete: 'no action' }),
		/** Null: the amount of the whole unit. */
		leaseId: text('lease_id').references(() => leases.id, { onDelete: 'no action' }),
		amount: integer('amount').notNull()
	},
	(table) => [
		index('cost_item_unit_amounts_cost_item_id_idx').on(table.costItemId),
		index('cost_item_unit_amounts_account_id_idx').on(table.accountId),
		index('cost_item_unit_amounts_unit_id_idx').on(table.unitId),
		index('cost_item_unit_amounts_lease_id_idx').on(table.leaseId)
	]
);

/**
 * Zähler: a meter of the building (unitId null) or of one unit. A replaced meter is closed with
 * removedAt and the new one opened with installedAt; consumption is clipped to that lifetime.
 */
export const meters = sqliteTable(
	'meters',
	{
		id: id(),
		accountId: accountId(),
		propertyId: text('property_id')
			.notNull()
			.references(() => properties.id, { onDelete: 'no action' }),
		unitId: text('unit_id').references(() => units.id, { onDelete: 'no action' }),
		kind: text('kind', { enum: meterKinds }).notNull(),
		serialNumber: text('serial_number'),
		/** m³, kWh or Einheiten (heat cost allocators). */
		unit: text('unit').notNull(),
		location: text('location'),
		installedAt: text('installed_at'),
		removedAt: text('removed_at'),
		/** Confirmed starting year for the regular Eichfrist, independent of installation. */
		calibrationYear: integer('calibration_year'),
		/** The individual end of the Eichfrist takes precedence over a regular term. */
		calibrationDueDate: text('calibration_due_date'),
		createdAt: createdAt()
	},
	(table) => [
		index('meters_account_id_idx').on(table.accountId),
		index('meters_property_id_idx').on(table.propertyId),
		index('meters_unit_id_idx').on(table.unitId)
	]
);

/** Zählerstand on a date. An estimated reading stands in for a missing one (§ 9a HeizKV). */
export const meterReadings = sqliteTable(
	'meter_readings',
	{
		id: id(),
		accountId: accountId(),
		meterId: text('meter_id')
			.notNull()
			.references(() => meters.id, { onDelete: 'no action' }),
		readAt: text('read_at').notNull(),
		value: real('value').notNull(),
		estimated: bool('estimated', false),
		note: text('note'),
		createdAt: createdAt()
	},
	(table) => [
		index('meter_readings_account_id_idx').on(table.accountId),
		uniqueIndex('meter_readings_unique').on(table.meterId, table.readAt)
	]
);

export const statementStatuses = ['draft', 'approved'] as const;
export type StatementStatus = (typeof statementStatuses)[number];

/**
 * Betriebskostenabrechnung for a property and period. Drafts are recomputed on every view; an
 * approved statement keeps its computed result frozen in `result` and is never changed again.
 * A correction is a new version with `correctsId` pointing at the version it replaces; "superseded"
 * is derived from the existence of an approved correction.
 */
export const operatingCostStatements = sqliteTable(
	'operating_cost_statements',
	{
		id: id(),
		accountId: accountId(),
		propertyId: text('property_id')
			.notNull()
			.references(() => properties.id, { onDelete: 'no action' }),
		periodStart: text('period_start').notNull(),
		periodEnd: text('period_end').notNull(),
		version: integer('version').notNull().default(1),
		status: text('status', { enum: statementStatuses }).notNull().default('draft'),
		/** The approved version this one corrects; approved versions are never deleted. */
		correctsId: text('corrects_id').references((): AnySQLiteColumn => operatingCostStatements.id, {
			onDelete: 'no action'
		}),
		/** JSON of heating systems, cost item references and meter or stock inputs. */
		heating: text('heating'),
		/** Owner-side evidence for room-level apportionments of this draft. */
		roomEvidence: text('room_evidence'),
		/** JSON of the computed StatementResult (property level), frozen on approval; null for a draft. */
		result: text('result'),
		/** Approval after the 12-month deadline with "Verspätung nicht zu vertreten" (§ 556 Abs. 3). */
		lateApprovalJustified: bool('late_approval_justified', false),
		approvedAt: integer('approved_at', { mode: 'timestamp_ms' }),
		approvedBy: text('approved_by').references(() => users.id, { onDelete: 'no action' }),
		note: text('note'),
		createdAt: createdAt()
	},
	(table) => [
		index('operating_cost_statements_account_id_idx').on(table.accountId),
		uniqueIndex('operating_cost_statements_version_unique').on(
			table.propertyId,
			table.periodStart,
			table.periodEnd,
			table.version
		),
		index('operating_cost_statements_approved_by_idx').on(table.approvedBy),
		index('operating_cost_statements_corrects_id_idx').on(table.correctsId)
	]
);

/**
 * One lease's part of an approved statement: the frozen per-lease result the PDF is printed
 * from, its balance, and when the statement reached the tenant (starts the Einwendungsfrist and
 * makes a Nachzahlung due).
 */
export const statementResults = sqliteTable(
	'statement_results',
	{
		id: id(),
		accountId: accountId(),
		statementId: text('statement_id')
			.notNull()
			.references(() => operatingCostStatements.id, { onDelete: 'no action' }),
		leaseId: text('lease_id')
			.notNull()
			.references(() => leases.id, { onDelete: 'no action' }),
		/** Positive = Nachzahlung, negative = Guthaben. */
		balance: integer('balance').notNull(),
		/** JSON of the frozen per-lease result (LeaseStatement). */
		result: text('result').notNull(),
		deliveredOn: text('delivered_on'),
		createdAt: createdAt()
	},
	(table) => [
		index('statement_results_account_id_idx').on(table.accountId),
		uniqueIndex('statement_results_unique').on(table.statementId, table.leaseId),
		index('statement_results_lease_id_idx').on(table.leaseId)
	]
);

/**
 * CO₂-Kostenaufteilung for a tenant with their own fuel contract (§ 6 CO2KostAufG): the inputs
 * and the result, so the amount can be re-derived and a year is settled once.
 */
export const co2CostSplits = sqliteTable(
	'co2_cost_splits',
	{
		id: id(),
		accountId: accountId(),
		leaseId: text('lease_id')
			.notNull()
			.references(() => leases.id, { onDelete: 'no action' }),
		year: integer('year').notNull(),
		fuel: text('fuel', { enum: fuels }).notNull(),
		fuelKwh: real('fuel_kwh'),
		co2Kg: real('co2_kg').notNull(),
		co2Cost: integer('co2_cost').notNull(),
		/** The dwelling's floor area the emissions are measured against. */
		area: real('area').notNull(),
		landlordPercent: integer('landlord_percent').notNull(),
		/** The landlord's share in cents; posted as a `co2_reimbursement` credit. */
		amount: integer('amount').notNull(),
		invoiceDate: text('invoice_date'),
		/** When the tenant presented the claim; the landlord settles within 12 months. */
		claimedOn: text('claimed_on').notNull(),
		createdBy: text('created_by').references(() => users.id, { onDelete: 'no action' }),
		createdAt: createdAt()
	},
	(table) => [
		index('co2_cost_splits_account_id_idx').on(table.accountId),
		uniqueIndex('co2_cost_splits_unique').on(table.leaseId, table.year),
		index('co2_cost_splits_created_by_idx').on(table.createdBy)
	]
);

// Documents

/** Reusable correspondence for all properties of an account. Filed PDFs keep their own text. */
export const letterTemplates = sqliteTable(
	'letter_templates',
	{
		id: id(),
		accountId: accountId(),
		name: text('name').notNull(),
		subject: text('subject').notNull(),
		body: text('body').notNull()
	},
	(table) => [uniqueIndex('letter_templates_account_name_unique').on(table.accountId, table.name)]
);

/** An uploaded file, stored via the storage adapter under `<accountId>/<id>`. */
export const documents = sqliteTable(
	'documents',
	{
		id: id(),
		accountId: accountId(),
		name: text('name').notNull(),
		/** A local label for the kind of document, independent of the file name and its links. */
		category: text('category'),
		mimeType: text('mime_type').notNull(),
		size: integer('size').notNull(),
		storageKey: text('storage_key').notNull(),
		/** PDFs filed together from the property's Briefe tab. */
		letterBatchId: text('letter_batch_id'),
		propertyId: text('property_id').references(() => properties.id, { onDelete: 'no action' }),
		unitId: text('unit_id').references(() => units.id, { onDelete: 'no action' }),
		leaseId: text('lease_id').references(() => leases.id, { onDelete: 'no action' }),
		tenantId: text('tenant_id').references(() => tenants.id, { onDelete: 'no action' }),
		/** First cost item. See document_cost_items for additional links to the same file. */
		costItemId: text('cost_item_id').references(() => costItems.id, { onDelete: 'no action' }),
		/** The Ausgabe the document is the receipt of. */
		expenseId: text('expense_id').references(() => expenses.id, { onDelete: 'no action' }),
		/** A tenant's damage photo or the proof of one maintenance visit. */
		taskId: text('task_id').references((): AnySQLiteColumn => tasks.id, {
			onDelete: 'no action'
		}),
		/** A photo of the move-in or move-out protocol of this lease. */
		handoverId: text('handover_id').references(() => handoverProtocols.id, {
			onDelete: 'no action'
		}),
		/** The equipment a maintenance contract belongs to. */
		equipmentId: text('equipment_id').references((): AnySQLiteColumn => equipment.id, {
			onDelete: 'no action'
		}),
		uploadedBy: text('uploaded_by').references(() => users.id, { onDelete: 'no action' }),
		/** Shown to the tenants of its lease in the Mieterportal. */
		sharedWithTenant: bool('shared_with_tenant', false),
		/** SHA-256 of an invoice uploaded via the receipt inbox, for duplicate detection. */
		contentHash: text('content_hash'),
		/** JSON draft while an invoice waits in the receipt inbox for review. */
		receiptDraft: text('receipt_draft'),
		/** Supplier invoice number recorded when accepting a receipt draft. */
		invoiceNumber: text('invoice_number'),
		/** Normalized [supplier, invoiceNumber] key while linked to a cost item. */
		invoiceKey: text('invoice_key'),
		createdAt: createdAt()
	},
	(table) => [
		index('documents_account_id_idx').on(table.accountId),
		index('documents_lease_id_idx').on(table.leaseId),
		index('documents_property_id_idx').on(table.propertyId),
		index('documents_unit_id_idx').on(table.unitId),
		index('documents_tenant_id_idx').on(table.tenantId),
		index('documents_cost_item_id_idx').on(table.costItemId),
		index('documents_expense_id_idx').on(table.expenseId),
		index('documents_uploaded_by_idx').on(table.uploadedBy),
		index('documents_task_id_idx').on(table.taskId),
		index('documents_handover_id_idx').on(table.handoverId),
		index('documents_equipment_id_idx').on(table.equipmentId),
		// The hourly jobs look documents up by their key (discarded_files, document_backups).
		index('documents_storage_key_idx').on(table.storageKey),
		index('documents_hash_idx').on(table.accountId, table.contentHash),
		uniqueIndex('documents_draft_hash_idx')
			.on(table.accountId, table.contentHash)
			.where(sql`${table.receiptDraft} is not null`),
		uniqueIndex('documents_invoice_idx')
			.on(table.accountId, table.invoiceKey)
			.where(sql`${table.invoiceKey} is not null and ${table.costItemId} is not null`)
	]
);

/** Additional receipts of the same property. The first link stays on documents for old clients,
 * invoice recognition and existing uploads. A single link never needs a second row. */
export const documentCostItems = sqliteTable(
	'document_cost_items',
	{
		accountId: accountId(),
		documentId: text('document_id')
			.notNull()
			.references(() => documents.id, { onDelete: 'no action' }),
		costItemId: text('cost_item_id')
			.notNull()
			.references(() => costItems.id, { onDelete: 'no action' })
	},
	(table) => [
		primaryKey({ columns: [table.documentId, table.costItemId] }),
		index('document_cost_items_account_id_idx').on(table.accountId),
		index('document_cost_items_cost_item_id_idx').on(table.costItemId)
	]
);

/** Extracted page text for full-text search across uploaded documents. Derived index, not exported. */
export const documentTexts = sqliteTable(
	'document_texts',
	{
		id: id(),
		accountId: accountId(),
		documentId: text('document_id')
			.notNull()
			.references(() => documents.id, { onDelete: 'no action' }),
		/** 1-indexed page number. */
		page: integer('page').notNull(),
		/** Normalized extracted text of the page. */
		content: text('content').notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.notNull()
			.$defaultFn(() => new Date())
	},
	(table) => [
		uniqueIndex('document_texts_document_page_unique').on(table.documentId, table.page),
		index('document_texts_account_id_idx').on(table.accountId, table.documentId)
	]
);

/** One credential per account. The ciphertext is bound to the instance URL and account. */
export const paperlessConnections = sqliteTable('paperless_connections', {
	accountId: accountId().primaryKey(),
	baseUrl: text('base_url').notNull(),
	ciphertext: text('ciphertext').notNull(),
	tagId: integer('tag_id'),
	createdAt: createdAt()
});

/** Retained on disconnect and export, removed with the document. No URL or token in the export. */
export const paperlessImports = sqliteTable(
	'paperless_imports',
	{
		documentId: text('document_id')
			.primaryKey()
			.references(() => documents.id, { onDelete: 'no action' }),
		accountId: accountId(),
		instanceHash: text('instance_hash').notNull(),
		externalId: integer('external_id').notNull()
	},
	(table) => [
		uniqueIndex('paperless_imports_external_unique').on(
			table.accountId,
			table.instanceHash,
			table.externalId
		)
	]
);

/**
 * Files of deleted documents. Deleting a document leaves its file where it is and notes the key
 * here, in the same batch as the row; the hourly job (document-safety.ts) deletes the file
 * TRASH_DAYS later unless a document uses the key again, as after a database restore. Resetting
 * an account or restoring one from a backup thus costs one statement, not a storage call per
 * file. No account_id: the key starts with it, and deleting the account deletes the files.
 */
export const discardedFiles = sqliteTable(
	'discarded_files',
	{
		storageKey: text('storage_key').primaryKey(),
		discardedAt: integer('discarded_at', { mode: 'timestamp_ms' })
			.notNull()
			.default(sql`(unixepoch('subsec') * 1000)`)
	},
	(table) => [index('discarded_files_discarded_at_idx').on(table.discardedAt)]
);

/**
 * The copies of documents in the backup bucket of app.mietkartei.de (DOCUMENT_BACKUP): which key
 * was copied when, with what size. The hourly job picks the documents without a current copy from
 * here instead of listing both buckets. A null size notes that the file was missing at copiedAt, so
 * the job tries it again a day later instead of every hour. Rows of keys no document uses any more
 * are removed.
 */
export const documentBackups = sqliteTable(
	'document_backups',
	{
		storageKey: text('storage_key').primaryKey(),
		size: integer('size'),
		copiedAt: integer('copied_at', { mode: 'timestamp_ms' }).notNull()
	},
	(table) => [index('document_backups_copied_at_idx').on(table.copiedAt)]
);

/** Reusable WEG key versions. Cost items keep their own names and figures, with no back reference. */
export const associationKeys = sqliteTable(
	'association_keys',
	{
		id: id(),
		accountId: accountId(),
		propertyId: text('property_id')
			.notNull()
			.references(() => properties.id, { onDelete: 'no action' }),
		name: text('name').notNull(),
		/** Folded in the app because SQLite's NOCASE only covers ASCII. */
		nameKey: text('name_key').notNull(),
		fromYear: integer('from_year').notNull(),
		share: real('share').notNull(),
		total: real('total').notNull(),
		createdAt: createdAt()
	},
	(table) => [
		index('association_keys_account_id_idx').on(table.accountId),
		uniqueIndex('association_keys_version_unique').on(
			table.propertyId,
			table.nameKey,
			table.fromYear
		)
	]
);

/**
 * Hausgeldabrechnung of an Eigentumswohnung for one Wirtschaftsjahr, as the Verwalter sent it:
 * the unit's share of the costs, split into what may be passed on to the tenant, what may not
 * and the Zuführung zur Erhaltungsrücklage, plus income and Hausgeld due under the Wirtschaftsplan. The
 * app sets it against the Hausgeld paid (expenses of category association_fee) and the Belege
 * taken over from it. Amounts in cents.
 */
export const associationStatements = sqliteTable(
	'association_statements',
	{
		id: id(),
		accountId: accountId(),
		/** Original PDF of an import, filed once on the property. */
		documentId: text('document_id').references(() => documents.id, { onDelete: 'no action' }),
		propertyId: text('property_id')
			.notNull()
			.references(() => properties.id, { onDelete: 'no action' }),
		periodStart: text('period_start').notNull(),
		periodEnd: text('period_end').notNull(),
		/** Umlagefähige Kosten: the share of the costs that may be passed on (§ 2 BetrKV). */
		allocableCosts: integer('allocable_costs').notNull(),
		/** Nicht umlagefähige Kosten, e.g. Verwaltervergütung, Instandhaltung, Bankgebühren. */
		nonAllocableCosts: integer('non_allocable_costs').notNull(),
		/** Unit's income credited in the WEG settlement, positive and separate from costs. */
		associationIncome: integer('association_income').notNull().default(0),
		/** Zuführung zur Erhaltungsrücklage. */
		reserveContribution: integer('reserve_contribution').notNull(),
		/** Hausgeld due for the year under the Wirtschaftsplan (Soll-Vorauszahlungen). */
		feesDue: integer('fees_due').notNull(),
		/**
		 * Entnahme aus der Erhaltungsrücklage: the unit's share of what the Verwalter spent from the
		 * reserve on Erhaltung in the year. A withdrawal can be spread under § 82b EStDV.
		 */
		reserveWithdrawal: integer('reserve_withdrawal').notNull().default(0),
		/** Rental percentage of the withdrawal, otherwise use the property share. */
		taxRentalShare: real('tax_rental_share'),
		/** Years to spread the withdrawal under § 82b EStDV (2–5), null for immediate deduction. */
		maintenanceYears: integer('maintenance_years'),
		/** Year of early deduction of the outstanding withdrawal balance under § 82b (2). */
		maintenanceEndYear: integer('maintenance_end_year'),
		/** The Abrechnungsspitze the Verwalter printed; positive = Nachzahlung, negative = Guthaben. */
		statedBalance: integer('stated_balance'),
		note: text('note'),
		createdAt: createdAt()
	},
	(table) => [
		index('association_statements_account_id_idx').on(table.accountId),
		index('association_statements_document_id_idx').on(table.documentId),
		uniqueIndex('association_statements_period_unique').on(table.propertyId, table.periodStart)
	]
);

/** Explicit private use of a unit for the Anlage V. Vacancy alone says nothing about intent. */
export const taxSelfUse = sqliteTable(
	'tax_self_use',
	{
		id: id(),
		accountId: accountId(),
		unitId: text('unit_id')
			.notNull()
			.references(() => units.id, { onDelete: 'no action' }),
		startDate: text('start_date').notNull(),
		/** Inclusive, null for ongoing use. */
		endDate: text('end_date'),
		createdAt: createdAt()
	},
	(table) => [
		index('tax_self_use_account_id_idx').on(table.accountId),
		uniqueIndex('tax_self_use_unit_start_unique').on(table.unitId, table.startDate)
	]
);

/** The figures confirmed at import. Later edits of the statement or a Beleg leave this record intact. */
export const associationStatementLines = sqliteTable(
	'association_statement_lines',
	{
		id: id(),
		accountId: accountId(),
		statementId: text('statement_id')
			.notNull()
			.references(() => associationStatements.id, { onDelete: 'no action' }),
		/** The Beleg created or matched during import, while still linked. */
		costItemId: text('cost_item_id').references(() => costItems.id, { onDelete: 'no action' }),
		/** Zero-based order of the accepted lines. */
		position: integer('position').notNull(),
		/** One-based page of the original PDF, null for a line added by hand. */
		page: integer('page'),
		description: text('description').notNull(),
		kind: text('kind', { enum: lineKinds }).notNull(),
		/** The unit's share in cents. Income is positive, a negative statedBalance is a Guthaben. */
		amount: integer('amount').notNull()
	},
	(table) => [
		index('association_lines_account_id_idx').on(table.accountId),
		index('association_lines_statement_id_idx').on(table.statementId, table.position),
		index('association_lines_cost_item_id_idx').on(table.costItemId)
	]
);

/** What the tax overview of a property needs per calendar year beyond the bookings. */
export const taxYears = sqliteTable(
	'tax_years',
	{
		id: id(),
		accountId: accountId(),
		propertyId: text('property_id')
			.notNull()
			.references(() => properties.id, { onDelete: 'no action' }),
		year: integer('year').notNull(),
		/** Schuldzinsen of the year in cents; null = not entered. */
		loanInterest: integer('loan_interest'),
		/** Override for shared costs, in percent. Null uses area and days of private use. */
		rentalShare: real('rental_share'),
		createdAt: createdAt()
	},
	(table) => [
		index('tax_years_account_id_idx').on(table.accountId),
		uniqueIndex('tax_years_property_year_unique').on(table.propertyId, table.year)
	]
);

/** An owner of real estate. This profile confers no access to the account. */
export const coOwners = sqliteTable(
	'co_owners',
	{
		id: id(),
		accountId: accountId(),
		name: text('name').notNull(),
		iban: text('iban'),
		taxNumber: text('tax_number'),
		datevAdvisorNumber: text('datev_advisor_number'),
		datevClientNumber: text('datev_client_number'),
		createdAt: createdAt()
	},
	(table) => [uniqueIndex('co_owners_account_name_unique').on(table.accountId, table.name)]
);

/** The shares of a property from one calendar year until the next change, independent of WEG shares. */
export const propertyShares = sqliteTable(
	'property_shares',
	{
		id: id(),
		accountId: accountId(),
		propertyId: text('property_id')
			.notNull()
			.references(() => properties.id, { onDelete: 'no action' }),
		coOwnerId: text('co_owner_id')
			.notNull()
			.references(() => coOwners.id, { onDelete: 'no action' }),
		fromYear: integer('from_year').notNull(),
		/** Hundredths of a percent. A property's shares at each change sum to 10,000. */
		basisPoints: integer('basis_points').notNull(),
		/** Stable order for distributing leftover cents. */
		position: integer('position').notNull(),
		createdAt: createdAt()
	},
	(table) => [
		index('property_shares_account_id_idx').on(table.accountId),
		index('property_shares_co_owner_id_idx').on(table.coOwnerId),
		uniqueIndex('property_shares_owner_unique').on(
			table.propertyId,
			table.fromYear,
			table.coOwnerId
		),
		uniqueIndex('property_shares_position_unique').on(
			table.propertyId,
			table.fromYear,
			table.position
		)
	]
);

export const insuranceKinds = [
	'building',
	'liability',
	'glass',
	'oil_tank',
	'rent_loss',
	'legal',
	'other'
] as const;
export type InsuranceKind = (typeof insuranceKinds)[number];

/**
 * Versicherung of a property. It renews every year on `renewalDate` (Hauptfälligkeit) until
 * `endDate`; the notice deadline before each renewal is computed in deadlines.ts.
 */
export const insurancePolicies = sqliteTable(
	'insurance_policies',
	{
		id: id(),
		accountId: accountId(),
		propertyId: text('property_id')
			.notNull()
			.references(() => properties.id, { onDelete: 'no action' }),
		kind: text('kind', { enum: insuranceKinds }).notNull(),
		insurer: text('insurer').notNull(),
		policyNumber: text('policy_number'),
		/** Premium per insurance year in cents. */
		annualPremium: integer('annual_premium').notNull(),
		/** The first day of an insurance year; later years start on the same day of the year. */
		renewalDate: text('renewal_date').notNull(),
		/** Months before the end of an insurance year by which a cancellation must arrive. */
		noticeMonths: integer('notice_months').notNull().default(3),
		/** The last day of cover once the policy is cancelled. */
		endDate: text('end_date'),
		note: text('note'),
		createdAt: createdAt()
	},
	(table) => [
		index('insurance_policies_account_id_idx').on(table.accountId),
		index('insurance_policies_property_id_idx').on(table.propertyId)
	]
);

export const taskCategories = [
	'repair',
	'maintenance',
	'inspection',
	'insurance',
	'other'
] as const;
export type TaskCategory = (typeof taskCategories)[number];

/** Dienstleister: a firm or person the landlord hires, from the plumber to the Hausmeisterdienst. */
export const serviceProviders = sqliteTable(
	'service_providers',
	{
		id: id(),
		accountId: accountId(),
		name: text('name').notNull(),
		/** Leistung, e.g. "Sanitär", "Hausmeisterdienst" or "Schornsteinfeger". */
		service: text('service'),
		phone: text('phone'),
		email: text('email'),
		note: text('note'),
		createdAt: createdAt()
	},
	(table) => [index('service_providers_account_id_idx').on(table.accountId)]
);

export const equipmentKinds = [
	'smoke_alarm',
	'heating',
	'lift',
	'hot_water',
	'backflow',
	'extinguisher',
	'other'
] as const;
export type EquipmentKind = (typeof equipmentKinds)[number];

/** A device or installation of a property. Its inspection schedule and history live in tasks. */
export const equipment = sqliteTable(
	'equipment',
	{
		id: id(),
		accountId: accountId(),
		propertyId: text('property_id')
			.notNull()
			.references(() => properties.id, { onDelete: 'no action' }),
		unitId: text('unit_id').references(() => units.id, { onDelete: 'no action' }),
		kind: text('kind', { enum: equipmentKinds }).notNull(),
		name: text('name').notNull(),
		location: text('location'),
		serialNumber: text('serial_number'),
		installedOn: text('installed_on'),
		/** Default provider for new work. Each task records its own contractor. */
		serviceProviderId: text('service_provider_id').references(() => serviceProviders.id, {
			onDelete: 'no action'
		}),
		contractNumber: text('contract_number'),
		/** User-entered reminder to review the contract, e.g. before its notice deadline. */
		contractReviewOn: text('contract_review_on'),
		note: text('note'),
		createdAt: createdAt()
	},
	(table) => [
		index('equipment_account_id_idx').on(table.accountId),
		index('equipment_property_id_idx').on(table.propertyId),
		index('equipment_unit_id_idx').on(table.unitId),
		index('equipment_service_provider_id_idx').on(table.serviceProviderId)
	]
);

/** Planned annuity loans only. Actual interest and cash flow come from the bank and tax records. */
export const loans = sqliteTable(
	'loans',
	{
		id: id(),
		accountId: accountId(),
		propertyId: text('property_id')
			.notNull()
			.references(() => properties.id),
		bank: text('bank').notNull(),
		principal: integer('principal').notNull(),
		disbursementDate: text('disbursement_date').notNull(),
		annualRate: real('annual_rate').notNull(),
		payment: integer('payment').notNull(),
		fixedUntilDate: text('fixed_until_date').notNull(),
		leadMonths: integer('lead_months').notNull(),
		/** Preceding loan replaced by this Anschlussfinanzierung; at most one successor per loan. */
		replacesLoanId: text('replaces_loan_id').references((): AnySQLiteColumn => loans.id, {
			onDelete: 'no action'
		}),
		/** Early payoff date without a follow-up loan (vorzeitige Ablösung). */
		settledDate: text('settled_date')
	},
	(table) => [
		index('loans_account_id_idx').on(table.accountId),
		index('loans_property_id_idx').on(table.propertyId),
		uniqueIndex('loans_replaces_loan_id_idx').on(table.replacesLoanId)
	]
);

/** Only user changes to an occurrence. Its source and legal date stay authoritative. */
export const deadlineReminders = sqliteTable(
	'deadline_reminders',
	{
		id: id(),
		accountId: accountId(),
		propertyId: text('property_id')
			.notNull()
			.references(() => properties.id),
		leaseId: text('lease_id').references(() => leases.id),
		occurrence: text('occurrence').notNull(),
		remindOn: text('remind_on'),
		note: text('note'),
		hidden: integer('hidden', { mode: 'boolean' }).notNull()
	},
	(table) => [
		uniqueIndex('deadline_reminders_occurrence_unique').on(table.accountId, table.occurrence),
		index('deadline_reminders_property_idx').on(table.propertyId),
		index('deadline_reminders_lease_idx').on(table.leaseId)
	]
);

/** Aufgabe with an optional due date. Deadlines derived from the data are computed, not stored. */
export const tasks = sqliteTable(
	'tasks',
	{
		id: id(),
		accountId: accountId(),
		title: text('title').notNull(),
		category: text('category', { enum: taskCategories }).notNull().default('other'),
		dueDate: text('due_date'),
		/** Repeats every so many months from the due date; done, it leaves an open copy behind. */
		repeatMonths: integer('repeat_months'),
		/**
		 * The due date the series was set up with; occurrences are counted from it, so a series on
		 * the 31st returns to the 31st after a shorter month.
		 */
		repeatAnchor: text('repeat_anchor'),
		done: bool('done', false),
		doneAt: integer('done_at', { mode: 'timestamp_ms' }),
		/**
		 * The next occurrence. Reopening keeps the link if that occurrence is done or already
		 * has maintenance records, so completing again does not duplicate the series.
		 */
		followUpId: text('follow_up_id').references((): AnySQLiteColumn => tasks.id, {
			onDelete: 'no action'
		}),
		equipmentId: text('equipment_id').references(() => equipment.id, { onDelete: 'no action' }),
		/** Work order and inspection record of this occurrence only. */
		orderedOn: text('ordered_on'),
		performedOn: text('performed_on'),
		report: text('report'),
		propertyId: text('property_id').references(() => properties.id, { onDelete: 'no action' }),
		leaseId: text('lease_id').references(() => leases.id, { onDelete: 'no action' }),
		/**
		 * The Dienstleister who does the job, optional; deleting a Dienstleister clears it first.
		 */
		serviceProviderId: text('service_provider_id').references(() => serviceProviders.id, {
			onDelete: 'no action'
		}),
		note: text('note'),
		/** A Schadensmeldung the tenant sent through the Mieterportal. */
		reportedByTenant: bool('reported_by_tenant', false),
		createdAt: createdAt()
	},
	(table) => [
		index('tasks_account_id_idx').on(table.accountId),
		index('tasks_property_id_idx').on(table.propertyId),
		index('tasks_equipment_id_idx').on(table.equipmentId),
		index('tasks_lease_id_idx').on(table.leaseId),
		index('tasks_service_provider_id_idx').on(table.serviceProviderId),
		index('tasks_follow_up_id_idx').on(table.followUpId)
	]
);

/**
 * Neuvermietung: finding a tenant for a unit that is or becomes free. It holds the terms the unit
 * is offered at, which the applicants' rent burden and the lease of the chosen one start from.
 * Once closed (a tenant was chosen or the landlord stopped), it is deleted with all its applicants
 * after the retention period, see domain/applicants.ts.
 */
export const lettings = sqliteTable(
	'lettings',
	{
		id: id(),
		accountId: accountId(),
		unitId: text('unit_id')
			.notNull()
			.references(() => units.id, { onDelete: 'no action' }),
		/** The day the unit is free; null: by arrangement. */
		availableFrom: text('available_from'),
		/** The terms offered, in cents, as in a lease. */
		baseRent: integer('base_rent').notNull().default(0),
		operatingCostPrepayment: integer('operating_cost_prepayment').notNull().default(0),
		heatingCostPrepayment: integer('heating_cost_prepayment').notNull().default(0),
		securityDeposit: integer('security_deposit').notNull().default(0),
		/** Geförderter Wohnraum: the tenant needs a Wohnberechtigungsschein (WBS). */
		requiresWbs: bool('requires_wbs', false),
		notes: text('notes'),
		/** The day it was closed; null while the landlord is looking for a tenant. */
		closedAt: text('closed_at'),
		/**
		 * The secret link through which Mietinteressenten book a viewing slot: only the hash of its
		 * token is stored; null while there is none or it was locked.
		 */
		bookingTokenHash: text('booking_token_hash'),
		createdAt: createdAt()
	},
	(table) => [
		index('lettings_account_id_idx').on(table.accountId),
		index('lettings_unit_id_idx').on(table.unitId),
		uniqueIndex('lettings_booking_token_unique')
			.on(table.bookingTokenHash)
			.where(sql`${table.bookingTokenHash} is not null`),
		index('lettings_closed_at_idx')
			.on(table.closedAt)
			.where(sql`${table.closedAt} is not null`)
	]
);

/**
 * Besichtigungstermin of a Neuvermietung that Mietinteressenten book themselves through the
 * letting's booking link: a single viewing (capacity 1) or a group viewing for several people.
 * It goes with its letting.
 */
export const viewingSlots = sqliteTable(
	'viewing_slots',
	{
		id: id(),
		accountId: accountId(),
		lettingId: text('letting_id')
			.notNull()
			.references(() => lettings.id, { onDelete: 'no action' }),
		/** Local time as YYYY-MM-DDTHH:MM, like applicants.viewingAt. */
		startsAt: text('starts_at').notNull(),
		minutes: integer('minutes').notNull(),
		/** How many applicants may book it. */
		capacity: integer('capacity').notNull().default(1),
		createdAt: createdAt()
	},
	(table) => [
		index('viewing_slots_account_id_idx').on(table.accountId),
		index('viewing_slots_letting_id_idx').on(table.lettingId)
	]
);

/**
 * Where an applicant stands: new = Anfrage, viewing = Besichtigung, applied = Selbstauskunft
 * received, shortlisted = engere Wahl, accepted = Zusage, rejected = Absage, withdrawn = the
 * applicant withdrew.
 */
export const applicantStatuses = [
	'new',
	'viewing',
	'applied',
	'shortlisted',
	'accepted',
	'rejected',
	'withdrawn'
] as const;
export type ApplicantStatus = (typeof applicantStatuses)[number];

/**
 * Mietinteressent of a Neuvermietung, with the Mieterselbstauskunft. The questions follow the
 * DSK Orientierungshilfe on Selbstauskünfte (2026): no nationality, marital status, length of
 * employment or former landlords. Proofs are recorded as the day they were shown, never as
 * copies. A rejected or withdrawn applicant is deleted after the retention period, counted from
 * decidedOn; see domain/applicants.ts.
 */
export const applicants = sqliteTable(
	'applicants',
	{
		id: id(),
		accountId: accountId(),
		lettingId: text('letting_id')
			.notNull()
			.references(() => lettings.id, { onDelete: 'no action' }),
		status: text('status', { enum: applicantStatuses }).notNull().default('new'),
		salutation: text('salutation'),
		firstName: text('first_name').notNull(),
		lastName: text('last_name').notNull(),
		email: text('email'),
		phone: text('phone'),
		/** The current address. */
		street: text('street'),
		postalCode: text('postal_code'),
		city: text('city'),
		/** The viewing appointment, local time as YYYY-MM-DDTHH:MM. */
		viewingAt: text('viewing_at'),
		/** The slot the applicant booked through the booking link; cleared when the time changes. */
		viewingSlotId: text('viewing_slot_id').references(() => viewingSlots.id, {
			onDelete: 'no action'
		}),
		/**
		 * The applicant's own link to see, move or cancel the booked viewing: only the hash of its
		 * token is stored.
		 */
		bookingTokenHash: text('booking_token_hash'),
		/** Selbstauskunft, all optional: who moves in and what they live on. */
		birthDate: text('birth_date'),
		adults: integer('adults'),
		children: integer('children'),
		occupation: text('occupation'),
		employer: text('employer'),
		/** Monthly net income of the household in cents. */
		netIncome: integer('net_income'),
		/** Animals that need the landlord's consent (no small animals). */
		pets: text('pets'),
		/** A Verbraucherinsolvenzverfahren is open; null: not answered. */
		insolvency: integer('insolvency', { mode: 'boolean' }),
		/** Has a Wohnberechtigungsschein; null: not answered. */
		hasWbs: integer('has_wbs', { mode: 'boolean' }),
		moveInDate: text('move_in_date'),
		/** A second person who would sign the lease, optional. */
		coFirstName: text('co_first_name'),
		coLastName: text('co_last_name'),
		coBirthDate: text('co_birth_date'),
		coOccupation: text('co_occupation'),
		coEmployer: text('co_employer'),
		/** What the applicant wrote. */
		message: text('message'),
		/** The landlord's own: a note and 1–5 stars. */
		notes: text('notes'),
		rating: integer('rating'),
		/** The days proofs were shown (Ausweis, Bonitätsnachweis, Einkommensnachweis, WBS). */
		idCheckedOn: text('id_checked_on'),
		creditProofOn: text('credit_proof_on'),
		incomeProofOn: text('income_proof_on'),
		wbsProofOn: text('wbs_proof_on'),
		/**
		 * The secret link through which the applicant fills in the Selbstauskunft: only the hash of
		 * its token is stored, with the end of its validity and the time it was sent in.
		 */
		disclosureTokenHash: text('disclosure_token_hash'),
		disclosureExpiresAt: integer('disclosure_expires_at', { mode: 'timestamp_ms' }),
		disclosureSubmittedAt: integer('disclosure_submitted_at', { mode: 'timestamp_ms' }),
		/** The day of the Zusage, Absage or withdrawal; the retention period counts from it. */
		decidedOn: text('decided_on'),
		/** The tenant created from an accepted applicant. */
		tenantId: text('tenant_id').references(() => tenants.id, { onDelete: 'no action' }),
		createdAt: createdAt()
	},
	(table) => [
		index('applicants_account_id_idx').on(table.accountId),
		index('applicants_letting_id_idx').on(table.lettingId),
		index('applicants_tenant_id_idx').on(table.tenantId),
		index('applicants_viewing_slot_id_idx').on(table.viewingSlotId),
		uniqueIndex('applicants_booking_token_unique')
			.on(table.bookingTokenHash)
			.where(sql`${table.bookingTokenHash} is not null`),
		uniqueIndex('applicants_disclosure_token_unique')
			.on(table.disclosureTokenHash)
			.where(sql`${table.disclosureTokenHash} is not null`),
		index('applicants_decided_on_idx')
			.on(table.decidedOn)
			.where(sql`${table.decidedOn} is not null`)
	]
);

export const themes = ['system', 'light', 'dark'] as const;
export type Theme = (typeof themes)[number];

export const userRoles = ['owner', 'manager', 'viewer'] as const;
export type UserRole = (typeof userRoles)[number];
/** The roles an owner gives others: by invitation or by changing a member's role. */
export const memberRoles = ['manager', 'viewer'] as const;
export type MemberRole = (typeof memberRoles)[number];

/**
 * A person who signs in, with one login for every account they work in (see memberships). The
 * settings here are the person's own and the same in each account.
 */
export const users = sqliteTable('users', {
	id: id(),
	/** Stored trimmed and in lower case; unique across all accounts. */
	email: text('email').notNull().unique(),
	passwordHash: text('password_hash').notNull(),
	name: text('name'),
	/** Whether the property list shows each property on a small map of Germany. */
	showPropertyMaps: bool('show_property_maps', true),
	/** Whether the chat assistant shows at the bottom right, where the instance has one. */
	showAssistant: bool('show_assistant', true),
	/** The sidebar sections the user hid (their paths, see lib/navigation.ts); all show by default. */
	hiddenNavSections: text('hidden_nav_sections', { mode: 'json' })
		.$type<string[]>()
		.notNull()
		.default(sql`'[]'`),
	/** Light or dark colours, or whatever the device is set to. */
	theme: text('theme', { enum: themes }).notNull().default('system'),
	/** How the user types amounts: with a comma, or like DATEV (600 = 6,00 €). */
	amountInput: text('amount_input', { enum: amountInputs }).notNull().default('comma'),
	/**
	 * The weekly Fristenübersicht by mail: the address of the app its links lead to, taken when
	 * the user turned it on; null while it is off.
	 */
	deadlineMailOrigin: text('deadline_mail_origin'),
	/** The day the last Fristenübersicht went out (or was due without anything in it). */
	deadlineMailSentOn: text('deadline_mail_sent_on'),
	/** The hour in Germany from which the day's Hinweise go out, 6 to 21. */
	notificationHour: integer('notification_hour').notNull().default(7),
	/** Whether Hinweise also go out on Saturdays and Sundays; otherwise they wait for Monday. */
	notificationWeekends: bool('notification_weekends', false),
	/** The day the user's entries were last checked for Hinweise. */
	notificationsCheckedOn: text('notifications_checked_on'),
	createdAt: createdAt()
});

/**
 * A confirmed authenticator belongs to the login, not its memberships. Never in account exports.
 * Only one short-lived sign-in challenge is valid per login. Its cookie holds the random token.
 */
export const userFactors = sqliteTable('user_factors', {
	userId: text('user_id')
		.primaryKey()
		.references(() => users.id, { onDelete: 'no action' }),
	ciphertext: text('ciphertext').notNull(),
	recoveryHashes: text('recovery_hashes', { mode: 'json' }).$type<string[]>().notNull(),
	lastStep: integer('last_step').notNull(),
	challengeHash: text('challenge_hash').unique(),
	challengeExpires: integer('challenge_expires', { mode: 'timestamp_ms' }),
	attempts: integer('attempts').notNull().default(0),
	windowStart: integer('window_start').notNull().default(0),
	createdAt: createdAt()
});

/**
 * That a user works in an account, and as what. Owners manage invitations and bank accounts;
 * managers edit everything else; viewers only read (the hook refuses their writes). Today every
 * user has exactly one membership; the table lets one login reach several accounts later.
 */
export const memberships = sqliteTable(
	'memberships',
	{
		userId: text('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'no action' }),
		accountId: accountId(),
		role: text('role', { enum: userRoles }).notNull(),
		createdAt: createdAt()
	},
	(table) => [
		primaryKey({ columns: [table.userId, table.accountId] }),
		index('memberships_account_id_idx').on(table.accountId),
		// One owner per account. Invitations add managers and viewers; the index also lets only one
		// of two simultaneous first registrations take over the default account.
		uniqueIndex('memberships_account_owner_unique')
			.on(table.accountId)
			.where(sql`${table.role} = 'owner'`)
	]
);

/**
 * The secret link of a user's calendar subscription (iCal) with the account's deadlines and tasks.
 * Only the hash of the link token is stored; a new link replaces the old one.
 */
export const calendarFeeds = sqliteTable(
	'calendar_feeds',
	{
		id: id(),
		accountId: accountId(),
		userId: text('user_id')
			.notNull()
			.unique()
			.references(() => users.id, { onDelete: 'no action' }),
		tokenHash: text('token_hash').notNull().unique(),
		createdAt: createdAt()
	},
	(table) => [index('calendar_feeds_account_id_idx').on(table.accountId)]
);

/**
 * Mieterportal: the secret link through which the tenants of a lease see their statements and
 * the documents shared with them, and report meter readings and damage, without an account. One
 * per lease; only the token's hash is stored.
 */
export const tenantPortals = sqliteTable(
	'tenant_portals',
	{
		id: id(),
		accountId: accountId(),
		leaseId: text('lease_id')
			.notNull()
			.unique()
			.references(() => leases.id, { onDelete: 'no action' }),
		tokenHash: text('token_hash').notNull().unique(),
		createdAt: createdAt()
	},
	(table) => [index('tenant_portals_account_id_idx').on(table.accountId)]
);

/**
 * Inbound email receipt inbox (E-Mail-Belegeingang): one rotatable secret forwarding address per
 * account. Only the SHA-256 hash of the token is stored; the plaintext token is shown once on
 * creation or rotation.
 */
export const inboundEmailInboxes = sqliteTable(
	'inbound_email_inboxes',
	{
		id: id(),
		accountId: accountId().unique(),
		tokenHash: text('token_hash').notNull().unique(),
		/** Optional property assigned to documents arriving at this address. */
		defaultPropertyId: text('default_property_id').references(() => properties.id, {
			onDelete: 'no action'
		}),
		/** Optional document category assigned to arriving documents, e.g. "Rechnung". */
		defaultCategory: text('default_category'),
		lastReceivedAt: integer('last_received_at', { mode: 'timestamp_ms' }),
		receivedCount: integer('received_count').notNull().default(0),
		createdAt: createdAt()
	},
	(table) => [index('inbound_email_inboxes_default_property_id_idx').on(table.defaultPropertyId)]
);

/**
 * A Zählerstand a tenant reported in the Mieterportal, until the landlord takes it over as a
 * meter reading or discards it. The photo, if any, is a document of the lease.
 */
export const tenantMeterReports = sqliteTable(
	'tenant_meter_reports',
	{
		id: id(),
		accountId: accountId(),
		leaseId: text('lease_id')
			.notNull()
			.references(() => leases.id, { onDelete: 'no action' }),
		meterId: text('meter_id')
			.notNull()
			.references(() => meters.id, { onDelete: 'no action' }),
		readAt: text('read_at').notNull(),
		value: real('value').notNull(),
		note: text('note'),
		documentId: text('document_id').references(() => documents.id, { onDelete: 'no action' }),
		createdAt: createdAt()
	},
	(table) => [
		index('tenant_meter_reports_account_id_idx').on(table.accountId),
		index('tenant_meter_reports_lease_id_idx').on(table.leaseId),
		index('tenant_meter_reports_meter_id_idx').on(table.meterId),
		index('tenant_meter_reports_document_id_idx').on(table.documentId)
	]
);

export const inquiryKinds = ['question', 'inspection', 'objection'] as const;
export type InquiryKind = (typeof inquiryKinds)[number];

/** A tenant's message about one delivered statement version and the landlord's public reply. */
export const statementInquiries = sqliteTable(
	'statement_inquiries',
	{
		id: id(),
		accountId: accountId(),
		resultId: text('result_id')
			.notNull()
			.references(() => statementResults.id, { onDelete: 'no action' }),
		/** A line in the frozen lease result. Null means the whole statement. */
		itemId: text('item_id'),
		kind: text('kind', { enum: inquiryKinds }).notNull(),
		reporter: text('reporter').notNull(),
		message: text('message').notNull(),
		createdAt: createdAt(),
		reply: text('reply'),
		repliedAt: integer('replied_at', { mode: 'timestamp_ms' })
	},
	(table) => [
		index('statement_inquiries_account_id_idx').on(table.accountId, table.repliedAt),
		index('statement_inquiries_result_id_idx').on(table.resultId)
	]
);

export const inquiryMessageSenders = ['tenant', 'landlord'] as const;
export type InquiryMessageSender = (typeof inquiryMessageSenders)[number];

/** A follow-up or reply message within a statement inquiry conversation thread. */
export const statementInquiryMessages = sqliteTable(
	'statement_inquiry_messages',
	{
		id: id(),
		accountId: accountId(),
		inquiryId: text('inquiry_id')
			.notNull()
			.references(() => statementInquiries.id, { onDelete: 'no action' }),
		sender: text('sender', { enum: inquiryMessageSenders }).notNull(),
		authorName: text('author_name').notNull(),
		body: text('body').notNull(),
		createdAt: createdAt()
	},
	(table) => [
		index('statement_inquiry_messages_inquiry_id_idx').on(table.inquiryId, table.createdAt),
		index('statement_inquiry_messages_account_id_idx').on(table.accountId)
	]
);

/** Permission to view one receipt in one lease's delivered statement version. */
export const statementReceiptShares = sqliteTable(
	'statement_receipt_shares',
	{
		id: id(),
		accountId: accountId(),
		resultId: text('result_id')
			.notNull()
			.references(() => statementResults.id, { onDelete: 'no action' }),
		documentId: text('document_id')
			.notNull()
			.references(() => documents.id, { onDelete: 'no action' }),
		costItemId: text('cost_item_id')
			.notNull()
			.references(() => costItems.id, { onDelete: 'no action' }),
		createdAt: createdAt()
	},
	(table) => [
		index('statement_receipt_shares_account_id_idx').on(table.accountId),
		uniqueIndex('statement_receipt_shares_unique').on(table.resultId, table.documentId),
		index('statement_receipt_shares_document_id_idx').on(table.documentId),
		index('statement_receipt_shares_cost_item_id_idx').on(table.costItemId)
	]
);

export const notificationChannelKinds = ['email', 'push', 'webhook'] as const;
export type NotificationChannelKind = (typeof notificationChannelKinds)[number];

/**
 * Where a user's Hinweise go: their own address by mail, the Mitteilungen of a browser (push), or
 * a webhook. The webhook's signing secret is needed to sign every request, so it is stored as it
 * is, like the secrets a payment provider shows for its webhooks; push keeps the browser's keys
 * here as JSON (p256dh, auth).
 */
export const notificationChannels = sqliteTable(
	'notification_channels',
	{
		id: id(),
		accountId: accountId(),
		userId: text('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'no action' }),
		kind: text('kind', { enum: notificationChannelKinds }).notNull(),
		/** The address posted to (webhook) or the browser's address at its push service (push). */
		url: text('url'),
		secret: text('secret'),
		/** The device of a push channel, e.g. "iPhone" or "Windows (Chrome)". */
		label: text('label'),
		/** The address of the app the links lead to, taken when the channel was added. */
		origin: text('origin').notNull(),
		/** Only the urgent Hinweise: shortly before a statutory deadline and overdue. */
		urgentOnly: bool('urgent_only', false),
		/** Whether tenant names and the like go along; mail always has them. */
		details: bool('details', false),
		/** Failed sends in a row; from MAX_FAILURES on the channel is paused until a test works. */
		failures: integer('failures').notNull().default(0),
		lastError: text('last_error'),
		lastSentAt: integer('last_sent_at', { mode: 'timestamp_ms' }),
		createdAt: createdAt()
	},
	(table) => [
		index('notification_channels_account_id_idx').on(table.accountId),
		index('notification_channels_user_id_idx').on(table.userId)
	]
);

export const notificationStages = ['lead', 'soon', 'overdue'] as const;
export type NotificationStage = (typeof notificationStages)[number];
// Both index notices go out as non-urgent leads. Remember the concrete one separately
// so that an earlier reminder about the annual date does not suppress it.
const storedNotificationStages = [...notificationStages, 'index_threshold'] as const;
export type StoredNotificationStage = (typeof storedNotificationStages)[number];

/**
 * What a user was last told about a deadline or task, so each stage is told once. `entry` is the
 * key of the calendar entry; a date that moved starts over.
 */
export const notificationStates = sqliteTable(
	'notification_states',
	{
		id: id(),
		accountId: accountId(),
		userId: text('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'no action' }),
		entry: text('entry').notNull(),
		date: text('date').notNull(),
		stage: text('stage', { enum: storedNotificationStages }),
		/** No Hinweis about the entry before this day. */
		snoozedUntil: text('snoozed_until'),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull()
	},
	(table) => [
		uniqueIndex('notification_states_user_entry_unique').on(table.userId, table.entry),
		index('notification_states_account_id_idx').on(table.accountId)
	]
);

/**
 * A Hinweis a user closed with its x, e.g. a Kostenart above the Betriebskostenspiegel in a
 * Nebenkostenabrechnung. `key` hashes the scope and the facts of the finding, or its text for
 * a Hinweis without an identity. Other users of the account still see it.
 */
export const dismissedHints = sqliteTable(
	'dismissed_hints',
	{
		id: id(),
		accountId: accountId(),
		userId: text('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'no action' }),
		key: text('key').notNull(),
		createdAt: createdAt()
	},
	(table) => [
		uniqueIndex('dismissed_hints_user_key_unique').on(table.userId, table.key),
		index('dismissed_hints_account_id_idx').on(table.accountId)
	]
);

/** One send to a channel, for the history on the settings page. */
export const notificationDeliveries = sqliteTable(
	'notification_deliveries',
	{
		id: id(),
		accountId: accountId(),
		userId: text('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'no action' }),
		channelId: text('channel_id')
			.notNull()
			.references(() => notificationChannels.id, { onDelete: 'no action' }),
		/** German, e.g. "1 überfällig, 2 neu" or "Test". */
		summary: text('summary').notNull(),
		/** Why the send failed; null when it went through. */
		error: text('error'),
		createdAt: createdAt()
	},
	(table) => [
		index('notification_deliveries_account_id_idx').on(table.accountId),
		index('notification_deliveries_user_id_idx').on(table.userId, table.createdAt),
		index('notification_deliveries_channel_id_idx').on(table.channelId)
	]
);

/**
 * A signed-in browser, working in one account of the user. The id is the SHA-256 hash of the
 * cookie token, never the token itself.
 */
export const sessions = sqliteTable(
	'sessions',
	{
		id: text('id').primaryKey(),
		userId: text('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'no action' }),
		accountId: accountId(),
		expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
		/** Sign-in time; renewals never extend a session past SESSION_MAX_AGE from here. */
		createdAt: createdAt()
	},
	(table) => [
		index('sessions_user_id_idx').on(table.userId),
		index('sessions_account_id_idx').on(table.accountId)
	]
);

export const apiKeyScopes = ['read', 'capture', 'finance', 'write', 'manage', 'export'] as const;
export type ApiKeyScope = (typeof apiKeyScopes)[number];

/**
 * An app that registered itself for OAuth (RFC 7591), e.g. the claude.ai connector. Anyone may
 * register one; it gets access only once a user approves it. Public clients without a secret, so
 * PKCE protects the code.
 */
export const oauthClients = sqliteTable('oauth_clients', {
	id: text('id').primaryKey(),
	/** As the app names itself; the consent page shows the address it returns to as well. */
	name: text('name').notNull(),
	/** JSON array of the exact redirect URIs. */
	redirectUris: text('redirect_uris', { mode: 'json' }).$type<string[]>().notNull(),
	createdAt: createdAt()
});

/**
 * A key for the API and the MCP server, created by a user and acting with that user's rights. The
 * id is the SHA-256 hash of the key, never the key itself; `prefix` is its first characters, so
 * the list of keys can tell them apart.
 *
 * An app connected by OAuth holds a row as well, with `clientId` set and a random id that stays
 * the same: its access token is found by `accessHash`, replaced together with the refresh token on
 * every refresh, and only valid until `accessExpiresAt`; `expiresAt` is when the refresh token
 * runs out. Everything that revokes keys therefore disconnects apps too.
 */
export const apiKeys = sqliteTable(
	'api_keys',
	{
		id: text('id').primaryKey(),
		accountId: accountId(),
		userId: text('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'no action' }),
		name: text('name').notNull(),
		prefix: text('prefix').notNull(),
		scope: text('scope', { enum: apiKeyScopes }).notNull().default('read'),
		expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
		lastUsedAt: integer('last_used_at', { mode: 'timestamp_ms' }),
		clientId: text('client_id').references(() => oauthClients.id, { onDelete: 'no action' }),
		/** SHA-256 of the access token of an OAuth app. */
		accessHash: text('access_hash'),
		/** SHA-256 of the refresh token of an OAuth app. */
		refreshHash: text('refresh_hash'),
		accessExpiresAt: integer('access_expires_at', { mode: 'timestamp_ms' }),
		createdAt: createdAt()
	},
	(table) => [
		index('api_keys_account_id_idx').on(table.accountId),
		index('api_keys_user_id_idx').on(table.userId),
		uniqueIndex('api_keys_access_hash_unique').on(table.accessHash),
		uniqueIndex('api_keys_refresh_hash_unique').on(table.refreshHash),
		index('api_keys_client_id_idx').on(table.clientId)
	]
);

/**
 * A one-time code of the OAuth authorization code flow, valid for minutes. The id is the code's
 * SHA-256; the PKCE challenge binds it to the app that asked for it.
 */
export const oauthCodes = sqliteTable(
	'oauth_codes',
	{
		id: text('id').primaryKey(),
		clientId: text('client_id')
			.notNull()
			.references(() => oauthClients.id, { onDelete: 'no action' }),
		userId: text('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'no action' }),
		/** The account the user approved the app for. */
		accountId: accountId(),
		scope: text('scope', { enum: apiKeyScopes }).notNull(),
		redirectUri: text('redirect_uri').notNull(),
		codeChallenge: text('code_challenge').notNull(),
		expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
		createdAt: createdAt()
	},
	(table) => [
		index('oauth_codes_user_id_idx').on(table.userId),
		index('oauth_codes_client_id_idx').on(table.clientId),
		index('oauth_codes_account_id_idx').on(table.accountId)
	]
);

/**
 * An invitation to join the account as a manager or viewer. Only the hash of the link token is stored.
 * Revoked and resent invitations stay, so the daily limit of invitations counts them too; every
 * invitation is deleted a month after its expiry.
 */
export const invitations = sqliteTable(
	'invitations',
	{
		id: id(),
		accountId: accountId(),
		email: text('email').notNull(),
		role: text('role', { enum: memberRoles }).notNull().default('manager'),
		tokenHash: text('token_hash').notNull().unique(),
		expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
		invitedBy: text('invited_by').references(() => users.id, { onDelete: 'no action' }),
		acceptedAt: integer('accepted_at', { mode: 'timestamp_ms' }),
		revokedAt: integer('revoked_at', { mode: 'timestamp_ms' }),
		createdAt: createdAt()
	},
	(table) => [
		index('invitations_account_id_idx').on(table.accountId),
		index('invitations_invited_by_idx').on(table.invitedBy)
	]
);

/** A password reset link. The id is the SHA-256 hash of the token; valid for one hour. */
export const passwordResets = sqliteTable(
	'password_resets',
	{
		id: text('id').primaryKey(),
		userId: text('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'no action' }),
		expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
		createdAt: createdAt()
	},
	(table) => [index('password_resets_user_id_idx').on(table.userId)]
);

/**
 * A new email address waiting for confirmation. The id is the SHA-256 hash of the token in the
 * link sent to the new address; valid for one day.
 */
export const emailChanges = sqliteTable(
	'email_changes',
	{
		id: text('id').primaryKey(),
		accountId: accountId(),
		userId: text('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'no action' }),
		email: text('email').notNull(),
		expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
		createdAt: createdAt()
	},
	(table) => [
		index('email_changes_account_id_idx').on(table.accountId),
		index('email_changes_user_id_idx').on(table.userId)
	]
);

/**
 * A registration waiting for the link sent to its address. The id is the SHA-256 hash of the
 * token in the link; valid for one day. The password is chosen and the account created only on
 * the page of the link, so whoever requested it cannot set the password of someone else's address.
 */
export const registrationRequests = sqliteTable(
	'registration_requests',
	{
		id: text('id').primaryKey(),
		/** Stored trimmed and in lower case, like users.email. */
		email: text('email').notNull(),
		expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
		createdAt: createdAt()
	},
	(table) => [index('registration_requests_email_idx').on(table.email)]
);

/** Failed sign-ins per address; five within fifteen minutes lock the address for fifteen minutes. */
export const loginAttempts = sqliteTable('login_attempts', {
	email: text('email').primaryKey(),
	failures: integer('failures').notNull().default(0),
	firstFailureAt: integer('first_failure_at', { mode: 'timestamp_ms' }).notNull(),
	lockedUntil: integer('locked_until', { mode: 'timestamp_ms' })
});

/** Mails stored instead of sent, when MAIL_TRANSPORT=outbox (the end-to-end tests and the demo). */
export const outbox = sqliteTable('outbox', {
	id: id(),
	to: text('to').notNull(),
	subject: text('subject').notNull(),
	text: text('text').notNull(),
	createdAt: createdAt()
});

/**
 * One row per feedback sent in the last 24 hours, for its rate limits (#lib/server/feedback.ts).
 * `sender` is "user:<user id>" for the in-app form, "ip:<keyed hash>" for posts to the central
 * endpoint, never an address in the clear; the feedback itself is mailed, not kept. Rows older
 * than a day are deleted with every new one.
 */
export const feedbackSends = sqliteTable(
	'feedback_sends',
	{
		id: id(),
		sender: text('sender').notNull(),
		createdAt: createdAt()
	},
	(table) => [index('feedback_sends_sender_idx').on(table.sender, table.createdAt)]
);

/**
 * The single row (id `releases`) of the last check for newer releases on a self-hosted instance
 * (#lib/server/updates.ts). Keeps the release list in SQLite/D1 so neither the sidebar nor the
 * updates page waits for an external request, and survives across stateless Cloudflare Workers
 * isolates.
 */
export const updateChecks = sqliteTable('update_checks', {
	id: text('id').primaryKey(),
	attemptedAt: integer('attempted_at', { mode: 'timestamp_ms' }).notNull(),
	succeededAt: integer('succeeded_at', { mode: 'timestamp_ms' }),
	/** Newest stable version seen (e.g. "0.14.0"), null before a successful check. */
	latestVersion: text('latest_version'),
	/** JSON array of ReleaseEntry records from the last successful check. */
	releasesJson: text('releases_json'),
	/** Why the last attempt failed; null after a success. */
	error: text('error')
});

/**
 * Consents to the chat assistant (#lib/server/assistant): someone of the account ticked that
 * their questions go to `provider`, under the notice of `version`. The assistant asks again when
 * the provider or the notice changes, not when only the API key does. Rows are kept as the
 * record of who agreed to what and when; they go with the account.
 */
export const assistantConsents = sqliteTable(
	'assistant_consents',
	{
		id: id(),
		accountId: accountId(),
		/** Who agreed in the chat (scope 'help'); null for account-level owner data consent. */
		userId: text('user_id'),
		provider: text('provider').notNull(),
		version: text('version').notNull(),
		/**
		 * What was agreed to: 'help' that questions go to the provider, 'data' (by the owner, for the
		 * roles 'read' and 'write') that the data of the account, tenants' included, goes along.
		 */
		scope: text('scope', { enum: ['help', 'data'] })
			.notNull()
			.default('help'),
		createdAt: createdAt()
	},
	(table) => [index('assistant_consents_account_id_idx').on(table.accountId, table.provider)]
);

/**
 * An account's own API key for the chat assistant, which the owner stored under Zugänge: the
 * assistant then asks this provider with this key, without the instance's limits. The key is
 * encrypted with ASSISTANT_KEY_SECRET (AES-GCM) and never shown again; `hint` keeps its last
 * four characters, so the owner recognises it.
 */
export const assistantKeys = sqliteTable('assistant_keys', {
	accountId: text('account_id')
		.primaryKey()
		.references(() => accounts.id, { onDelete: 'no action' }),
	provider: text('provider').notNull(),
	ciphertext: text('ciphertext').notNull(),
	hint: text('hint').notNull(),
	createdAt: createdAt()
});

/**
 * A change the chat assistant proposed, until the user confirms or discards it in the chat: the
 * tool of the API (#lib/server/api/operations.ts) and its input as JSON. Deleted once decided,
 * and an hour after it was proposed.
 */
export const assistantActions = sqliteTable(
	'assistant_actions',
	{
		id: id(),
		accountId: accountId(),
		/** Who asked; only they may confirm. No foreign key: the row is short-lived. */
		userId: text('user_id').notNull(),
		tool: text('tool').notNull(),
		input: text('input').notNull(),
		createdAt: createdAt()
	},
	(table) => [index('assistant_actions_account_id_idx').on(table.accountId)]
);

/**
 * Questions to the chat assistant per account and period, for its limit: `period` is the month
 * ("2026-12"), or "demo" for the few answers a demo account gets in all. Only the count, never
 * a question or an answer.
 */
export const assistantUsage = sqliteTable(
	'assistant_usage',
	{
		id: id(),
		accountId: accountId(),
		period: text('period').notNull(),
		requests: integer('requests').notNull().default(0)
	},
	(table) => [
		uniqueIndex('assistant_usage_account_period_unique').on(table.accountId, table.period)
	]
);

/**
 * Answers of the chat assistant per day for the whole instance, all accounts together, for
 * ASSISTANT_DAILY_LIMIT: `day` is the date in Berlin ("2026-12-15"). Only the count.
 */
export const assistantBudget = sqliteTable('assistant_budget', {
	day: text('day').primaryKey(),
	requests: integer('requests').notNull().default(0)
});

/**
 * General appointment booking (Terminvergabe), e.g. annual smoke detector checks, maintenance
 * access or meter readings. Optional property link provides the address on the booking page and
 * printable notice; bookingCode stays stored so the QR code on the editable notice can be
 * rendered again whenever the landlord prints it (null while locked).
 */
export const appointments = sqliteTable(
	'appointments',
	{
		id: id(),
		accountId: accountId(),
		title: text('title').notNull(),
		propertyId: text('property_id').references(() => properties.id, { onDelete: 'no action' }),
		/** Email address or phone number shown on the notice and booking page for questions. */
		contact: text('contact'),
		/** Optional note shown on the booking page and in the default notice text. */
		note: text('note'),
		/** Custom paragraphs of the printable notice, joined by blank lines; null uses the default. */
		noticeText: text('notice_text'),
		/** Random code for /termin/<code>, stored so the QR notice stays printable; null when locked. */
		bookingCode: text('booking_code'),
		/** ISO date when the Terminvergabe was closed; null while open. */
		closedAt: text('closed_at'),
		createdAt: createdAt()
	},
	(table) => [
		index('appointments_account_id_idx').on(table.accountId),
		index('appointments_property_id_idx').on(table.propertyId),
		uniqueIndex('appointments_booking_code_unique')
			.on(table.bookingCode)
			.where(sql`${table.bookingCode} is not null`)
	]
);

/**
 * Time slot of a Terminvergabe that guests book themselves through /termin/<code>.
 */
export const appointmentSlots = sqliteTable(
	'appointment_slots',
	{
		id: id(),
		accountId: accountId(),
		appointmentId: text('appointment_id')
			.notNull()
			.references(() => appointments.id, { onDelete: 'no action' }),
		/** Local time as YYYY-MM-DDTHH:MM, like viewing_slots.starts_at. */
		startsAt: text('starts_at').notNull(),
		minutes: integer('minutes').notNull(),
		capacity: integer('capacity').notNull().default(1),
		createdAt: createdAt()
	},
	(table) => [
		index('appointment_slots_account_id_idx').on(table.accountId),
		index('appointment_slots_appointment_id_idx').on(table.appointmentId),
		uniqueIndex('appointment_slots_appointment_starts_unique').on(
			table.appointmentId,
			table.startsAt
		)
	]
);

/**
 * Active booking of an appointment slot. Only the hash of the guest's manage/cancel token is
 * stored; cancelling a booking deletes the row immediately so no guest PII lingers.
 */
export const appointmentBookings = sqliteTable(
	'appointment_bookings',
	{
		id: id(),
		accountId: accountId(),
		appointmentId: text('appointment_id')
			.notNull()
			.references(() => appointments.id, { onDelete: 'no action' }),
		slotId: text('slot_id').references(() => appointmentSlots.id, { onDelete: 'no action' }),
		/** Local time as YYYY-MM-DDTHH:MM. */
		startsAt: text('starts_at').notNull(),
		firstName: text('first_name').notNull(),
		lastName: text('last_name').notNull(),
		email: text('email'),
		phone: text('phone'),
		/** Optional unit or short note entered by the person booking (e.g. "2. OG links"). */
		note: text('note'),
		/** Hash of the personal manage/move/cancel link /termin/buchung/<token>. */
		tokenHash: text('token_hash'),
		createdAt: createdAt()
	},
	(table) => [
		index('appointment_bookings_account_id_idx').on(table.accountId),
		index('appointment_bookings_appointment_id_idx').on(table.appointmentId),
		index('appointment_bookings_slot_id_idx').on(table.slotId),
		uniqueIndex('appointment_bookings_token_unique')
			.on(table.tokenHash)
			.where(sql`${table.tokenHash} is not null`)
	]
);

/**
 * The verbs used in audit_log.action. The column is plain text so a feature can add a verb
 * without a schema change.
 */
export type AuditAction =
	| 'create'
	| 'update'
	| 'delete'
	| 'post'
	| 'approve'
	| 'correct'
	| 'import'
	| 'assign'
	| 'undo'
	| 'ignore'
	| 'upload'
	| 'invite'
	| 'reset'
	| 'export';

/** Who changed what, as one German sentence per change. */
export const auditLog = sqliteTable(
	'audit_log',
	{
		id: id(),
		accountId: accountId(),
		userId: text('user_id').references(() => users.id, { onDelete: 'no action' }),
		/**
		 * The name of the user who made the change, or their email address when they have no name,
		 * as it was then. It stays when the user is removed (user_id becomes null), so the log keeps
		 * saying who did what. Null for changes the app made by itself.
		 */
		actorName: text('actor_name'),
		at: createdAt(),
		entity: text('entity').notNull(),
		entityId: text('entity_id').notNull(),
		action: text('action').notNull(),
		summary: text('summary').notNull()
	},
	(table) => [
		index('audit_log_account_id_at_idx').on(table.accountId, table.at),
		index('audit_log_user_id_idx').on(table.userId),
		index('audit_log_account_entity_idx').on(table.accountId, table.entity, table.entityId)
	]
);

/** Effective-dated room cost allocation rules for an apartment with separate room leases. */
export const roomPlans = sqliteTable(
	'room_plans',
	{
		id: id(),
		accountId: accountId(),
		unitId: text('unit_id')
			.notNull()
			.references(() => units.id, { onDelete: 'no action' }),
		/** First day this allocation plan applies (ISO date). */
		validFrom: text('valid_from').notNull(),
		/** Agreed key for apportioning shared apartment space across rooms. */
		sharedKey: text('shared_key', { enum: roomKeys }).notNull(),
		/** Agreed default key for apportioning apartment operating costs across rooms. */
		costKey: text('cost_key', { enum: roomKeys }).notNull(),
		/** JSON map of room id to fixed contractual share in basis points (sum 10,000). */
		shares: text('shares', { mode: 'json' }).notNull().$type<Record<string, number>>(),
		/** Persons counted for each vacant room on person-day allocations. */
		vacancyPersons: integer('vacancy_persons').notNull()
	},
	(t) => [
		index('room_plans_account_idx').on(t.accountId),
		uniqueIndex('room_plans_unit_date').on(t.unitId, t.validFrom)
	]
);

/** Effective-dated contractual override for one room lease and cost category. */
export const roomAgreements = sqliteTable(
	'room_agreements',
	{
		id: id(),
		accountId: accountId(),
		leaseId: text('lease_id')
			.notNull()
			.references(() => leases.id, { onDelete: 'no action' }),
		categoryId: text('category_id')
			.notNull()
			.references(() => costCategories.id, { onDelete: 'no action' }),
		/** First day this contract-level agreement applies (ISO date). */
		validFrom: text('valid_from').notNull(),
		/** Allocation key override, or `plan` to follow the apartment's room plan. */
		costKey: text('cost_key', { enum: ['plan', ...roomKeys] }).notNull(),
		/** Fixed contractual percentage in basis points (0..10,000) when costKey is `fixed`. */
		share: integer('share'),
		/** Whether the category follows the lease model (`contract`), is flat-rate (`flat`), or prepaid (`prepayment`). */
		billing: text('billing', { enum: ['contract', 'flat', 'prepayment'] }).notNull()
	},
	(t) => [
		index('room_agreements_account_idx').on(t.accountId),
		index('room_agreements_category_idx').on(t.categoryId),
		uniqueIndex('room_agreements_lease_category_date').on(t.leaseId, t.categoryId, t.validFrom)
	]
);
