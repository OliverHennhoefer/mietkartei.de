// Every number in the film comes from mietkartei's own demo data (Einstellungen → Konto →
// Demodaten anlegen, app/src/lib/server/demo.ts) as the app showed it on 29.11.2026, the day the
// film was made. One portfolio, one story: the 2025 statement of Lindenstraße 12, the November
// bank statement, the rent arrears it leaves, and the years of figures behind it.

export const portfolio = {
	properties: ['Lindenstraße 12', 'Parkallee 8, Wohnung 14', 'Rosenheimer Straße 104, Wohnung 9'],
	units: 6,
	area: 318,
	leases: 11
};

/** Auswertung, Überblick 2026. */
export const overview2026 = {
	income: 53695.1,
	incomeTarget: 59244.14,
	expenses: 41359.04,
	surplus: 12336.06,
	rentPerSqm: 13.08,
	arrears: -5590.61,
	deposits: 14270.4
};

/** Auswertung, Verlauf nach Jahren (Einnahmen, Ausgaben, Überschuss). */
export const years = [
	{ year: 2018, income: 47398.0, expenses: 49267.31, surplus: -1869.31 },
	{ year: 2019, income: 50409.42, expenses: 51384.45, surplus: -975.03 },
	{ year: 2020, income: 53751.6, expenses: 50562.08, surplus: 3189.52 },
	{ year: 2021, income: 56415.78, expenses: 49491.4, surplus: 6924.38 },
	{ year: 2022, income: 57191.49, expenses: 53690.01, surplus: 3501.48 },
	{ year: 2023, income: 63341.71, expenses: 54428.09, surplus: 8913.62 },
	{ year: 2024, income: 66389.2, expenses: 57122.19, surplus: 9267.01 },
	{ year: 2025, income: 66181.84, expenses: 58334.34, surplus: 7847.5 },
	{ year: 2026, income: 53695.1, expenses: 41359.04, surplus: 12336.06 }
];

/** Betriebskostenabrechnung 2025 · Lindenstraße 12, 01.01.2025 – 31.12.2025 (365 Tage). */
export const statement = {
	title: 'Abrechnung 2025 · Lindenstraße 12',
	period: '01.01.2025 – 31.12.2025 (365 Tage)',
	total: 10193.53,
	allocable: 10097.53,
	vacancy: 0,
	co2Landlord: 153.13,
	receipts: [
		{ name: 'Grundsteuer 2025', category: 'Grundsteuer', amount: 724.0, key: 'area' },
		{ name: 'Frischwasser 2025', category: 'Wasserversorgung', amount: 613.6, key: 'persons' },
		{ name: 'Schmutz- und Niederschlagswasser 2025', category: 'Entwässerung', amount: 719.8, key: 'persons' },
		{ name: 'Müllabfuhr und Straßenreinigung 2025', category: 'Straßenreinigung und Müllbeseitigung', amount: 637.2, key: 'area' },
		{ name: 'Hausmeisterdienst 2025', category: 'Hauswart', amount: 849.6, key: 'area' },
		{ name: 'Erdgas 2025', category: 'Heizung', amount: 3084.6, key: 'heat' },
		{ name: 'Wohngebäudeversicherung 01.03.2025 – 28.02.2026', category: 'Sach- und Haftpflichtversicherung', amount: 1249.15, key: 'area' }
	],
	/** The nine receipts the film does not list one by one, so the rows add up to the total. */
	others: { count: 9, amount: 2315.58, note: 'Reinigung, Garten, Strom, Wartung und weitere', keys: ['area', 'heat'] as const },
	keys: {
		area: { label: 'Wohnfläche', detail: '196 m²' },
		persons: { label: 'Personen', detail: '2.555 Personentage' },
		heat: { label: 'Heizung 70/30', detail: 'Verbrauch und Fläche' }
	},
	leases: [
		{ unit: 'Wohnung 1. OG', tenant: 'Lena Berger', area: 76, persons: 4, costs: 4172.38, prepaid: 3540.0, result: 632.38 },
		{ unit: 'Wohnung EG links', tenant: 'Armin Schmidt', area: 62, persons: 2, costs: 3098.93, prepaid: 2820.0, result: 278.93 },
		{ unit: 'Wohnung EG rechts', tenant: 'Murat Yılmaz', area: 58, persons: 1, costs: 2673.09, prepaid: 2670.0, result: 3.09 }
	]
} as const;

export type KeyName = keyof typeof statement.keys;

/** Armin Schmidt's share, with the calculation the statement prints for every line. */
export const schmidt = {
	grundsteuer: { total: 724.0, way: '62 m² von 196 m² · 365 von 365 Tagen', share: 229.02 },
	water: { total: 613.6, way: '730 von 2.555 Personentagen', share: 175.31 },
	gas: {
		total: 3084.6,
		co2: 153.13,
		net: 2931.47,
		way: '70 % nach Verbrauch: 7.310 von 23.280 kWh · 30 % nach Fläche: 62 m² von 196 m²',
		share: 922.54
	},
	insurance: { total: 1249.15, way: '62 m² von 196 m² · 306 von 306 Tagen', share: 395.14 },
	costs: 3098.93,
	prepaid: 2820.0,
	result: 278.93
};

/** Bank → Umsätze, Mietkonto Berliner Sparkasse, early November 2026. */
export type Booking = {
	date: string;
	name: string;
	purpose: string;
	amount: number;
	/** 'rule': a confirmed rule booked it on import. 'suggestion': waits for one click. */
	how: 'rule' | 'suggestion';
	target: string;
	reason?: string;
};

export const bookings: Booking[] = [
	{ date: '02.11.2026', name: 'Havelland Hausverwaltung GmbH', purpose: 'Hausgeld 2026-11 Parkallee 8, Wohnung 14', amount: -415.0, how: 'rule', target: '4420 Hausgeld WEG' },
	{ date: '03.11.2026', name: 'Tomasz Nowak', purpose: 'Miete 2026-11 Parkallee 8 Whg 14', amount: 1045.0, how: 'rule', target: 'Wohnung 14 · Nowak' },
	{ date: '03.11.2026', name: 'Julia Weber', purpose: 'Miete 2026-11 Rosenheimer Str 104 WE 9', amount: 1174.0, how: 'rule', target: 'Wohnung 9 · Weber' },
	{ date: '03.11.2026', name: 'Armin Schmidt', purpose: 'Miete 2026-11 Lindenstr. 12 EG links', amount: 990.0, how: 'suggestion', target: 'Wohnung EG links · Schmidt', reason: 'gleiche IBAN wie früher' },
	{ date: '03.11.2026', name: 'Murat Yilmaz', purpose: 'Miete EG rechts', amount: 970.61, how: 'suggestion', target: 'Wohnung EG rechts · Yılmaz', reason: 'gleiche IBAN wie früher' },
	{ date: '15.11.2026', name: 'GASAG AG', purpose: 'Abschlag Erdgas Lindenstr. 12 2026-11', amount: -257.05, how: 'suggestion', target: 'Betriebskosten · Lindenstraße 12', reason: 'wie die letzte Ausgabe' }
];

/** Mietkonto Lena Berger, Wohnung 1. OG: 1.210,00 € a month, nothing since the August rent. */
export const berger = {
	tenant: 'Lena Berger',
	unit: 'Wohnung 1. OG · Lindenstraße 12',
	monthly: 1210.0,
	balance: -3630.0,
	since: 'September 2026',
	lastPayment: '04.08.2026',
	reminder: 'Mahnung 14.10. · Frist abgelaufen',
	months: ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov'],
	paidThrough: 8
};

/** Auswertung → Rendite und Cashflow, letzte 12 Monate (01.12.2025 – 29.11.2026). */
export const returns = {
	gross: 3.4,
	net: 2.6,
	equity: 4.9,
	cashflowMonthly: 789.34,
	waterfall: [
		{ label: 'Mieteingang', value: 59055.32 },
		{ label: 'Bewirtschaftung', value: -19997.83 },
		{ label: 'Zinsen', value: -7870.83 },
		{ label: 'Tilgung', value: -21714.55 },
		{ label: 'Cashflow', value: 9472.11 }
	]
};

/** Auswertung → Prognose, Dezember 2026 bis November 2027. */
export const forecast = { cashflow: 13127.8, settlements: 1192.68 };

/** Objekt → Steuer, Lindenstraße 12, 2025 (Vordruck 2025). */
export const tax = {
	property: 'Lindenstraße 12',
	year: 2025,
	lines: [
		{ line: 32, label: 'Summe der Einnahmen', value: 38941.72 },
		{ line: 83, label: 'Summe der Werbungskosten', value: 31959.94 },
		{ line: 85, label: 'Überschuss', value: 6981.78 }
	]
};

/** Aufgaben, Fristen, Mieterportal: what the demo shows on 29.11.2026. */
export const everyday = {
	damage: {
		title: 'Schaden: Rollladen im Wohnzimmer klemmt',
		text: 'Der Rollladen am großen Fenster lässt sich nur noch halb hochziehen, der Gurt hakt.',
		by: 'Gemeldet über das Mieterportal von Murat Yılmaz am 26.11.2026.',
		unit: 'Wohnung EG rechts · Lindenstraße 12'
	},
	meter: {
		title: 'Gemeldete Zählerstände prüfen: Armin Schmidt',
		text: '1 Zählerstand aus dem Mieterportal, Wohnung EG links · Lindenstraße 12'
	},
	deadlines: [
		{ month: 'NOV', day: '30', title: 'Kündigungsfrist Wohngebäudeversicherung', when: 'morgen' },
		{ month: 'DEZ', day: '1', title: 'Nächste Mietstaffel', when: 'in 2 Tagen' },
		{ month: 'DEZ', day: '31', title: 'Betriebskostenabrechnung 2025', when: 'in 32 Tagen' }
	]
};
