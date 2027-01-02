import { formatDate, type IsoDate } from '../dates';
import { terminatedByLabels } from '../labels';
import { formatCents } from '../money';
import type { TerminatedBy } from '../server/db/schema';
import type { Letter, LetterBlock } from './letters';

// Pure builders for the German landlord certificate suite:
// - Wohnungsgeberbestätigung (§ 19 Abs. 3 BMG)
// - Mietschuldenfreiheitsbescheinigung (computed from the lease's rent ledger)
// - Kündigungsbestätigung (for leases with a recorded end date)

export const certificateKinds = ['wohnungsgeber', 'mietschuldenfreiheit', 'kuendigung'] as const;
export type CertificateKind = (typeof certificateKinds)[number];

export const wohnungsgeberModes = ['einzug', 'auszug'] as const;
export type WohnungsgeberMode = (typeof wohnungsgeberModes)[number];

export const certificateLabels: Record<CertificateKind, string> = {
	wohnungsgeber: 'Wohnungsgeberbestätigung (§ 19 BMG)',
	mietschuldenfreiheit: 'Mietschuldenfreiheitsbescheinigung',
	kuendigung: 'Kündigungsbestätigung'
};

export type CertificateLandlord = {
	name: string;
	street: string | null;
	postalCode: string | null;
	city: string | null;
	complete: boolean;
};

export type CertificateProperty = {
	name: string;
	street: string;
	postalCode: string;
	city: string;
	unitName: string;
	floor: string | null;
	extraUnitNames: string[];
};

export type CertificateTenant = {
	name: string;
	joinedOn: IsoDate | null;
	leftOn: IsoDate | null;
};

export type CertificateLedgerState = {
	balance: number;
	overdue: number;
	openSinceDate: IsoDate | null;
	lastPaymentDate: IsoDate | null;
	instalmentActive: boolean;
	instalmentReview: boolean;
	asOf: IsoDate;
};

export type CertificateInput = {
	kind: CertificateKind;
	issueDate: IsoDate;
	landlord: CertificateLandlord;
	recipient: string[];
	property: CertificateProperty;
	startDate: IsoDate;
	endDate: IsoDate | null;
	terminatedAt: IsoDate | null;
	terminatedBy: TerminatedBy | null;
	tenants: CertificateTenant[];
	/** Move-in or move-out confirmation for § 19 BMG; defaults to `einzug`. */
	mode?: WohnungsgeberMode;
	/** Whether the Wohnungsgeber is also the owner of the property; defaults to `true`. */
	owner?: boolean;
	/** Required for `mietschuldenfreiheit`. */
	ledger?: CertificateLedgerState;
	/** Whether a security deposit is agreed or held on the lease (for `kuendigung`). */
	hasDeposit?: boolean;
	/** Short label used in the downloaded PDF file name. */
	filenameLabel: string;
};

export type CertificatePreview = {
	kind: CertificateKind;
	title: string;
	mode?: WohnungsgeberMode;
	issueDate: IsoDate;
	debtFree?: boolean;
	blocked?: boolean;
	warnings: string[];
	letter: Letter;
	text: string;
	filename: string;
};

export function certificateKindFromSlug(slug: string): CertificateKind | null {
	return certificateKinds.find((kind) => kind === slug) ?? null;
}

function senderLines(landlord: CertificateLandlord): string[] {
	const lines = [landlord.name || 'Vermieter'];
	if (landlord.street) lines.push(landlord.street);
	if (landlord.postalCode || landlord.city) {
		lines.push([landlord.postalCode, landlord.city].filter(Boolean).join(' '));
	}
	return lines;
}

function formattedDateLine(landlord: CertificateLandlord, issueDate: IsoDate): string {
	return landlord.city ? `${landlord.city}, ${formatDate(issueDate)}` : formatDate(issueDate);
}

function propertyAddressLine(property: CertificateProperty): string {
	const unitDetails = [property.unitName, property.floor].filter(Boolean).join(', ');
	const extra =
		property.extraUnitNames.length > 0 ? ` (inkl. ${property.extraUnitNames.join(', ')})` : '';
	return `${property.street}, ${property.postalCode} ${property.city} – ${unitDetails}${extra}`;
}

function landlordWarning(landlord: CertificateLandlord): string[] {
	return landlord.complete
		? []
		: ['Bitte ergänze Name und Anschrift des Vermieters unter Einstellungen → Profil.'];
}

function letterTextOf(letter: Letter): string {
	const blocks = letter.blocks ?? [
		...letter.paragraphs.map((paragraph) => ({ paragraph })),
		...(letter.tables ?? []).map((table) => ({ table }))
	];
	const parts: string[] = [letter.subject];
	for (const block of blocks) {
		if ('paragraph' in block) {
			parts.push(block.paragraph);
		} else if ('table' in block) {
			const header = block.table.title ? `${block.table.title}:\n` : '';
			const rows = block.table.rows.map((row) => row.join(' | ')).join('\n');
			parts.push(`${header}${rows}`);
		}
	}
	if (letter.closing?.length) parts.push(letter.closing.filter(Boolean).join('\n'));
	return parts.join('\n\n');
}

function signatureClosing(label: string, name: string, issueDate: IsoDate): string[] {
	return [
		'',
		`Ort, Datum: ______________________________ (${formatDate(issueDate)})`,
		'',
		`${label}: ______________________________`,
		...(name ? [name] : [])
	];
}

export function certificateFilename(
	kind: CertificateKind,
	label: string,
	issueDate: IsoDate,
	mode?: WohnungsgeberMode
): string {
	const base =
		kind === 'wohnungsgeber'
			? `Wohnungsgeberbestätigung ${mode === 'auszug' ? 'Auszug' : 'Einzug'}`
			: certificateLabels[kind];
	const cleanLabel = label.trim() || 'Mietvertrag';
	return `${base} ${cleanLabel} ${formatDate(issueDate)}.pdf`;
}

function buildWohnungsgeber(input: CertificateInput): CertificatePreview {
	const mode: WohnungsgeberMode = input.mode === 'auszug' ? 'auszug' : 'einzug';
	const owner = input.owner ?? true;
	const warnings = landlordWarning(input.landlord);
	const isMoveOut = mode === 'auszug';
	const eventDate = isMoveOut ? input.endDate : input.startDate;
	if (isMoveOut && !eventDate) {
		warnings.push(
			'Es ist noch kein Vertragsende eingetragen. Das Auszugsdatum bleibt zum Ausfüllen frei.'
		);
	}
	const tenantNames =
		input.tenants.length > 0
			? input.tenants.map((tenant) => tenant.name).join('\n')
			: '______________________________';
	const ownerText = owner
		? 'Der Wohnungsgeber ist zugleich Eigentümer der Wohnung.'
		: 'Der Wohnungsgeber ist nicht Eigentümer der Wohnung. Name und Anschrift des Eigentümers: ______________________________';
	const landlordAddress = senderLines(input.landlord).join(', ');
	const subject = `Wohnungsgeberbestätigung gemäß § 19 Abs. 3 BMG (${isMoveOut ? 'Auszug' : 'Einzug'})`;

	const blocks: LetterBlock[] = [
		{
			paragraph: isMoveOut
				? 'Hiermit bestätige ich als Wohnungsgeber den Auszug der unten genannten Personen aus der nachstehend bezeichneten Wohnung zur Vorlage bei der Meldebehörde.'
				: 'Hiermit bestätige ich als Wohnungsgeber den Einzug der unten genannten Personen in die nachstehend bezeichnete Wohnung zur Vorlage bei der Meldebehörde.'
		},
		{
			table: {
				columns: [{ label: 'Angabe', width: 0.36 }, { label: 'Daten' }],
				rows: [
					['Wohnungsgeber', landlordAddress],
					['Eigentümerstatus', ownerText],
					['Vorgang', isMoveOut ? 'Auszug' : 'Einzug'],
					[
						isMoveOut ? 'Datum des Auszugs' : 'Datum des Einzugs',
						eventDate ? formatDate(eventDate) : '______________________________'
					],
					['Anschrift der Wohnung', propertyAddressLine(input.property)],
					[isMoveOut ? 'Ausgezogene Personen' : 'Eingezogene Personen', tenantNames]
				]
			}
		},
		{
			paragraph:
				'Hinweis: Die Bestätigung ist bei der Meldebehörde vorzulegen. Bei einem Einzug beträgt die gesetzliche Meldefrist gemäß § 17 Abs. 1 BMG zwei Wochen nach dem Einzug.',
			keepTogether: true
		}
	];

	const letter: Letter = {
		sender: senderLines(input.landlord),
		recipient: input.recipient,
		date: formattedDateLine(input.landlord, input.issueDate),
		subject,
		paragraphs: [],
		blocks,
		closing: signatureClosing('Unterschrift Wohnungsgeber', input.landlord.name, input.issueDate)
	};

	return {
		kind: 'wohnungsgeber',
		title: `Wohnungsgeberbestätigung (${isMoveOut ? 'Auszug' : 'Einzug'})`,
		mode,
		issueDate: input.issueDate,
		warnings,
		letter,
		text: letterTextOf(letter),
		filename: certificateFilename('wohnungsgeber', input.filenameLabel, input.issueDate, mode)
	};
}

function buildMietschuldenfreiheit(input: CertificateInput): CertificatePreview {
	if (!input.ledger) {
		throw new Error('Mietschuldenfreiheitsbescheinigung requires ledger state.');
	}
	const { ledger } = input;
	const warnings = landlordWarning(input.landlord);
	const tenantNames =
		input.tenants.length > 0 ? input.tenants.map((tenant) => tenant.name).join(', ') : '–';
	const periodText = input.endDate
		? `vom ${formatDate(input.startDate)} bis ${formatDate(input.endDate)}`
		: `seit ${formatDate(input.startDate)} (unbefristet)`;

	const hasOverdue = ledger.overdue > 0;
	const debtFree = !ledger.instalmentReview && !ledger.instalmentActive && !hasOverdue;
	const blocked = !debtFree;

	let watermark: string | undefined;
	let subject = 'Mietschuldenfreiheitsbescheinigung';
	let statusRow = 'Keine fälligen Mietrückstände';
	let statementParagraph: string;

	if (ledger.instalmentReview) {
		watermark = 'VORLÄUFIG';
		subject = 'Hinweis zum Zahlungsstand – keine Mietschuldenfreiheitsbescheinigung';
		statusRow = 'Vorläufig – Ratenvereinbarung ungeklärt';
		const msg =
			'Eine Ratenvereinbarung ist ungeklärt. Der Mietrückstand ist vorläufig, daher kann derzeit keine Mietschuldenfreiheit bestätigt werden.';
		warnings.push(msg);
		statementParagraph =
			`Für den oben genannten Mietvertrag liegt zum Stichtag ${formatDate(ledger.asOf)} eine ungeklärte Ratenvereinbarung vor. ` +
			`Der Zahlungsstand im Mietkonto ist daher vorläufig (aktuell ausgewiesener offener fälliger Betrag: ${formatCents(Math.max(0, ledger.overdue))}; Gesamtsaldo: ${formatCents(ledger.balance)}). ` +
			'Eine Mietschuldenfreiheit wird mit diesem Dokument ausdrücklich nicht bescheinigt.';
	} else if (hasOverdue) {
		watermark = 'RÜCKSTAND';
		subject = 'Hinweis zum Zahlungsstand – keine Mietschuldenfreiheitsbescheinigung';
		statusRow = `Offener Rückstand: ${formatCents(ledger.overdue)}`;
		const since = ledger.openSinceDate
			? ` (älteste offene Fälligkeit: ${formatDate(ledger.openSinceDate)})`
			: '';
		warnings.push(
			`Es besteht ein offener Mietrückstand von ${formatCents(ledger.overdue)}${since}. Es wird keine Mietschuldenfreiheit bescheinigt.`
		);
		statementParagraph =
			`Zum Stichtag ${formatDate(ledger.asOf)} sind fällige Forderungen aus dem oben genannten Mietverhältnis nicht vollständig beglichen. ` +
			`Es besteht ein offener fälliger Rückstand in Höhe von ${formatCents(ledger.overdue)}${since}` +
			(ledger.balance !== ledger.overdue
				? ` (Gesamtsaldo des Mietkontos: ${formatCents(ledger.balance)})`
				: '') +
			'. Eine Mietschuldenfreiheit wird ausdrücklich nicht bescheinigt.';
		if (ledger.instalmentActive) {
			warnings.push('Es besteht zudem eine aktive Ratenvereinbarung für dieses Mietverhältnis.');
			statementParagraph +=
				' Zudem besteht eine aktive Ratenvereinbarung über gestundete Mietanteile.';
		}
	} else if (ledger.instalmentActive) {
		watermark = 'RATENZAHLUNG';
		subject = 'Hinweis zum Zahlungsstand – keine Mietschuldenfreiheitsbescheinigung';
		statusRow = `Aktive Ratenvereinbarung (Gesamtsaldo: ${formatCents(ledger.balance)})`;
		warnings.push(
			'Es besteht eine aktive Ratenvereinbarung. Teile der Miete sind noch nicht vollständig gezahlt, daher wird keine uneingeschränkte Mietschuldenfreiheit bescheinigt.'
		);
		statementParagraph =
			`Zum Stichtag ${formatDate(ledger.asOf)} bestehen keine überfälligen Raten, jedoch läuft eine aktive Ratenvereinbarung ` +
			`(aktueller Gesamtsaldo des Mietkontos: ${formatCents(ledger.balance)}). ` +
			'Eine uneingeschränkte Mietschuldenfreiheit wird erst nach vollständiger Tilgung aller gestundeten Beträge bescheinigt.';
	} else {
		const notYetDue =
			ledger.balance > 0
				? ` Noch nicht fällige Forderungen in Höhe von ${formatCents(ledger.balance)} sind hiervon unberührt.`
				: '';
		statementParagraph =
			`Hiermit bestätige ich, dass für das oben genannte Mietverhältnis bis zum Stichtag ${formatDate(ledger.asOf)} ` +
			'sämtliche fälligen Mieten und Betriebskostenvorauszahlungen vollständig und pünktlich gezahlt wurden. ' +
			`Es bestehen keine offenen fälligen Mietrückstände.${notYetDue}`;
	}

	const rows: string[][] = [
		['Mietobjekt', propertyAddressLine(input.property)],
		['Mieter', tenantNames],
		['Mietzeitraum', periodText],
		['Stichtag der Prüfung', formatDate(ledger.asOf)],
		['Status Mietkonto', statusRow],
		['Gesamtsaldo', formatCents(ledger.balance)],
		...(ledger.lastPaymentDate
			? [['Letzter Zahlungseingang', formatDate(ledger.lastPaymentDate)]]
			: [])
	];

	const blocks: LetterBlock[] = [
		{ paragraph: statementParagraph },
		{
			table: {
				columns: [{ label: 'Angabe', width: 0.36 }, { label: 'Wert' }],
				rows
			}
		},
		{
			paragraph:
				'Hinweis: Diese Bescheinigung bezieht sich ausschließlich auf die bis zum genannten Stichtag fälligen und gebuchten Positionen des Mietkontos. Etwaige noch nicht abgerechnete oder künftige Betriebskostennachzahlungen sowie Ansprüche aus dem Zustand der Mietsache bleiben unberührt.',
			keepTogether: true
		}
	];

	const letter: Letter = {
		sender: senderLines(input.landlord),
		recipient: input.recipient,
		date: formattedDateLine(input.landlord, input.issueDate),
		subject,
		watermark,
		paragraphs: [],
		blocks,
		closing: signatureClosing('Unterschrift Vermieter', input.landlord.name, input.issueDate)
	};

	return {
		kind: 'mietschuldenfreiheit',
		title: debtFree
			? 'Mietschuldenfreiheitsbescheinigung'
			: 'Mietschuldenfreiheitsbescheinigung (nicht schuldenfrei)',
		issueDate: input.issueDate,
		debtFree,
		blocked,
		warnings,
		letter,
		text: letterTextOf(letter),
		filename: certificateFilename('mietschuldenfreiheit', input.filenameLabel, input.issueDate)
	};
}

function buildKuendigung(input: CertificateInput): CertificatePreview | undefined {
	if (!input.endDate) return undefined;
	const warnings = landlordWarning(input.landlord);
	const terminationInfo =
		input.terminatedAt && input.terminatedBy
			? `Ihre Kündigung ${terminatedByLabels[input.terminatedBy]} ist am ${formatDate(input.terminatedAt)} eingegangen. `
			: '';
	const subject = `Kündigungsbestätigung zum ${formatDate(input.endDate)}`;
	const checklistRows: string[][] = [
		[
			'Übergabetermin',
			'Bitte vereinbaren Sie rechtzeitig einen Termin zur gemeinsamen Wohnungsübergabe mit Übergabeprotokoll.'
		],
		[
			'Zählerstände',
			'Am Übergabetag werden alle relevanten Zählerstände (z. B. Strom, Wasser, Heizung/Gas) gemeinsam abgelesen und protokolliert.'
		],
		[
			'Schlüsselrückgabe',
			'Bitte geben Sie sämtliche übergebenen Haus-, Wohnungs-, Briefkasten-, Keller- und gegebenenfalls Garagenschlüssel vollständig zurück.'
		],
		[
			'Kautionsabrechnung',
			input.hasDeposit
				? 'Die Mietsicherheit wird nach Beendigung des Mietverhältnisses und Prüfung etwaiger offener Forderungen oder Schäden innerhalb der gesetzlichen Prüf- und Abrechnungsfrist abgerechnet.'
				: 'Für dieses Mietverhältnis ist im System keine hinterlegte Kaution vermerkt.'
		],
		[
			'Nachsendeanschrift',
			'Bitte teilen Sie mir Ihre neue Postanschrift für die abschließende Betriebskostenabrechnung sowie eine etwaige Kautionsabrechnung mit.'
		],
		[
			'Wohnungsgeberbestätigung',
			'Zum Auszug erhalten Sie auf Wunsch eine Wohnungsgeberbestätigung gemäß § 19 BMG.'
		]
	];

	const blocks: LetterBlock[] = [
		{
			paragraph:
				`${terminationInfo}Hiermit bestätige ich die Beendigung des Mietverhältnisses für ${propertyAddressLine(input.property)} ` +
				`mit Ablauf des ${formatDate(input.endDate)}.`
		},
		{
			table: {
				title: 'Hinweise und Checkliste bis zum Auszug',
				columns: [{ label: 'Punkt', width: 0.3 }, { label: 'Hinweis' }],
				rows: checklistRows
			}
		},
		{
			paragraph:
				'Bitte prüfen Sie, ob alle persönlichen Gegenstände sowie etwaige Einbauten vertragsgemäß entfernt werden, und denken Sie an die Ab- bzw. Ummeldung eigener Versorgungsverträge (z. B. Strom, Internet oder Gas).',
			keepTogether: true
		}
	];

	const letter: Letter = {
		sender: senderLines(input.landlord),
		recipient: input.recipient,
		date: formattedDateLine(input.landlord, input.issueDate),
		subject,
		paragraphs: [],
		blocks,
		closing: ['Mit freundlichen Grüßen', '', input.landlord.name || 'Vermieter']
	};

	return {
		kind: 'kuendigung',
		title: 'Kündigungsbestätigung',
		issueDate: input.issueDate,
		warnings,
		letter,
		text: letterTextOf(letter),
		filename: certificateFilename('kuendigung', input.filenameLabel, input.issueDate)
	};
}

/** Builds the preview and DIN 5008 letter for one landlord certificate. */
export function buildCertificate(input: CertificateInput): CertificatePreview | undefined {
	if (input.kind === 'wohnungsgeber') return buildWohnungsgeber(input);
	if (input.kind === 'mietschuldenfreiheit') return buildMietschuldenfreiheit(input);
	return buildKuendigung(input);
}
