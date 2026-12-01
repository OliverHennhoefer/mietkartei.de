import type { ChapterProps } from './Chapter';
import { ChatCard, PdfPages, Phone } from './overlays';
import { around, centre, focus, overview, target as t } from './stage';

// The fifteen chapters of the feature film, in the order of the README's feature list and of
// scripts/capture-screens.mjs. Frames are counted from the start of each chapter, at 60 fps.
// Every claim follows the README and the screens themselves; the figures are the demo data.

export type ChapterSpec = Omit<ChapterProps, 'index' | 'total'> & { name: string; duration: number };

export const chapters: ChapterSpec[] = [
	{
		name: 'Aufgaben und Fristen',
		duration: 600,
		title: ['Aufgaben', 'und Fristen'],
		body: 'Was zu tun ist, steht oben: von mietkartei erkannt oder selbst angelegt.',
		points: [
			{ at: 110, text: 'Rückstände, offene Umsätze und Meldungen der Mieter' },
			{ at: 360, text: 'Fristen von der Abrechnung bis zur Versicherung' },
			{ at: 470, text: 'Auch im eigenen Kalender' }
		],
		shots: [
			{ at: 0, screen: 'aufgaben', camera: overview('aufgaben') },
			{ at: 70, screen: 'aufgaben', camera: focus('aufgaben', around(t('aufgaben', 'frist'), t('aufgaben', 'bank')), { min: 1180 }) },
			{ at: 230, screen: 'aufgaben', camera: overview('aufgaben') },
			{ at: 320, screen: 'fristen', camera: overview('fristen') },
			{ at: 420, screen: 'fristen', camera: focus('fristen', around(t('fristen', 'erhoehung'), t('fristen', 'versicherung')), { min: 1180 }) }
		],
		spots: [
			{ at: 110, until: 240, screen: 'aufgaben', box: around(t('aufgaben', 'zaehler'), t('aufgaben', 'bank')) },
			{ at: 360, until: 450, screen: 'fristen', box: t('fristen', 'abrechnung') },
			{ at: 480, until: 590, screen: 'fristen', box: t('fristen', 'versicherung') }
		],
		pointer: { from: 240, until: 340, path: [{ at: 310, screen: 'aufgaben', point: centre('aufgaben', 'fristen') }] }
	},
	{
		name: 'Objekte und Einheiten',
		duration: 540,
		title: ['Objekte', 'und Einheiten'],
		body: 'Häuser und Eigentumswohnungen mit ihren Einheiten, Flächen, Zählern, Versicherungen und Lage.',
		points: [
			{ at: 100, text: 'Jede Einheit mit Fläche und Mieter' },
			{ at: 300, text: 'Zähler und Abrechnungskreise' }
		],
		shots: [
			{ at: 0, screen: 'objekt', camera: overview('objekt') },
			{ at: 80, screen: 'objekt', camera: focus('objekt', around(t('objekt', 'tabs'), t('objekt', 'einheiten')), { min: 1100 }) },
			{ at: 270, screen: 'zaehler', camera: focus('zaehler', around(t('objekt', 'tabs'), t('zaehler', 'zaehler')), { min: 1100 }) }
		],
		spots: [
			{ at: 100, until: 200, screen: 'objekt', box: t('objekt', 'einheiten') },
			{ at: 310, until: 420, screen: 'zaehler', box: t('zaehler', 'zaehler') },
			{ at: 420, until: 530, screen: 'zaehler', box: t('zaehler', 'stand'), marker: true }
		],
		pointer: { from: 190, until: 290, path: [{ at: 262, screen: 'objekt', point: centre('objekt', 'zaehlerTab') }] }
	},
	{
		name: 'Mietverträge und Kaution',
		duration: 600,
		title: ['Mietverträge', 'und Kaution'],
		body: 'Jeder Vertrag an einem Ort: Laufzeit, Miete, Personen, Übergabe und die Kaution samt Zinsen.',
		points: [
			{ at: 100, text: 'Vertragsdaten und aktuelle Miete' },
			{ at: 360, text: 'Kaution mit Zinsen bis heute' }
		],
		shots: [
			{ at: 0, screen: 'vertrag', camera: overview('vertrag') },
			{ at: 80, screen: 'vertrag', camera: focus('vertrag', t('vertrag', 'vertrag'), { min: 980 }) },
			{ at: 180, screen: 'vertrag', camera: focus('vertrag', t('vertrag', 'miete'), { min: 980 }), move: 60 },
			{ at: 262, screen: 'vertrag', camera: overview('vertrag'), move: 50 },
			{ at: 330, screen: 'kaution', camera: overview('kaution') },
			{ at: 400, screen: 'kaution', camera: focus('kaution', around(t('kaution', 'kacheln'), t('kaution', 'zinsen')), { min: 1120 }) }
		],
		spots: [
			{ at: 100, until: 190, screen: 'vertrag', box: t('vertrag', 'vertrag') },
			{ at: 236, until: 268, screen: 'vertrag', box: t('vertrag', 'miete') },
			{ at: 420, until: 590, screen: 'kaution', box: t('kaution', 'bestand') }
		],
		pointer: { from: 270, until: 350, path: [{ at: 322, screen: 'vertrag', point: centre('vertrag', 'kautionTab') }] }
	},
	{
		name: 'Index- und Staffelmiete',
		duration: 480,
		title: ['Index- und', 'Staffelmiete'],
		body: 'Erhöhungstermine und neue Miete nach dem Verbraucherpreisindex, automatisch berechnet.',
		points: [
			{ at: 100, text: 'Jede Änderung mit Datum und Grund' },
			{ at: 230, text: 'Indexanpassung mit dem Indexstand' }
		],
		shots: [
			{ at: 0, screen: 'miethoehe', camera: overview('miethoehe') },
			{ at: 70, screen: 'miethoehe', camera: focus('miethoehe', t('miethoehe', 'tabelle'), { min: 1160 }) }
		],
		spots: [
			{ at: 100, until: 220, screen: 'miethoehe', box: t('miethoehe', 'tabelle') },
			{ at: 230, until: 340, screen: 'miethoehe', box: t('miethoehe', 'index2023') },
			{ at: 340, until: 470, screen: 'miethoehe', box: t('miethoehe', 'index2026') }
		]
	},
	{
		name: 'Neuvermietung',
		duration: 570,
		title: ['Neuvermietung'],
		body: 'Interessenten sammeln, Selbstauskunft einholen, Bewerber vergleichen. Mieter und Mietvertrag entstehen mit einem Klick.',
		points: [
			{ at: 100, text: 'Selbstauskunft per Link oder PDF' },
			{ at: 250, text: 'Mietbelastung und Nachweise im Vergleich' },
			{ at: 410, text: 'Zusage für die passende Bewerberin' }
		],
		shots: [
			{ at: 0, screen: 'vermietung', camera: overview('vermietung') },
			{ at: 70, screen: 'vermietung', camera: focus('vermietung', around(t('vermietung', 'eckdaten'), t('vermietung', 'selbstauskunft')), { min: 1100 }) },
			{ at: 220, screen: 'vermietung', camera: focus('vermietung', t('vermietung', 'tabelle'), { min: 1160, top: true }), move: 70 }
		],
		spots: [
			{ at: 100, until: 220, screen: 'vermietung', box: t('vermietung', 'selbstauskunft') },
			{
				at: 260,
				until: 400,
				screen: 'vermietung',
				box: { ...t('vermietung', 'belastung'), height: t('vermietung', 'tabelle').height }
			},
			{ at: 410, until: 560, screen: 'vermietung', box: t('vermietung', 'krueger') }
		]
	},
	{
		name: 'Bankimport mit Regeln',
		duration: 660,
		title: ['Bankimport', 'mit Regeln'],
		body: 'Kontoauszüge gängiger Banken als CSV laden. Bekannte Zahler werden vorgeschlagen, bestätigte Regeln buchen von selbst.',
		points: [
			{ at: 140, text: 'Vorschlag: gleiche IBAN wie früher' },
			{ at: 300, text: 'Mit einem Klick zugeordnet' },
			{ at: 460, text: 'Regeln für wiederkehrende Umsätze' }
		],
		shots: [
			{ at: 0, screen: 'bank', camera: overview('bank') },
			{ at: 70, screen: 'bank', camera: focus('bank', t('bank', 'schmidt'), { min: 1180 }), move: 80 },
			{ at: 300, screen: 'bank-zugeordnet', camera: focus('bank-zugeordnet', t('bank', 'schmidt'), { min: 1180 }) },
			{ at: 330, screen: 'bank-zugeordnet', camera: overview('bank-zugeordnet'), move: 60 },
			{ at: 440, screen: 'regeln', camera: overview('regeln') },
			{ at: 470, screen: 'regeln', camera: focus('regeln', t('regeln', 'tabelle'), { min: 1160 }) }
		],
		spots: [
			{ at: 150, until: 236, screen: 'bank', box: t('bank', 'vorschlag') },
			{ at: 340, until: 430, screen: 'bank-zugeordnet', box: t('bank-zugeordnet', 'offen'), marker: true },
			{ at: 490, until: 650, screen: 'regeln', box: t('regeln', 'nowak') }
		],
		pointer: { from: 200, until: 320, path: [{ at: 292, screen: 'bank', point: centre('bank', 'zuordnen') }] }
	},
	{
		name: 'Mietkonto',
		duration: 540,
		title: ['Mietkonto'],
		body: 'Soll und Ist je Mietvertrag. Wer im Rückstand ist, steht oben, mit Mahnung und Frist.',
		points: [
			{ at: 100, text: 'Saldo, offen seit und letzte Zahlung' },
			{ at: 340, text: 'Nur die Rückstände auf einen Klick' }
		],
		shots: [
			{ at: 0, screen: 'mietkonto', camera: overview('mietkonto') },
			{ at: 70, screen: 'mietkonto', camera: focus('mietkonto', around(t('mietkonto', 'filter'), t('mietkonto', 'berger')), { min: 1160, top: true }) },
			{ at: 330, screen: 'mietkonto-rueckstaende', camera: focus('mietkonto', around(t('mietkonto', 'filter'), t('mietkonto', 'berger')), { min: 1160, top: true }) }
		],
		spots: [
			{ at: 100, until: 190, screen: 'mietkonto', box: t('mietkonto', 'berger') },
			{ at: 190, until: 270, screen: 'mietkonto', box: t('mietkonto', 'saldo'), marker: true },
			{ at: 350, until: 530, screen: 'mietkonto-rueckstaende', box: t('mietkonto-rueckstaende', 'berger') }
		],
		pointer: { from: 260, until: 350, path: [{ at: 322, screen: 'mietkonto', point: centre('mietkonto', 'filter') }] }
	},
	{
		name: 'Betriebskostenabrechnung',
		duration: 900,
		title: ['Betriebskosten-', 'abrechnung'],
		body: 'Belege erfassen, Umlageschlüssel wählen. Jeder Mieter bekommt seinen Anteil mit Rechenweg als PDF.',
		points: [
			{ at: 190, text: 'Belege mit Kostenart und Umlageschlüssel' },
			{ at: 420, text: 'Jeder Anteil mit Rechenweg' },
			{ at: 640, text: 'PDF mit Prüfprotokoll' }
		],
		shots: [
			{ at: 0, screen: 'betriebskosten', camera: overview('betriebskosten') },
			{ at: 50, screen: 'betriebskosten', camera: focus('betriebskosten', around(t('betriebskosten', 'faellig'), t('betriebskosten', 'lindenstrasse2024')), { min: 1160 }) },
			{ at: 150, screen: 'abrechnung', camera: overview('abrechnung') },
			{ at: 190, screen: 'abrechnung', camera: focus('abrechnung', t('abrechnung', 'belege'), { min: 1180, top: true }), move: 70 },
			{ at: 300, screen: 'abrechnung', camera: focus('abrechnung', t('abrechnung', 'heizung'), { min: 1180 }), move: 70 },
			{ at: 380, screen: 'abrechnung', camera: focus('abrechnung', t('abrechnung', 'anteil'), { min: 1180, top: true }), move: 90 },
			{ at: 470, screen: 'abrechnung', camera: focus('abrechnung', t('abrechnung', 'wasser'), { min: 1000 }), move: 70 },
			{ at: 560, screen: 'abrechnung', camera: focus('abrechnung', t('abrechnung', 'gas'), { min: 1000 }), move: 70 }
		],
		spots: [
			{ at: 90, until: 140, screen: 'betriebskosten', box: t('betriebskosten', 'lindenstrasse2024') },
			{ at: 310, until: 380, screen: 'abrechnung', box: t('abrechnung', 'heizung') },
			{ at: 490, until: 560, screen: 'abrechnung', box: t('abrechnung', 'wasser') },
			{ at: 580, until: 660, screen: 'abrechnung', box: t('abrechnung', 'gas') }
		],
		pointer: { from: 70, until: 160, path: [{ at: 132, screen: 'betriebskosten', point: centre('betriebskosten', 'lindenstrasse2024') }] },
		inside: <PdfPages at={650} />
	},
	{
		name: 'Mieterportal',
		duration: 660,
		title: ['Mieterportal'],
		body: 'Über einen geheimen Link sehen Mieter ihre Abrechnungen und melden Zählerstände und Schäden, ohne Konto.',
		points: [
			{ at: 140, text: 'Abrechnungen und freigegebene Dokumente' },
			{ at: 270, text: 'Zählerstände und Schäden melden' },
			{ at: 470, text: 'Gemeldeten Stand übernehmen' }
		],
		shots: [
			{ at: 0, screen: 'portal', camera: overview('portal') },
			{ at: 440, screen: 'portal', camera: focus('portal', t('portal', 'stand'), { min: 1100 }) },
			{ at: 530, screen: 'portal-uebernommen', camera: focus('portal', t('portal', 'stand'), { min: 1100 }) }
		],
		spots: [{ at: 450, until: 528, screen: 'portal', box: t('portal', 'stand') }],
		pointer: { from: 470, until: 560, path: [{ at: 522, screen: 'portal', point: centre('portal', 'uebernehmen') }] },
		over: (
			<Phone
				at={100}
				until={430}
				scroll={[
					{ at: 140, y: 0 },
					{ at: 260, y: t('portal-mieter', 'zaehlerstand').y - 70 },
					{ at: 340, y: t('portal-mieter', 'schaden').y - 70 }
				]}
			/>
		)
	},
	{
		name: 'Auswertung',
		duration: 570,
		title: ['Auswertung'],
		body: 'Einnahmen, Ausgaben, Rendite, Cashflow und Prognose, je Objekt und über alle Jahre.',
		points: [
			{ at: 120, text: 'Überschuss Monat für Monat' },
			{ at: 380, text: 'Rendite und Cashflow je Objekt' }
		],
		shots: [
			{ at: 0, screen: 'auswertung', camera: overview('auswertung') },
			{ at: 80, screen: 'auswertung', camera: overview('auswertung', 220), move: 80 },
			{ at: 260, screen: 'auswertung', camera: overview('auswertung'), move: 50 },
			{ at: 340, screen: 'rendite', camera: overview('rendite') },
			{ at: 400, screen: 'rendite', camera: overview('rendite', 200), move: 80 }
		],
		spots: [{ at: 130, until: 250, screen: 'auswertung', box: t('auswertung', 'ueberschuss') }],
		pointer: { from: 270, until: 360, path: [{ at: 332, screen: 'auswertung', point: centre('auswertung', 'renditeTab') }] }
	},
	{
		name: 'Steuerübersicht',
		duration: 540,
		title: ['Steuerübersicht'],
		body: 'Einnahmen und Werbungskosten nach den Zeilen der Anlage V, als Hilfe für die Steuererklärung.',
		points: [
			{ at: 120, text: 'Zeile für Zeile wie im Vordruck' },
			{ at: 380, text: 'Als PDF und CSV für den Steuerberater' }
		],
		shots: [
			{ at: 0, screen: 'steuer', camera: overview('steuer') },
			{ at: 90, screen: 'steuer', camera: focus('steuer', t('steuer', 'einnahmen'), { min: 1180, top: true }), move: 70 },
			{ at: 220, screen: 'steuer', camera: focus('steuer', t('steuer', 'werbungskosten'), { min: 1180, top: true }), move: 80 },
			{ at: 360, screen: 'steuer', camera: focus('steuer', around(t('steuer', 'export'), t('steuer', 'summen')), { min: 1100 }), move: 80 }
		],
		spots: [
			{ at: 240, until: 350, screen: 'steuer', box: t('steuer', 'afa') },
			{ at: 400, until: 530, screen: 'steuer', box: t('steuer', 'export') }
		]
	},
	{
		name: 'Dokumente',
		duration: 420,
		title: ['Dokumente'],
		body: 'Verträge, Belege und Schreiben direkt am Objekt, am Vertrag oder am Beleg ablegen.',
		points: [
			{ at: 110, text: 'Verknüpft und schnell gefunden' },
			{ at: 250, text: 'Filter nach Objekt, Vertrag, Mieter und Beleg' }
		],
		shots: [
			{ at: 0, screen: 'dokumente', camera: overview('dokumente') },
			{ at: 80, screen: 'dokumente', camera: focus('dokumente', around(t('dokumente', 'filter'), t('dokumente', 'verknuepft')), { min: 1180 }) }
		],
		spots: [
			{ at: 110, until: 240, screen: 'dokumente', box: t('dokumente', 'verknuepft') },
			{ at: 250, until: 410, screen: 'dokumente', box: t('dokumente', 'filter') }
		]
	},
	{
		name: 'Zugänge',
		duration: 420,
		title: ['Zugänge'],
		body: 'Mitverwalter zum Mitarbeiten oder den Steuerberater mit Lesezugriff einladen.',
		points: [
			{ at: 110, text: 'Mitverwalter bearbeiten fast alles' },
			{ at: 230, text: 'Lesezugriff sieht alles und ändert nichts' }
		],
		shots: [
			{ at: 0, screen: 'zugaenge', camera: overview('zugaenge') },
			{ at: 70, screen: 'zugaenge', camera: focus('zugaenge', around(t('zugaenge', 'rollen'), t('zugaenge', 'einladen')), { min: 960 }) }
		],
		spots: [
			{ at: 110, until: 230, screen: 'zugaenge', box: t('zugaenge', 'rollen') },
			{ at: 230, until: 410, screen: 'zugaenge', box: t('zugaenge', 'einladen') }
		]
	},
	{
		name: 'KI-Assistenten',
		duration: 660,
		title: ['KI-Assistenten'],
		body: 'Auf Wunsch mit Claude oder ChatGPT. Beim Verbinden bestimmst du, ob der Assistent nur liest oder auch einträgt.',
		points: [
			{ at: 110, text: 'Verbinden ohne Schlüssel' },
			{ at: 280, text: 'Fragen in eigenen Worten' }
		],
		shots: [
			{ at: 0, screen: 'ki', camera: overview('ki') },
			{ at: 70, screen: 'ki', camera: focus('ki', t('ki', 'verbinden'), { min: 960 }) }
		],
		spots: [{ at: 110, until: 270, screen: 'ki', box: t('ki', 'verbinden') }],
		inside: <ChatCard at={280} />
	},
	{
		name: 'Kein Lock-in',
		duration: 540,
		title: ['Kein Lock-in'],
		body: 'Offener Code, Datenübernahme per CSV und ein vollständiger Export, jederzeit.',
		points: [
			{ at: 110, text: 'ZIP mit JSON, CSV-Tabellen und allen Dokumenten' },
			{ at: 290, text: 'Umziehen zwischen gehostet und selbst betrieben' }
		],
		shots: [
			{ at: 0, screen: 'export', camera: overview('export') },
			{ at: 70, screen: 'export', camera: focus('export', around(t('export', 'erklaerung'), t('export', 'einspielen')), { min: 960 }) }
		],
		spots: [
			{ at: 110, until: 280, screen: 'export', box: around(t('export', 'erklaerung'), t('export', 'export')) },
			{ at: 290, until: 530, screen: 'export', box: { ...t('export', 'einspielen'), height: 130 } }
		]
	}
];
