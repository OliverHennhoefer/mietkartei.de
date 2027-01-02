import type { IsoDate } from '../dates';
import type { GermanState } from '../working-days';
import type { CappingPercent } from './comparative-rent';

// Curated lookup of lowered 15 % Kappungsgrenzenverordnungen (§ 558 Abs. 3 Satz 2 und 3 BGB)
// keyed by the official 8-digit Amtlicher Gemeindeschlüssel (AGS) used in municipalities-data.ts.
// State ordinances expire, are amended, or are replaced regularly; this dataset covers the
// city-states and major tightened municipalities as of December 2026 and never replaces checking
// the currently valid Landesverordnung before sending a rent increase demand.

export const CAPPING_LIMIT_DATA_DATE = '2026-12';

export const CAPPING_LIMIT_DISCLAIMER =
	'Landesverordnungen können auslaufen, verlängert oder geändert werden (Stand Dezember 2026). Prüfe vor jedem Mieterhöhungsverlangen die aktuell gültige Verordnung deines Bundeslandes.';

export type CappingCoverage = 'complete' | 'partial' | 'none';

export type CappingLimitEntry = {
	percent: CappingPercent;
	/** Short name and citation of the governing state ordinance. */
	ordinance: string;
	/** Last day the ordinance applies (ISO date), or null if unspecified. */
	validUntil: IsoDate | null;
	/** Auditable note describing scope, transition dates, or caveats. */
	note: string;
};

export type CappingLimitLookup = Omit<CappingLimitEntry, 'percent'> & {
	/** Suggested cap percentage, or null when the state only has a partial curated list. */
	percent: CappingPercent | null;
	/** Completeness of the curated ordinance list for this state. */
	coverage: CappingCoverage;
	/** True when `asOf` is strictly after `validUntil` and the default 20 % applies pending renewal. */
	expired: boolean;
	/** Always included so UI and API consumers surface the legal verification disclaimer. */
	disclaimer: string;
};

function entries(
	keys: readonly string[],
	entry: Omit<CappingLimitEntry, 'percent'>
): Record<string, CappingLimitEntry> {
	return Object.fromEntries(keys.map((key) => [key, { percent: 15 as const, ...entry }]));
}

/**
 * Curated German municipalities with a lowered 15 % Kappungsgrenze (§ 558 Abs. 3 BGB), indexed by
 * 8-digit Amtlicher Gemeindeschlüssel (AGS). Verified against state ordinance publications and the
 * Deutscher Mieterbund list (Stand 11–12/2026).
 */
export const loweredCappingLimits: Readonly<Record<string, CappingLimitEntry>> = {
	// Berlin — entire city-state
	...entries(['11000000'], {
		ordinance: 'Berliner Kappungsgrenzen-Verordnung 2023',
		validUntil: '2028-05-10',
		note: 'Gilt im gesamten Stadtgebiet Berlin.'
	}),

	// Hamburg — entire city-state
	...entries(['02000000'], {
		ordinance: 'Hamburger Kappungsgrenzenverordnung 2023',
		validUntil: '2028-08-31',
		note: 'Gilt im gesamten Stadtgebiet Hamburg.'
	}),

	// Bremen — city of Bremen only (Bremerhaven stays at 20 %)
	...entries(['04011000'], {
		ordinance: 'Bremer Kappungsgrenzen-Verordnung vom 06.08.2024',
		validUntil: '2029-08-31',
		note: 'Gilt in der Stadtgemeinde Bremen; Bremerhaven ist ausgenommen (20 %).'
	}),

	// Bavaria — MiSchuV BY (284 municipalities since 01.01.2026; major cities and Munich belt)
	...entries(
		[
			'09162000', // München
			'09564000', // Nürnberg
			'09761000', // Augsburg
			'09362000', // Regensburg
			'09663000', // Würzburg
			'09161000', // Ingolstadt
			'09563000', // Fürth
			'09562000', // Erlangen
			'09461000', // Bamberg
			'09462000', // Bayreuth
			'09163000', // Rosenheim
			'09261000', // Landshut
			'09178124', // Freising
			'09174115', // Dachau
			'09188139', // Starnberg
			'09180117', // Garmisch-Partenkirchen
			'09763000', // Kempten (Allgäu)
			'09661000', // Aschaffenburg
			'09775135', // Neu-Ulm
			'09179121', // Fürstenfeldbruck
			'09179123', // Germering
			'09177117', // Erding
			'09184148', // Unterhaching
			'09184136', // Ottobrunn
			'09184123', // Haar
			'09184119', // Garching b. München
			'09184149', // Unterschleißheim
			'09179142', // Olching
			'09179145' // Puchheim
		],
		{
			ordinance: 'Bayerische Mieterschutzverordnung (MiSchuV BY, ab 01.01.2026)',
			validUntil: '2029-12-31',
			note: 'Auswahl aus 284 ausgewiesenen Städten und Gemeinden in Bayern.'
		}
	),

	// Baden-Württemberg — KappVO BW vom 10.11.2026 (GBl. 2026 Nr. 96), 133 municipalities from 01.01.2027
	...entries(
		[
			'08111000', // Stuttgart
			'08212000', // Karlsruhe
			'08311000', // Freiburg im Breisgau
			'08221000', // Heidelberg
			'08421000', // Ulm
			'08121000', // Heilbronn
			'08231000', // Pforzheim
			'08415061', // Reutlingen
			'08116019', // Esslingen am Neckar
			'08118048', // Ludwigsburg
			'08416041', // Tübingen
			'08115003', // Böblingen
			'08115045', // Sindelfingen
			'08119020', // Fellbach
			'08317096', // Offenburg
			'08336050', // Lörrach
			'08117026', // Göppingen
			'08115028', // Leonberg
			'08116077', // Filderstadt
			'08116033', // Kirchheim unter Teck
			'08116080', // Ostfildern
			'08118046', // Kornwestheim
			'08317065', // Lahr/Schwarzwald
			'08435016', // Friedrichshafen
			'08336091' // Weil am Rhein
		],
		{
			ordinance: 'Kappungsgrenzenverordnung Baden-Württemberg (KappVO BW, GBl. 2026 Nr. 96)',
			validUntil: '2029-12-31',
			note: 'Auswahl aus 133 Städten und Gemeinden in Baden-Württemberg (Neufassung ab 01.01.2027).'
		}
	),
	...entries(
		[
			'08222000', // Mannheim (added effective 01.01.2027)
			'08335043' // Konstanz (added effective 01.01.2027)
		],
		{
			ordinance: 'Kappungsgrenzenverordnung Baden-Württemberg (KappVO BW, GBl. 2026 Nr. 96)',
			validUntil: '2029-12-31',
			note: 'Durch die Neufassung vom 10.11.2026 ab 01.01.2027 neu in die 15-%-Gebietskulisse aufgenommen.'
		}
	),

	// North Rhine-Westphalia — MietSchVO NRW (57 municipalities since 01.03.2025)
	...entries(
		[
			'05315000', // Köln
			'05111000', // Düsseldorf
			'05913000', // Dortmund
			'05711000', // Bielefeld
			'05314000', // Bonn
			'05515000', // Münster
			'05334002', // Aachen
			'05114000', // Krefeld
			'05316000', // Leverkusen
			'05774032', // Paderborn
			'05162024', // Neuss
			'05378004', // Bergisch Gladbach
			'05362012', // Brühl
			'05362028', // Hürth
			'05362024', // Frechen
			'05362036', // Pulheim
			'05382012', // Bornheim
			'05382056', // Sankt Augustin
			'05382060', // Siegburg
			'05382068', // Troisdorf
			'05382024', // Königswinter
			'05378028', // Rösrath
			'05158028', // Ratingen
			'05162022', // Meerbusch
			'05158026', // Monheim am Rhein
			'05158020', // Langenfeld (Rheinland)
			'05158016', // Hilden
			'05158004', // Erkrath
			'05362040', // Wesseling
			'05382044', // Niederkassel
			'05382004', // Alfter
			'05382032', // Meckenheim
			'05382048', // Rheinbach
			'05162004' // Dormagen
		],
		{
			ordinance: 'Mieterschutzverordnung NRW (MietSchVO NRW, ab 01.03.2025)',
			validUntil: '2030-02-28',
			note: 'Auswahl aus 57 ausgewiesenen Kommunen in Nordrhein-Westfalen.'
		}
	),

	// Hesse — Hessische Mieterschutzverordnung vom 17.11.2026 (GVBl. 2026 Nr. 78), 71 municipalities
	...entries(
		[
			'06412000', // Frankfurt am Main
			'06414000', // Wiesbaden
			'06411000', // Darmstadt
			'06413000', // Offenbach am Main
			'06435014', // Hanau
			'06531005', // Gießen
			'06534014', // Marburg
			'06433012', // Rüsselsheim am Main
			'06434001', // Bad Homburg v. d. Höhe
			'06434008', // Oberursel (Taunus)
			'06436003', // Eschborn
			'06440003', // Bad Vilbel
			'06438002', // Dreieich
			'06438006', // Langen (Hessen)
			'06438009', // Neu-Isenburg
			'06436007', // Hofheim am Taunus
			'06436008', // Kelkheim (Taunus)
			'06434006', // Kronberg im Taunus
			'06434005', // Königstein im Taunus
			'06433010', // Raunheim
			'06436005', // Hattersheim am Main
			'06436009', // Kriftel
			'06436011', // Schwalbach am Taunus
			'06434010', // Steinbach (Taunus)
			'06434002', // Friedrichsdorf
			'06438001', // Dietzenbach
			'06432023', // Weiterstadt
			'06432008', // Griesheim
			'06439003' // Eltville am Rhein
		],
		{
			ordinance: 'Hessische Mieterschutzverordnung vom 17.11.2026 (GVBl. 2026 Nr. 78)',
			validUntil: '2031-11-19',
			note: 'Auswahl aus 71 ausgewiesenen Gemeinden in Hessen (Neufassung seit 20.11.2026; z. B. Maintal, Mörfelden-Walldorf, Pfungstadt und Viernheim sind nicht mehr enthalten).'
		}
	),

	// Lower Saxony — Niedersächsische Mieterschutzverordnung (57 municipalities since 01.01.2025)
	...entries(
		[
			'03241001', // Hannover
			'03101000', // Braunschweig
			'03403000', // Oldenburg (Oldb)
			'03404000', // Osnabrück
			'03103000', // Wolfsburg
			'03159016', // Göttingen
			'03355022', // Lüneburg
			'03241010', // Langenhagen
			'03241009', // Laatzen
			'03359010', // Buxtehude
			'03353005', // Buchholz in der Nordheide
			'03457002', // Borkum
			'03452020', // Norderney
			'03452013', // Juist
			'03452002', // Baltrum
			'03462007', // Langeoog
			'03462014', // Spiekeroog
			'03455021' // Wangerooge
		],
		{
			ordinance: 'Niedersächsische Mieterschutzverordnung (ab 01.01.2025)',
			validUntil: '2029-12-31',
			note: 'Auswahl aus 57 ausgewiesenen Kommunen in Niedersachsen.'
		}
	),

	// Schleswig-Holstein — Kappungsgrenzenverordnung (62 municipalities since 01.05.2024; no Mietpreisbremse)
	...entries(
		[
			'01002000', // Kiel
			'01003000', // Lübeck
			'01001000', // Flensburg
			'01060063', // Norderstedt
			'01056015', // Elmshorn
			'01056039', // Pinneberg
			'01062001', // Ahrensburg
			'01062060', // Reinbek
			'01056050', // Wedel
			'01054168', // Sylt
			'01062018', // Glinde
			'01062009', // Barsbüttel
			'01053129', // Wentorf bei Hamburg
			'01056041', // Quickborn
			'01060039', // Henstedt-Ulzburg
			'01060044', // Kaltenkirchen
			'01055042', // Timmendorfer Strand
			'01055044' // Scharbeutz
		],
		{
			ordinance: 'Kappungsgrenzenverordnung Schleswig-Holstein (ab 01.05.2024)',
			validUntil: '2029-04-30',
			note: 'Auswahl aus 62 Städten und Gemeinden in Schleswig-Holstein (unabhängig von einer Mietpreisbremse).'
		}
	),

	// Brandenburg — Kappungsgrenzenverordnung (36 municipalities since 01.01.2026)
	...entries(
		[
			'12054000', // Potsdam
			'12065256', // Oranienburg
			'12060020', // Bernau bei Berlin
			'12061260', // Königs Wusterhausen
			'12063080', // Falkensee
			'12069304', // Kleinmachnow
			'12069616', // Teltow
			'12069604', // Stahnsdorf
			'12072017', // Blankenfelde-Mahlow
			'12061433', // Schönefeld
			'12060181', // Panketal
			'12067124', // Erkner
			'12064472', // Strausberg
			'12063036', // Brieselang
			'12069656', // Werder (Havel)
			'12069454', // Nuthetal
			'12072240', // Ludwigsfelde
			'12061572', // Zeuthen
			'12061112', // Eichwalde
			'12061444', // Schulzendorf
			'12061540', // Wildau
			'12064136', // Fredersdorf-Vogelsdorf
			'12067544', // Woltersdorf
			'12065096', // Glienicke/Nordbahn
			'12065225', // Mühlenbecker Land
			'12065036', // Birkenwerder
			'12065180' // Leegebruch
		],
		{
			ordinance: 'Brandenburgische Kappungsgrenzenverordnung (ab 01.01.2026)',
			validUntil: '2030-12-31',
			note: 'Auswahl aus 36 ausgewiesenen Gemeinden im Berliner Umland.'
		}
	),

	// Saxony — Dresden and Leipzig
	...entries(
		[
			'14612000', // Dresden
			'14713000' // Leipzig
		],
		{
			ordinance:
				'Sächsische Kappungsgrenzen-Verordnung vom 10.06.2025 (SächsGVBl. 2025 Nr. 8, S. 230)',
			validUntil: '2027-06-30',
			note: 'Gilt in Dresden und Leipzig; im übrigen Sachsen gelten 20 %.'
		}
	),

	// Thuringia — Erfurt and Jena
	...entries(
		[
			'16051000', // Erfurt
			'16053000' // Jena
		],
		{
			ordinance: 'Thüringer Kappungsgrenzen-Verordnung (GVBl. Nr. 13/2024)',
			validUntil: '2029-09-30',
			note: 'Gilt in Erfurt und Jena; im übrigen Thüringen gelten 20 %.'
		}
	),

	// Mecklenburg-Vorpommern — Rostock, Greifswald, and coastal ordinance
	...entries(
		[
			'13003000', // Rostock
			'13075039' // Greifswald
		],
		{
			ordinance: 'Kappungsgrenzenlandesverordnung Mecklenburg-Vorpommern',
			validUntil: '2028-09-30',
			note: 'Gilt in Rostock und Greifswald.'
		}
	),
	...entries(
		[
			'13073011', // Binz
			'13075049' // Heringsdorf
		],
		{
			ordinance: 'Mietenbegrenzungs- und Kappungsgrenzenlandesverordnung Küste MV',
			validUntil: '2031-03-18',
			note: 'Auswahl ausgewiesener Küstenorte in Mecklenburg-Vorpommern; prüfe den aktuellen Stand im Gesetzblatt MV.'
		}
	),

	// Rhineland-Palatinate — Mainz, Ludwigshafen, Landau, Speyer (Trier is excluded since 2024)
	...entries(
		[
			'07315000', // Mainz
			'07314000', // Ludwigshafen am Rhein
			'07313000', // Landau in der Pfalz
			'07318000' // Speyer
		],
		{
			ordinance: 'Kappungsgrenzenverordnung Rheinland-Pfalz vom 13.09.2024 (GVBl. 2024, 331)',
			validUntil: '2029-09-30',
			note: 'Gilt u. a. in Mainz, Ludwigshafen, Landau, Speyer und im Rhein-Pfalz-Kreis (Trier ist nicht mehr enthalten).'
		}
	)
};

/**
 * Completeness of the curated 15 % ordinance dataset per Bundesland:
 * - `complete`: all affected municipalities (or none statewide) are covered.
 * - `partial`: only a curated subset of 15 % municipalities is stored; unlisted ones return `percent: null`.
 */
export const cappingCoverageByState: Readonly<Record<GermanState, CappingCoverage>> = {
	BE: 'complete',
	HH: 'complete',
	HB: 'complete',
	SN: 'complete',
	TH: 'complete',
	SL: 'complete',
	ST: 'complete',
	BY: 'partial',
	BW: 'partial',
	NW: 'partial',
	HE: 'partial',
	NI: 'partial',
	SH: 'partial',
	BB: 'partial',
	MV: 'partial',
	RP: 'partial'
};

const statesWithoutLoweredOrdinance = new Set<GermanState>(['SL', 'ST']);

/**
 * Looks up the suggested Kappungsgrenze (§ 558 Abs. 3 BGB) for an 8-digit Amtlicher
 * Gemeindeschlüssel. Returns `percent: 20` only when coverage for the state is complete (or when an
 * ordinance has expired pending renewal); returns `percent: null` for unlisted municipalities in
 * states with partial coverage so landlords are never steered toward 20 % erroneously.
 */
export function lookupCappingLimit(
	municipalityKey: string | null | undefined,
	state: GermanState | null = null,
	asOf?: IsoDate
): CappingLimitLookup {
	const key = municipalityKey?.trim() ?? '';
	const coverage: CappingCoverage = state ? cappingCoverageByState[state] : 'partial';
	const entry = key ? loweredCappingLimits[key] : undefined;
	if (entry) {
		if (asOf && entry.validUntil && asOf > entry.validUntil) {
			return {
				percent: 20,
				coverage,
				ordinance: `${entry.ordinance} (abgelaufen)`,
				validUntil: entry.validUntil,
				note: `Die hinterlegte Verordnung galt bis ${entry.validUntil.split('-').reverse().join('.')}. Prüfe, ob sie verlängert oder neu erlassen wurde.`,
				expired: true,
				disclaimer: CAPPING_LIMIT_DISCLAIMER
			};
		}
		return {
			...entry,
			coverage,
			expired: false,
			disclaimer: CAPPING_LIMIT_DISCLAIMER
		};
	}

	if (state && statesWithoutLoweredOrdinance.has(state)) {
		return {
			percent: 20,
			coverage: 'complete',
			ordinance: 'Gesetzlicher Regelfall (§ 558 Abs. 3 Satz 1 BGB)',
			validUntil: null,
			note: 'Für dieses Bundesland ist derzeit keine abgesenkte Kappungsgrenzenverordnung hinterlegt; landesweit gelten 20 %.',
			expired: false,
			disclaimer: CAPPING_LIMIT_DISCLAIMER
		};
	}

	if (state === 'HB' && key === '04012000') {
		return {
			percent: 20,
			coverage: 'complete',
			ordinance: 'Gesetzlicher Regelfall (§ 558 Abs. 3 Satz 1 BGB)',
			validUntil: null,
			note: 'Die Bremer Kappungsgrenzen-Verordnung gilt nur für die Stadtgemeinde Bremen; Bremerhaven ist ausgenommen.',
			expired: false,
			disclaimer: CAPPING_LIMIT_DISCLAIMER
		};
	}

	if (coverage === 'complete') {
		return {
			percent: 20,
			coverage: 'complete',
			ordinance: 'Gesetzlicher Regelfall (§ 558 Abs. 3 Satz 1 BGB)',
			validUntil: null,
			note: 'Diese Gemeinde ist nicht in der hinterlegten Kappungsgrenzenverordnung aufgeführt; prüfe bei Bedarf den aktuellen Stand.',
			expired: false,
			disclaimer: CAPPING_LIMIT_DISCLAIMER
		};
	}

	return {
		percent: null,
		coverage,
		ordinance: 'Nicht in hinterlegter Auswahl',
		validUntil: null,
		note: 'Für dieses Bundesland ist nur eine Auswahl von 15-%-Gemeinden hinterlegt. Ob hier 15 % oder 20 % gelten, muss in der aktuellen Landesverordnung geprüft werden.',
		expired: false,
		disclaimer: CAPPING_LIMIT_DISCLAIMER
	};
}
