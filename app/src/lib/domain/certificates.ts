import { formatDate, type IsoDate } from '../dates';
import { formatCents } from '../money';
import type { LeaseKind, TerminatedBy } from '../server/db/schema';
import type { Letter, LetterBlock } from './letters';

// Pure builders for the German landlord certificate suite:
// - Wohnungsgeberbestätigung (§ 19 Abs. 3 BMG, move-in for residential leases) /
//   freiwillige Auszugsbestätigung (move-out for residential leases)
// - Mietschuldenfreiheitsbescheinigung (computed strictly up to asOf from the rent ledger)
// - Kündigungsbestätigung / Bestätigung des Vertragsendes (for leases with a recorded end date)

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
	/** Lease kind; § 19 BMG confirmations are restricted to residential leases. */
	leaseKind?: LeaseKind;
	startDate: IsoDate;
	/** Date from which the ledger is tracked, if later than startDate. */
	ledgerStart?: IsoDate | null;
	endDate: IsoDate | null;
	terminatedAt: IsoDate | null;
	terminatedBy: TerminatedBy | null;
	tenants: CertificateTenant[];
	/** Formal greeting line for letters (e.g. from `greeting(lease.tenants)`). */
	salutation?: string;
	/** Move-in (§ 19 BMG) or voluntary move-out confirmation; defaults to `einzug`. */
	mode?: WohnungsgeberMode;
	/** Optional override for the actual move-in / move-out date. */
	moveDate?: IsoDate | null;
	/** Whether the Wohnungsgeber is also the owner of the property; defaults to `true`. */
	owner?: boolean;
	/** Optional owner name and address when `owner` is `false`. */
	ownerInfo?: string | null;
	/** Optional additional moving-in / moving-out household members (newline or comma separated). */
	occupants?: string | null;
	/** Recorded household headcount for adding blank lines when extra members are unnamed. */
	personCount?: number | null;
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

function formatBalance(cents: number): string {
	return cents < 0 ? `${formatCents(Math.abs(cents))} Guthaben` : formatCents(cents);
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

function signatureClosing(label: string, name: string): string[] {
	return [
		'',
		'Ort, Datum: ______________________________',
		'',
		`${label}: ______________________________`,
		...(name ? [name] : [])
	];
}

export function certificateFilename(
	kind: CertificateKind,
	label: string,
	issueDate: IsoDate,
	mode?: WohnungsgeberMode,
	debtFree = true
): string {
	const base =
		kind === 'wohnungsgeber'
			? mode === 'auszug'
				? 'Auszugsbestätigung'
				: 'Wohnungsgeberbestätigung Einzug'
			: kind === 'mietschuldenfreiheit' && !debtFree
				? 'Zahlungsstand'
				: certificateLabels[kind];
	const cleanLabel = label.trim() || 'Mietvertrag';
	return `${base} ${cleanLabel} ${formatDate(issueDate)}.pdf`;
}

function parseExtraOccupants(raw: string | null | undefined): string[] {
	if (!raw) return [];
	return raw
		.split(/[\r\n,]+/)
		.map((entry) => entry.trim())
		.filter(Boolean);
}

function buildWohnungsgeber(input: CertificateInput): CertificatePreview | undefined {
	if (input.leaseKind && input.leaseKind !== 'residential') return undefined;
	const mode: WohnungsgeberMode = input.mode === 'auszug' ? 'auszug' : 'einzug';
	const owner = input.owner ?? true;
	const warnings = landlordWarning(input.landlord);
	const isMoveOut = mode === 'auszug';
	const eventDate = input.moveDate ?? (isMoveOut ? input.endDate : input.startDate);
	if (isMoveOut && !eventDate) {
		warnings.push(
			'Es ist noch kein Vertragsende eingetragen. Das Auszugsdatum bleibt zum Ausfüllen frei.'
		);
	}
	const extraOccupants = parseExtraOccupants(input.occupants);
	const personLines = [...input.tenants.map((tenant) => tenant.name), ...extraOccupants];
	const missingCount =
		extraOccupants.length === 0 && input.personCount
			? Math.max(0, input.personCount - input.tenants.length)
			: 0;
	for (let index = 0; index < missingCount; index += 1) {
		personLines.push('______________________________');
	}
	const tenantNames =
		personLines.length > 0 ? personLines.join('\n') : '______________________________';
	const ownerInfo = input.ownerInfo?.trim();
	const ownerText = owner
		? 'Der Wohnungsgeber ist zugleich Eigentümer der Wohnung.'
		: ownerInfo
			? `Der Wohnungsgeber ist nicht Eigentümer der Wohnung. Eigentümer: ${ownerInfo}`
			: 'Der Wohnungsgeber ist nicht Eigentümer der Wohnung. Name und Anschrift des Eigentümers: ______________________________';
	const landlordAddress = senderLines(input.landlord).join(', ');
	const subject = isMoveOut
		? 'Auszugsbestätigung'
		: 'Wohnungsgeberbestätigung gemäß § 19 Abs. 3 BMG (Einzug)';

	const blocks: LetterBlock[] = [
		{
			paragraph: isMoveOut
				? 'Hiermit bestätige ich den Auszug der unten genannten Personen aus der nachstehend bezeichneten Wohnung.'
				: 'Hiermit bestätige ich als Wohnungsgeber den Einzug der unten genannten Personen in die nachstehend bezeichnete Wohnung zur Vorlage bei der Meldebehörde.'
		},
		{
			table: {
				columns: [{ label: 'Angabe', width: 0.36 }, { label: 'Daten' }],
				rows: [
					['Wohnungsgeber', landlordAddress],
					['Eigentümerstatus', ownerText],
					['Vorgang', isMoveOut ? 'Auszug (freiwillige Bestätigung)' : 'Einzug'],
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
			paragraph: isMoveOut
				? 'Hinweis: Eine gesetzliche Pflicht zur Vorlage einer Auszugsbestätigung bei der Meldebehörde besteht nicht; diese Bestätigung wird freiwillig als Nachweis ausgestellt.'
				: 'Hinweis: Die Bestätigung ist bei der Meldebehörde vorzulegen. Bei einem Einzug beträgt die gesetzliche Meldefrist gemäß § 17 Abs. 1 BMG zwei Wochen nach dem Einzug.',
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
		closing: signatureClosing('Unterschrift Wohnungsgeber', input.landlord.name)
	};

	return {
		kind: 'wohnungsgeber',
		title: isMoveOut ? 'Auszugsbestätigung' : 'Wohnungsgeberbestätigung (Einzug)',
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
	const hasLaterLedgerStart = Boolean(input.ledgerStart && input.ledgerStart > input.startDate);
	if (hasLaterLedgerStart && input.ledgerStart) {
		warnings.push(
			`Das Mietkonto wird ab ${formatDate(input.ledgerStart)} geführt (Vertragsbeginn: ${formatDate(input.startDate)}).`
		);
	}

	const upcoming = input.startDate > ledger.asOf;
	const hasOverdue = ledger.overdue > 0;
	const debtFree = !upcoming && !ledger.instalmentReview && !ledger.instalmentActive && !hasOverdue;
	const blocked = !debtFree;

	let watermark: string | undefined;
	let subject = 'Mietschuldenfreiheitsbescheinigung';
	let statusRow = 'Keine fälligen Mietrückstände';
	let statementParagraph: string;

	if (upcoming) {
		watermark = 'VOR VERTRAGSBEGINN';
		subject = 'Hinweis zum Zahlungsstand – noch kein Vertragsbeginn';
		statusRow = 'Mietbeginn liegt nach dem Stichtag';
		warnings.push(
			`Der Mietbeginn (${formatDate(input.startDate)}) liegt nach dem Stichtag (${formatDate(ledger.asOf)}). Eine Mietschuldenfreiheit kann noch nicht bescheinigt werden.`
		);
		statementParagraph =
			`Das oben genannte Mietverhältnis beginnt erst am ${formatDate(input.startDate)} und liegt damit nach dem Stichtag ${formatDate(ledger.asOf)}. ` +
			'Eine Mietschuldenfreiheit wird mit diesem Dokument noch nicht bescheinigt.';
	} else if (ledger.instalmentReview) {
		watermark = 'VORLÄUFIG';
		subject = 'Hinweis zum Zahlungsstand – keine Mietschuldenfreiheitsbescheinigung';
		statusRow = 'Vorläufig – Ratenvereinbarung ungeklärt';
		const msg =
			'Eine Ratenvereinbarung ist ungeklärt. Der Mietrückstand ist vorläufig, daher kann derzeit keine Mietschuldenfreiheit bestätigt werden.';
		warnings.push(msg);
		statementParagraph =
			`Für den oben genannten Mietvertrag liegt zum Stichtag ${formatDate(ledger.asOf)} eine ungeklärte Ratenvereinbarung vor. ` +
			`Der Zahlungsstand im Mietkonto ist daher vorläufig (aktuell ausgewiesener offener fälliger Betrag: ${formatCents(Math.max(0, ledger.overdue))}; Gesamtsaldo: ${formatBalance(ledger.balance)}). ` +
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
				? ` (Gesamtsaldo des Mietkontos: ${formatBalance(ledger.balance)})`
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
		statusRow = `Aktive Ratenvereinbarung (Gesamtsaldo: ${formatBalance(ledger.balance)})`;
		warnings.push(
			'Es besteht eine aktive Ratenvereinbarung. Teile der Miete sind noch nicht vollständig gezahlt, daher wird keine uneingeschränkte Mietschuldenfreiheit bescheinigt.'
		);
		statementParagraph =
			`Zum Stichtag ${formatDate(ledger.asOf)} bestehen keine überfälligen Raten, jedoch läuft eine aktive Ratenvereinbarung ` +
			`(aktueller Gesamtsaldo des Mietkontos: ${formatBalance(ledger.balance)}). ` +
			'Eine uneingeschränkte Mietschuldenfreiheit wird erst nach vollständiger Tilgung aller gestundeten Beträge bescheinigt.';
	} else {
		const balanceNote =
			ledger.balance < 0
				? ` Es besteht ein Guthaben in Höhe von ${formatCents(Math.abs(ledger.balance))}.`
				: '';
		statementParagraph =
			`Hiermit bestätige ich, dass nach dem Stand des Mietkontos zum Stichtag ${formatDate(ledger.asOf)} ` +
			`für das oben genannte Mietverhältnis keine offenen fälligen Rückstände aus Miete oder Betriebskostenvorauszahlungen bestehen.${balanceNote}`;
	}

	const rows: string[][] = [
		['Mietobjekt', propertyAddressLine(input.property)],
		['Mieter', tenantNames],
		['Mietzeitraum', periodText],
		...(hasLaterLedgerStart && input.ledgerStart
			? [['Führung Mietkonto', `Mietkonto wird ab ${formatDate(input.ledgerStart)} geführt`]]
			: []),
		['Stichtag der Prüfung', formatDate(ledger.asOf)],
		['Status Mietkonto', statusRow],
		['Gesamtsaldo', formatBalance(ledger.balance)],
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
				'Hinweis: Diese Bescheinigung bezieht sich ausschließlich auf die bis zum genannten Stichtag fälligen und gebuchten Positionen des Mietkontos. Diese Bescheinigung stellt kein negatives Schuldanerkenntnis im Sinne des § 397 BGB dar und lässt noch offene Betriebskostenabrechnungen sowie Ansprüche aus dem Zustand der Mietsache unberührt.',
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
		closing: signatureClosing('Unterschrift Vermieter', input.landlord.name)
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
		filename: certificateFilename(
			'mietschuldenfreiheit',
			input.filenameLabel,
			input.issueDate,
			undefined,
			debtFree
		)
	};
}

function buildKuendigung(input: CertificateInput): CertificatePreview | undefined {
	if (!input.endDate) return undefined;
	const warnings = landlordWarning(input.landlord);
	const isResidential = !input.leaseKind || input.leaseKind === 'residential';
	const endText = formatDate(input.endDate);
	let subject: string;
	let intro: string;
	if (input.terminatedBy === 'tenant') {
		subject = `Kündigungsbestätigung zum ${endText}`;
		const received = input.terminatedAt
			? `Ihre Kündigung ist am ${formatDate(input.terminatedAt)} eingegangen. `
			: 'Ihre Kündigung haben wir erhalten. ';
		intro = `${received}Hiermit bestätigen wir die Beendigung des Mietverhältnisses für ${propertyAddressLine(input.property)} mit Ablauf des ${endText}.`;
	} else if (input.terminatedBy === 'landlord') {
		subject = `Kündigungsbestätigung zum ${endText}`;
		const noticeDate = input.terminatedAt ? ` vom ${formatDate(input.terminatedAt)}` : '';
		intro = `Hiermit bestätigen wir die Beendigung des Mietverhältnisses aufgrund unserer Kündigung${noticeDate} für ${propertyAddressLine(input.property)} mit Ablauf des ${endText}.`;
	} else {
		subject = `Bestätigung des Vertragsendes zum ${endText}`;
		intro = `Hiermit bestätigen wir die Beendigung des befristeten Mietverhältnisses für ${propertyAddressLine(input.property)} mit Ablauf des ${endText}.`;
	}

	const checklistRows: string[][] = [
		[
			'Übergabetermin',
			'Bitte vereinbaren Sie rechtzeitig einen Termin zur gemeinsamen Übergabe mit Übergabeprotokoll.'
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
				? 'Die Mietsicherheit wird nach Beendigung des Mietverhältnisses und Prüfung etwaiger offener Forderungen oder Schäden innerhalb einer angemessenen Prüf- und Abrechnungsfrist abgerechnet.'
				: 'Nach unseren Unterlagen ist für dieses Mietverhältnis keine Kaution hinterlegt.'
		],
		[
			'Nachsendeanschrift',
			'Bitte teilen Sie uns Ihre neue Postanschrift für die abschließende Betriebskostenabrechnung sowie eine etwaige Kautionsabrechnung mit.'
		],
		...(isResidential
			? [
					[
						'Auszugsbestätigung',
						'Auf Wunsch stellen wir Ihnen zum Auszug eine freiwillige Auszugsbestätigung aus.'
					]
				]
			: [])
	];

	const blocks: LetterBlock[] = [
		...(input.salutation ? [{ paragraph: input.salutation }] : []),
		{ paragraph: intro },
		{
			paragraph:
				'Einer stillschweigenden Verlängerung des Mietverhältnisses gemäß § 545 BGB widersprechen wir bereits jetzt vorsorglich. Bitte geben Sie die Mietsache gemäß § 546 BGB vollständig geräumt und im vertragsgemäßen Zustand zurück. Weitergehende Ansprüche bleiben ausdrücklich vorbehalten.'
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
		title: input.terminatedBy ? 'Kündigungsbestätigung' : 'Bestätigung des Vertragsendes',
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
