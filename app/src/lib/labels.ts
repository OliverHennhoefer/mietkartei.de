import type {
	ContraAccountKind,
	OtherBookingKind,
	AllocationKeyKind,
	AllocationKeyMeterKind,
	ApplicantStatus,
	BankTransactionStatus,
	BuildingUse,
	ComparisonSource,
	DepositTransactionKind,
	ExpenseCategory,
	Fuel,
	HandoverKind,
	HeatingCostModel,
	InsuranceKind,
	LeaseKind,
	LetterLanguage,
	MeterKind,
	OperatingCostModel,
	PropertyKind,
	RentChangeReason,
	RentChargeKind,
	RentModel,
	RoomCondition,
	StatementStatus,
	SubscriptionStatus,
	TaskCategory,
	TerminatedBy,
	UserRole,
	TaxReliefKind
} from './server/db/schema';
import type { CappingPercent } from './domain/comparative-rent';
import type { GermanState } from './working-days';

// German labels for the enums in the schema, so every page uses the same words.

export const applicantStatusLabels: Record<ApplicantStatus, string> = {
	new: 'Anfrage',
	viewing: 'Besichtigung',
	applied: 'Selbstauskunft',
	shortlisted: 'Engere Wahl',
	accepted: 'Zusage',
	rejected: 'Absage',
	withdrawn: 'Zurückgezogen'
};

export const leaseKindLabels: Record<LeaseKind, string> = {
	residential: 'Wohnraum',
	commercial: 'Gewerbe (ohne Umsatzsteuer)',
	parking: 'Stellplatz'
};

export const rentModelLabels: Record<RentModel, string> = {
	fixed: 'Feste Miete',
	graduated: 'Staffelmiete',
	indexed: 'Indexmiete'
};

export const operatingCostModelLabels: Record<OperatingCostModel, string> = {
	prepayment: 'Vorauszahlung (wird abgerechnet)',
	flat: 'Pauschale (wird nicht abgerechnet)',
	inclusive: 'In der Miete enthalten'
};

/** Label of the operating cost amount field, after the operating cost model. */
export const operatingCostValueLabels: Record<OperatingCostModel, string> = {
	prepayment: 'Betriebskostenvorauszahlung',
	flat: 'Betriebskostenpauschale',
	inclusive: 'Betriebskosten'
};

export const heatingCostModelLabels: Record<HeatingCostModel, string> = {
	prepayment: 'Vorauszahlung (wird abgerechnet)',
	flat: 'Pauschale (wird nicht abgerechnet)',
	tenant_contract: 'Mieter zahlt direkt an den Versorger (eigener Vertrag)'
};

/** Label of the heating cost amount field, after the heating cost model. */
export const heatingCostValueLabels: Record<HeatingCostModel, string> = {
	prepayment: 'Heizkostenvorauszahlung',
	flat: 'Heizkostenpauschale',
	tenant_contract: 'Heizkosten'
};

export const terminatedByLabels: Record<TerminatedBy, string> = {
	tenant: 'durch Mieter',
	landlord: 'durch Vermieter'
};

export const letterLanguageLabels: Record<LetterLanguage, string> = {
	de: 'Deutsch',
	en: 'Deutsch + Englisch'
};

export const propertyKindLabels: Record<PropertyKind, string> = {
	building: 'Gebäude (eigene Abrechnung)',
	condominium: 'Eigentumswohnung in einer WEG'
};

export const buildingUseLabels: Record<BuildingUse, string> = {
	residential: 'Wohngebäude',
	non_residential: 'Nichtwohngebäude'
};

export const cappingPercentLabels: Record<CappingPercent, string> = {
	20: '20 % (Regelfall)',
	15: '15 % (abgesenkt nach Landesverordnung)'
};

export const stateLabels: Record<GermanState, string> = {
	BW: 'Baden-Württemberg',
	BY: 'Bayern',
	BE: 'Berlin',
	BB: 'Brandenburg',
	HB: 'Bremen',
	HH: 'Hamburg',
	HE: 'Hessen',
	MV: 'Mecklenburg-Vorpommern',
	NI: 'Niedersachsen',
	NW: 'Nordrhein-Westfalen',
	RP: 'Rheinland-Pfalz',
	SL: 'Saarland',
	SN: 'Sachsen',
	ST: 'Sachsen-Anhalt',
	SH: 'Schleswig-Holstein',
	TH: 'Thüringen'
};

export const fuelLabels: Record<Fuel, string> = {
	gas: 'Erdgas',
	oil: 'Heizöl',
	lpg: 'Flüssiggas',
	district_heating: 'Fernwärme',
	other: 'Sonstiges'
};

/** § 35a EStG, as the Beleg form and the statement letter name it. */
export const taxReliefLabels: Record<TaxReliefKind, string> = {
	household_service: 'Haushaltsnahe Dienstleistung',
	craftsman: 'Handwerkerleistung'
};

/** The paragraph of § 35a EStG each kind falls under. */
export const taxReliefParagraphs: Record<TaxReliefKind, string> = {
	household_service: '§ 35a Abs. 2 EStG',
	craftsman: '§ 35a Abs. 3 EStG'
};

export const rentChangeReasonLabels: Record<RentChangeReason, string> = {
	initial: 'Vertragsbeginn',
	manual: 'Änderung',
	graduated: 'Staffel',
	indexed: 'Indexanpassung',
	statement: 'Anpassung nach Abrechnung',
	comparative: 'Vergleichsmiete (§ 558)'
};

export const comparisonSourceLabels: Record<ComparisonSource, string> = {
	rent_index: 'Mietspiegel',
	rent_database: 'Mietdatenbank',
	expert_opinion: 'Gutachten',
	comparable_flats: 'Drei Vergleichswohnungen'
};

export const depositTransactionKindLabels: Record<DepositTransactionKind, string> = {
	received: 'Erhalten',
	interest: 'Zinsen',
	returned: 'Zurückgezahlt',
	withheld: 'Einbehalten'
};

export const handoverKindLabels: Record<HandoverKind, string> = {
	move_in: 'Einzug',
	move_out: 'Auszug'
};

export const roomConditionLabels: Record<RoomCondition, string> = {
	good: 'In Ordnung',
	worn: 'Gebrauchsspuren',
	damaged: 'Mängel'
};

export const rentChargeKindLabels: Record<RentChargeKind, string> = {
	rent: 'Miete',
	statement_balance: 'Betriebskostenabrechnung',
	co2_reimbursement: 'CO₂-Erstattung',
	adjustment: 'Korrektur'
};

export const bankTransactionStatusLabels: Record<BankTransactionStatus, string> = {
	unmatched: 'Offen',
	matched: 'Zugeordnet',
	ignored: 'Ignoriert'
};

export const allocationKeyKindLabels: Record<AllocationKeyKind, string> = {
	area: 'nach Wohnfläche',
	persons: 'nach Personen',
	units: 'nach Einheiten',
	consumption: 'nach Verbrauch',
	mixed: 'Verbrauch und Fläche',
	custom: 'eigene Anteile',
	direct: 'Beträge je Einheit (z. B. vom Messdienst)'
};

export const meterKindLabels: Record<MeterKind, string> = {
	cold_water: 'Kaltwasser',
	hot_water: 'Warmwasser',
	heat: 'Wärme',
	gas: 'Gas',
	electricity: 'Strom'
};

/** Meter selections for consumption and mixed allocation keys (physical kinds plus total water). */
export const allocationKeyMeterKindLabels: Record<AllocationKeyMeterKind, string> = {
	water: 'Wasser gesamt (Kalt- und Warmwasser)',
	...meterKindLabels
};

export const statementStatusLabels: Record<StatementStatus, string> = {
	draft: 'Entwurf',
	approved: 'Freigegeben'
};

export const subscriptionStatusLabels: Record<SubscriptionStatus, string> = {
	none: 'Kein Abo',
	trialing: 'Testphase',
	active: 'Aktiv',
	past_due: 'Zahlung ausstehend',
	canceled: 'Gekündigt'
};

export const expenseCategoryLabels: Record<ExpenseCategory, string> = {
	operating_costs: 'Betriebskosten',
	association_fee: 'Hausgeld (WEG)',
	special_levy: 'Sonderumlage für Erhaltung (WEG)',
	special_levy_reserve: 'Sonderumlage in die Rücklage (WEG)',
	maintenance: 'Instandhaltung und Reparaturen',
	loan_payment: 'Darlehensrate (Zins und Tilgung)',
	loan_interest: 'Darlehenszinsen',
	loan_repayment: 'Tilgung',
	management: 'Verwaltung, Beratung und Gebühren',
	modernization: 'Modernisierung und Anschaffungen',
	other: 'Sonstiges'
};

/** One or two words per category, for tight spots such as the pills on /auswertung. */
export const expenseCategoryShortLabels: Record<ExpenseCategory, string> = {
	operating_costs: 'Betriebskosten',
	association_fee: 'Hausgeld',
	special_levy: 'Sonderumlage',
	special_levy_reserve: 'Rücklage',
	maintenance: 'Instandhaltung',
	loan_payment: 'Darlehensrate',
	loan_interest: 'Zinsen',
	loan_repayment: 'Tilgung',
	management: 'Verwaltung',
	modernization: 'Modernisierung',
	other: 'Sonstiges'
};

/** What a Gegenkonto books to, for its form and the list on /bank/buchungskonten. */
export const contraAccountKindLabels: Record<ContraAccountKind, string> = {
	rent: 'Mieteinnahmen (Kaltmiete)',
	operating_costs: 'Nebenkosten-Vorauszahlungen',
	statement_balance: 'Nebenkosten Vorjahr (Nachzahlung oder Guthaben)',
	deposit: 'Kaution',
	expense: 'Ausgabe',
	capital_income: 'Kapitalerträge (z. B. Zinsen)',
	private: 'Privatentnahme oder Privateinlage',
	other_income: 'Sonstige Einnahme'
};

/** The short form, for the list of Gegenkonten and a booked transaction. */
export const contraAccountKindShortLabels: Record<ContraAccountKind, string> = {
	rent: 'Miete',
	operating_costs: 'Nebenkosten',
	statement_balance: 'Nebenkosten Vorjahr',
	deposit: 'Kaution',
	expense: 'Ausgabe',
	capital_income: 'Kapitalertrag',
	private: 'Privat',
	other_income: 'Sonstige Einnahme'
};

export const otherBookingKindLabels: Record<OtherBookingKind, string> = {
	capital_income: 'Kapitalertrag (z. B. Zinsen)',
	private: 'Privatentnahme oder Privateinlage',
	other_income: 'Sonstige Einnahme'
};

export const insuranceKindLabels: Record<InsuranceKind, string> = {
	building: 'Wohngebäudeversicherung',
	liability: 'Haus- und Grundbesitzerhaftpflicht',
	glass: 'Glasversicherung',
	oil_tank: 'Gewässerschadenhaftpflicht',
	rent_loss: 'Mietausfallversicherung',
	legal: 'Vermieterrechtsschutz',
	other: 'Sonstige Versicherung'
};

export const taskCategoryLabels: Record<TaskCategory, string> = {
	repair: 'Reparatur',
	maintenance: 'Wartung',
	inspection: 'Prüfung',
	insurance: 'Versicherung',
	other: 'Sonstiges'
};

export const userRoleLabels: Record<UserRole, string> = {
	owner: 'Vermieter',
	manager: 'Mitverwalter',
	viewer: 'Lesezugriff'
};

/** The role in a sentence: „… arbeitet als Mitverwalter mit“, „… ist jetzt mit Lesezugriff dabei“. */
export const userRolePhrases: Record<UserRole, string> = {
	owner: 'als Vermieter',
	manager: 'als Mitverwalter',
	viewer: 'mit Lesezugriff'
};

/** The verbs of the audit log (AuditAction in schema.ts), for /einstellungen/protokoll. */
export const auditActionLabels: Record<string, string> = {
	create: 'Angelegt',
	update: 'Geändert',
	delete: 'Gelöscht',
	approve: 'Freigegeben',
	correct: 'Korrigiert',
	import: 'Importiert',
	invite: 'Eingeladen',
	post: 'Gebucht',
	assign: 'Zugeordnet',
	undo: 'Rückgängig gemacht',
	ignore: 'Ignoriert',
	upload: 'Hochgeladen',
	reset: 'Zurückgesetzt',
	export: 'Exportiert'
};

/** The entities of the audit log, as the features name them, for /einstellungen/protokoll. */
export const auditEntityLabels: Record<string, string> = {
	account: 'Konto',
	user: 'Zugang',
	invitation: 'Einladung',
	api_key: 'API-Schlüssel',
	property: 'Objekt',
	unit: 'Einheit',
	tenant: 'Mieter',
	lease: 'Mietvertrag',
	bankAccount: 'Bankverbindung',
	bankImport: 'Bankimport',
	bankTransaction: 'Umsatz',
	matchingRule: 'Zuordnungsregel',
	contraAccount: 'Gegenkonto',
	cost_category: 'Kostenart',
	allocation_key: 'Umlageschlüssel',
	billing_circle: 'Abrechnungskreis',
	cost_item: 'Beleg',
	meter: 'Zähler',
	insurance_policy: 'Versicherung',
	equipment: 'Gerät',
	association_key: 'WEG-Schlüssel',
	association_statement: 'Hausgeldabrechnung',
	tax_year: 'Steuerjahr',
	tax_self_use: 'Eigennutzung',
	co_owner: 'Eigentümerprofil',
	senderProfile: 'Absender',
	calendar_feed: 'Kalender-Link',
	inbound_email_inbox: 'E-Mail-Eingang',
	notification_channel: 'Benachrichtigung',
	meter_reading: 'Zählerstand',
	statement: 'Betriebskostenabrechnung',
	document: 'Dokument',
	letter_template: 'Briefvorlage',
	task: 'Aufgabe',
	serviceProvider: 'Dienstleister',
	letting: 'Neuvermietung',
	applicant: 'Mietinteressent',
	appointment: 'Terminvergabe',
	appointment_booking: 'Terminbuchung',
	tenant_portal: 'Mieterportal',
	tenant_meter_report: 'Gemeldeter Zählerstand',
	statement_inquiry: 'Anliegen zur Abrechnung',
	expense: 'Ausgabe',
	import: 'Datenübernahme'
};
