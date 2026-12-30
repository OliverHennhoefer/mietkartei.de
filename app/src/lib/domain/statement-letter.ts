import { greeting as addresseeGreeting } from './addressee';
import { statementRecipient } from './statement-recipient';
import { giroCode, MAX_GIROCODE_NAME, paymentPurpose } from './girocode';
import { formatIban } from './bank-matching';
import { paymentDestination } from './statement-payment';
import { toWinAnsi } from './win-ansi';
import { formatDate, formatMonth, today } from '../dates';
import { sha256Hex } from '../encoding';
import { formatArea, formatNumber, personName, pluralize } from '../format';
import { taxReliefLabels, taxReliefParagraphs } from '../labels';
import { formatCents } from '../money';
import type { Letter, LetterAppendix, LetterBlock, PdfTable } from './letters';
import { translatedStatementAppendix, translationFor } from './statement-locales';
import {
	balanceLabel,
	changeLabel,
	DUE_DAYS,
	periodLabel,
	taxReliefTotals,
	type LeaseStatement
} from './statement';

// The letter of the operating cost statement for one lease, built from the frozen result alone.

/** The letter's note for a tenant who buys gas or heat directly from the supplier. */
const OWN_HEATING_CONTRACT =
	'Ihre Heizung betreiben Sie mit einem eigenen Liefervertrag. Die Kosten für Gas oder Wärme rechnet Ihr Versorger direkt mit Ihnen ab; sie sind nicht Teil dieser Abrechnung.';

function lines(...parts: (string | null | undefined)[]): string[] {
	return parts.filter((part): part is string => Boolean(part && part.trim()));
}

function greeting(statement: LeaseStatement): string {
	if (statement.namesOneTenant) return addresseeGreeting(statement.tenants);
	const names = statement.tenants.map((tenant) => {
		const salutation = tenant.salutation === 'Frau' || tenant.salutation === 'Herr';
		return salutation ? `${tenant.salutation} ${tenant.lastName}` : personName(tenant);
	});
	return names.length > 0 ? `Guten Tag ${names.join(', ')},` : 'Guten Tag,';
}

/** The subject line of the letter, also the start of the file name. */
function statementSubject(statement: LeaseStatement): string {
	return `Betriebskostenabrechnung ${periodLabel(statement.period.start, statement.period.end)}`;
}

/** Download metadata comes from the approved rows, including for letters frozen before this change. */
export type PrintableLeaseStatement = LeaseStatement & {
	version: number;
	resultId: string;
};

/** Keep words such as "1. OG", dropping path separators, control characters and reserved punctuation. */
function filenameLabel(name: string, fallback: string): string {
	const words = name.normalize().match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}_-]*\.?/gu);
	const label = words?.join(' ') ?? fallback;
	// Budget each label separately so both date ranges and the unique suffix fit in 255 UTF-8 bytes.
	const { read } = new TextEncoder().encodeInto(label, new Uint8Array(48));
	return label.slice(0, read).trimEnd();
}

export async function statementFilename(statement: PrintableLeaseStatement): Promise<string> {
	const { period, occupancy, version, resultId } = statement;
	const subject = statementSubject(statement).replace(' – ', ' bis ');
	const property = filenameLabel(statement.property.name, 'Objekt');
	const units = filenameLabel(statement.units.map((unit) => unit.name).join(' '), 'Einheit');
	const usage =
		occupancy.start === period.start && occupancy.end === period.end
			? ''
			: ` - Nutzung ${formatDate(occupancy.start)} bis ${formatDate(occupancy.end)}`;
	// Even identical labels and dates can refer to distinct results. Keep their IDs out of filenames.
	const reference = (await sha256Hex(resultId)).slice(0, 12);
	return `${subject} - ${property} - ${units}${usage} - V${version} ${reference}.pdf`;
}

/** Filename for an unapproved draft preview, clearly separated from approved letters. */
export function draftStatementFilename(statement: LeaseStatement, version: number): string {
	const { period, occupancy } = statement;
	const subject = statementSubject(statement).replace(' – ', ' bis ');
	const property = filenameLabel(statement.property.name, 'Objekt');
	const units = filenameLabel(statement.units.map((unit) => unit.name).join(' '), 'Einheit');
	const usage =
		occupancy.start === period.start && occupancy.end === period.end
			? ''
			: ` - Nutzung ${formatDate(occupancy.start)} bis ${formatDate(occupancy.end)}`;
	return `Entwurf - ${subject} - ${property} - ${units}${usage} - V${version}.pdf`;
}

function paymentInstructions(statement: LeaseStatement, claimed: number) {
	const { landlord } = statement;
	const amount = formatCents(claimed);
	const due = `innerhalb von ${DUE_DAYS} Tagen nach Zugang dieser Abrechnung`;
	const purpose = paymentPurpose(
		`Nachzahlung ${statementSubject(statement)}`,
		statement.units.map((unit) => unit.name),
		statement.tenants.map((tenant) => tenant.lastName)
	);
	if (statement.approvedOn && !statement.paymentRoute) {
		// Preserve the original wording and GiroCode of letters frozen before payment review.
		const account = lines(
			landlord.iban ? `IBAN ${landlord.iban}` : null,
			landlord.bankName ? `bei der ${landlord.bankName}` : null
		).join(' ');
		return {
			text:
				`Bitte überweisen Sie die Nachzahlung von ${amount} ${due}` +
				(account ? ` auf das Konto ${account}.` : '.'),
			code: giroCode({
				name: landlord.paymentHolder ?? landlord.name,
				iban: landlord.iban,
				amount: claimed,
				purpose
			})
		};
	}

	const destination = paymentDestination(landlord, statement.paymentSource);
	if (statement.paymentRoute === 'manual' || destination.kind === 'manual') {
		return {
			text: `Die Nachzahlung von ${amount} ist ${due} fällig. Bitte stimmen Sie den Zahlungsweg mit uns ab.`
		};
	}
	const { holder, iban } = destination;
	return {
		text: `Bitte überweisen Sie die Nachzahlung von ${amount} ${due} an ${holder} (IBAN ${formatIban(iban)}).`,
		// Never shorten the reviewed beneficiary in the machine-readable transfer.
		code:
			Array.from(holder).length <= MAX_GIROCODE_NAME
				? giroCode({ name: holder, iban, amount: claimed, purpose: toWinAnsi(purpose.normalize()) })
				: undefined
	};
}

/**
 * The letter for one lease, built from the frozen result alone: sender, recipient, the cost table
 * with Gesamtkosten, Umlageschlüssel and the tenant's share, the CO2 disclosure, the paid
 * prepayments and the balance with when it is due. PDFs write "CO2", the renderer has no
 * subscript glyph.
 */
export function statementLetter(
	statement: LeaseStatement,
	options: { draft?: boolean } = {}
): Letter {
	const { landlord, property } = statement;
	const unitNames = statement.units.map((unit) => unit.name).join(' + ');
	const periodText = `${formatDate(statement.period.start)} bis ${formatDate(statement.period.end)}`;
	const recipient = statementRecipient(statement).lines;
	const date = `${landlord.city ?? property.city}, ${formatDate(statement.approvedOn ?? today())}`;

	const area = statement.units.reduce((sum, unit) => sum + (unit.floorArea ?? 0), 0);
	const persons = statement.persons
		.map((entry) =>
			statement.persons.length === 1
				? pluralize(entry.persons, 'Person', 'Personen')
				: `${pluralize(entry.persons, 'Person', 'Personen')} vom ${formatDate(entry.from)} bis ${formatDate(entry.to)}`
		)
		.join(', ');
	const intro = [
		greeting(statement),
		`hiermit rechnen wir die Betriebskosten für ${unitNames} im Objekt ${property.name}, ${property.street}, ${property.postalCode} ${property.city} für den Zeitraum ${periodText} ab. ` +
			`Nutzungszeitraum: ${formatDate(statement.occupancy.start)} bis ${formatDate(statement.occupancy.end)} (${statement.occupancy.days} von ${statement.period.days} Tagen), ` +
			`Fläche ${formatArea(area)}, ${persons}.`
	];

	const costTable: PdfTable = {
		title: 'Kostenaufstellung',
		columns: [
			// Wide enough for the bold "Gesamtkosten" header, which the renderer would otherwise cut.
			{ label: 'Kostenart', width: 0.28 },
			{ label: 'Gesamtkosten', align: 'right', width: 0.18 },
			{ label: 'Umlageschlüssel', width: 0.36 },
			{ label: 'Ihr Anteil', align: 'right', width: 0.18 }
		],
		rows: statement.lines.map((line) => [
			lines(
				line.categoryName,
				line.betrkvItem ? `§ 2 Nr. ${line.betrkvItem} BetrKV` : null,
				line.description !== line.categoryName ? line.description : null
			).join('\n'),
			lines(
				line.association ? `${formatCents(line.association.total)} WEG` : null,
				line.association ? `Anteil ${formatCents(line.itemTotal)}` : formatCents(line.itemTotal),
				line.allocated !== line.itemTotal
					? `− ${formatCents(line.itemTotal - line.allocated)} CO2\n= ${formatCents(line.allocated)}`
					: null
			).join('\n'),
			`${line.keyName}: ${line.keyTotal}\n${line.share}`,
			formatCents(line.amount)
		]),
		footer: ['Summe', '', '', formatCents(statement.costsTotal)]
	};

	const co2 = statement.lines
		.filter((line) => line.co2)
		.map((line) => {
			const data = line.co2!;
			return (
				`CO2-Kostenaufteilung (CO2KostAufG) für ${line.description}: ${formatNumber(data.co2Kg)} kg CO2 ${data.fromStock ? 'für den verbrauchten Brennstoff' : 'laut Beleg'}; ` +
				`das Gebäude stößt ${formatNumber(data.buildingCo2Kg)} kg CO2 im Jahr aus, bei ${formatArea(data.area)} Gebäudefläche ` +
				`${formatNumber(data.kgPerSquareMetre)} kg CO2 je m² und Jahr. Vermieteranteil ${data.landlordPercent} %: ` +
				(data.alreadyDeducted
					? `vom CO2-Preis ${formatCents(data.co2Cost)} trägt der Vermieter ${formatCents(data.landlordAmount)}. Der Messdienst hat den Betrag bereits abgezogen.`
					: `vom CO2-Preis ${formatCents(data.co2Cost)} trägt der Vermieter ${formatCents(data.landlordAmount)}; dieser Betrag ist von den Gesamtkosten abgezogen.`)
			);
		});

	const chargedTotal = statement.prepayments.reduce((sum, month) => sum + month.charged, 0);
	const prepaymentTable: PdfTable = {
		title: 'Geleistete Vorauszahlungen',
		columns: [
			{ label: 'Monat', width: 0.24 },
			{ label: 'Soll', align: 'right', width: 0.19 },
			{ label: 'Betriebskosten', align: 'right', width: 0.19 },
			{ label: 'Heizkosten', align: 'right', width: 0.19 },
			{ label: 'Geleistet', align: 'right', width: 0.19 }
		],
		rows: statement.prepayments.map((month) => [
			formatMonth(month.period),
			formatCents(month.charged),
			formatCents(month.operatingCostPrepayment),
			formatCents(month.heatingCostPrepayment),
			formatCents(month.amount)
		]),
		footer: ['Summe', formatCents(chargedTotal), '', '', formatCents(statement.prepaymentsTotal)]
	};
	const unpaid =
		statement.unpaidPrepayments > 0
			? `Von den Vorauszahlungen für den Abrechnungszeitraum (${formatCents(chargedTotal)}) haben Sie ${formatCents(statement.unpaidPrepayments)} nicht geleistet. Die Abrechnung rechnet nur die geleisteten an; die offenen Vorauszahlungen sind im Ergebnis enthalten und werden nicht zusätzlich verlangt.`
			: null;

	const label = balanceLabel(statement.balance);
	const amount = formatCents(Math.abs(statement.balance));
	const result = `Kosten gesamt ${formatCents(statement.costsTotal)}, geleistete Vorauszahlungen ${formatCents(statement.prepaymentsTotal)}: ${label === 'ausgeglichen' ? 'Kosten und Vorauszahlungen gleichen sich aus.' : `${label} ${amount}.`}`;
	const dueDate = statement.dueDate ? formatDate(statement.dueDate) : null;
	// After the deadline (§ 556 Abs. 3 BGB) the claim can be less than the balance: a Nachzahlung
	// that is not claimed beyond the unpaid prepayments, or a late correction held to what was
	// claimed in time.
	const claimed = statement.posted ?? statement.balance;
	const late = 'Die Abrechnung erreicht Sie nach Ablauf der Abrechnungsfrist (§ 556 Abs. 3 BGB)';
	const limited =
		claimed >= statement.balance
			? null
			: claimed === 0
				? `${late}; die Nachzahlung von ${amount} wird nicht verlangt.`
				: claimed === statement.unpaidPrepayments
					? `${late}; von der Nachzahlung verlangen wir nur die ${formatCents(claimed)} Vorauszahlungen, die Sie nicht geleistet haben.`
					: 'Nach Ablauf der Abrechnungsfrist (§ 556 Abs. 3 BGB) gilt das rechtzeitig abgerechnete Ergebnis.';
	const claimedAmount = formatCents(Math.abs(claimed));
	const payment = claimed > 0 ? paymentInstructions(statement, claimed) : null;
	let settlement: string;
	if (payment) {
		settlement = payment.text;
	} else if (claimed < 0) {
		settlement = `Das Guthaben von ${claimedAmount} erstatten wir Ihnen${dueDate ? ` bis zum ${dueDate}` : ''} oder verrechnen es mit der nächsten Miete.`;
	} else {
		settlement = limited ? '' : 'Es ist nichts zu zahlen und nichts zu erstatten.';
	}
	settlement = [limited, settlement].filter(Boolean).join(' ');
	const code = payment?.code;

	// The Vorjahresvergleich: the Gesamtkosten of the lease's Kostenarten in both periods.
	const comparison = statement.comparison;
	const comparisonTable: PdfTable | null = comparison && {
		title: `Vergleich mit der Abrechnung ${periodLabel(comparison.previous.start, comparison.previous.end)}`,
		columns: [
			{ label: 'Kostenart', width: 0.4 },
			{
				label: periodLabel(comparison.previous.start, comparison.previous.end),
				align: 'right',
				width: 0.2
			},
			{
				label: periodLabel(statement.period.start, statement.period.end),
				align: 'right',
				width: 0.2
			},
			{ label: 'Veränderung', align: 'right', width: 0.2 }
		],
		rows: comparison.rows.map((row) => [
			row.categoryName,
			row.previous === null ? '–' : formatCents(row.previous),
			row.current === null ? '–' : formatCents(row.current),
			changeLabel(row.previous, row.current)
		])
	};

	const taxRelief = taxReliefBlocks(statement);

	const excluded =
		statement.excluded.length > 0
			? [
					`Nicht enthalten (${statement.excluded[0].reason}): ` +
						statement.excluded
							.map((line) => `${line.categoryName} ${formatCents(line.amount)}`)
							.join(', ') +
						'.'
				]
			: [];

	const translation = translationFor(statement.letterLanguage);
	const checkAppendix: LetterAppendix = {
		title: 'Anlage: Prüfprotokoll',
		blocks: [
			{
				paragraph: 'Diese Abrechnung wurde vor dem Versand auf die folgenden Punkte geprüft.'
			},
			{
				table: {
					columns: [{ label: 'Prüfpunkt', width: 0.28 }, { label: 'Ergebnis' }],
					rows: checkRows(statement)
				}
			}
		]
	};

	return {
		sender: lines(
			landlord.name,
			landlord.street,
			lines(landlord.postalCode, landlord.city).join(' ')
		),
		recipient,
		date,
		subject: `${statementSubject(statement)} – ${property.name}, ${unitNames}`,
		...(translation ? { pageFooter: 'numeric' as const } : {}),
		...(options.draft ? { watermark: translation ? 'ENTWURF / DRAFT' : 'ENTWURF' } : {}),
		paragraphs: [],
		blocks: [
			...intro.map((paragraph) => ({ paragraph })),
			{ table: costTable },
			...(statement.heatingNotes ?? []).map((paragraph) => ({ paragraph, keepTogether: true })),
			...co2.map((paragraph) => ({ paragraph })),
			...(statement.ownHeatingContract ? [{ paragraph: OWN_HEATING_CONTRACT }] : []),
			{ table: prepaymentTable },
			...(unpaid ? [{ paragraph: unpaid }] : []),
			{ paragraph: result },
			{ paragraph: settlement },
			...(code ? [{ giroCode: code }] : []),
			...excluded.map((paragraph) => ({ paragraph })),
			...(comparisonTable ? [{ table: comparisonTable }] : []),
			...taxRelief,
			{
				paragraph:
					'Die Belege können Sie nach Absprache einsehen. Einwendungen gegen diese Abrechnung teilen Sie uns bitte innerhalb von zwölf Monaten nach Zugang mit (§ 556 Abs. 3 BGB).'
			},
			...(translation ? [{ paragraph: translation.germanNotice }] : [])
		],
		closing: ['Mit freundlichen Grüßen', '', landlord.name],
		...(translation
			? { appendices: [checkAppendix, translatedStatementAppendix(statement, translation)] }
			: { appendix: checkAppendix })
	};
}

/**
 * The Bescheinigung nach § 35a EStG: the labor cost in the tenant's share per Kostenart and the
 * sums per paragraph, which the tenant enters in the income tax return. None when no line has any.
 */
function taxReliefBlocks(statement: LeaseStatement): LetterBlock[] {
	const rows = statement.lines.filter((line) => line.taxRelief);
	if (rows.length === 0) return [];
	const table: PdfTable = {
		title: 'Bescheinigung nach § 35a EStG',
		columns: [
			{ label: 'Kostenart', width: 0.42 },
			{ label: 'Art der Leistung', width: 0.4 },
			{ label: 'Ihr Anteil', align: 'right', width: 0.18 }
		],
		rows: rows.map((line) => [
			lines(
				line.categoryName,
				line.description !== line.categoryName ? line.description : null
			).join('\n'),
			`${taxReliefLabels[line.taxRelief!.kind]}\n${taxReliefParagraphs[line.taxRelief!.kind]}`,
			formatCents(line.taxRelief!.amount)
		])
	};
	const totals = taxReliefTotals(rows)
		.map(
			({ kind, amount }) =>
				`${kind === 'household_service' ? 'haushaltsnahe Dienstleistungen' : 'Handwerkerleistungen'} ${formatCents(amount)} (${taxReliefParagraphs[kind]})`
		)
		.join(' und ');
	const paragraph =
		`In Ihrem Anteil an den Betriebskosten sind Arbeitskosten enthalten, für die Sie in Ihrer Einkommensteuererklärung eine Steuerermäßigung nach § 35a EStG beantragen können: ${totals}. ` +
		'Die Beträge umfassen Arbeits-, Fahrt- und Maschinenkosten einschließlich Umsatzsteuer, keine Materialkosten. Sie sind nach dem Umlageschlüssel der jeweiligen Kostenart auf Sie verteilt.';
	return [{ table }, { paragraph }];
}

/**
 * The Prüfprotokoll of the letter: what the statement was checked for, each with what the frozen
 * result shows. Points that do not apply to the lease (no heating, no CO₂ cost) or did not pass
 * (the deadline) are left out rather than printed as failed: the letter says the rest.
 */
export function checkRows(statement: LeaseStatement): string[][] {
	const { period, occupancy } = statement;
	const rows: string[][] = [
		[
			'Abrechnungszeitraum',
			`${formatDate(period.start)} bis ${formatDate(period.end)}, ${period.days} Tage: nicht länger als zwölf Monate (§\u00a0556 Abs.\u00a03 Satz\u00a01 BGB).`
		]
	];
	if (statement.approvedOn && !statement.late) {
		rows.push([
			'Abrechnungsfrist',
			`Erstellt am ${formatDate(statement.approvedOn)}, die Frist endet am ${formatDate(statement.deadline)} (§\u00a0556 Abs.\u00a03 Satz\u00a02 BGB).`
		]);
	}
	rows.push([
		'Mindestangaben',
		'Je Kostenart die Gesamtkosten, der Umlageschlüssel und Ihr Anteil mit Rechenweg, dazu Ihre Vorauszahlungen.'
	]);
	rows.push([
		'Umlagefähigkeit',
		statement.lines.every((line) => line.betrkvItem !== null)
			? 'Nur Betriebskosten nach §\u00a02 Betriebskostenverordnung, jede Kostenart mit ihrer Nummer; ohne Verwaltung und Instandhaltung.'
			: 'Nur Betriebskosten nach §\u00a02 Betriebskostenverordnung; ohne Verwaltung und Instandhaltung.'
	]);
	const heating = statement.lines.filter((line) => line.heating);
	// Only when every heating line was split by consumption as the HeizkostenV wants: not after a
	// fallback to the floor area (§ 9a Abs. 2) or with a share outside 50–70 %.
	if (heating.length > 0 && heating.every((line) => line.heizkv)) {
		rows.push([
			'Heizkostenverordnung',
			'Heiz- und Warmwasserkosten nach Verbrauch verteilt (§§\u00a07, 8 HeizkostenV).'
		]);
	}
	if (statement.ownHeatingContract) {
		rows.push([
			'Heizkosten',
			'Eigener Liefervertrag des Mieters: Kosten für Gas oder Wärme sind nicht enthalten.'
		]);
	}
	const co2 = statement.lines.flatMap((line) => (line.co2 ? [line.co2] : []));
	if (co2.length > 0) {
		const percents = [...new Set(co2.map((entry) => `${entry.landlordPercent}\u00a0%`))].join(', ');
		rows.push([
			'CO2-Kosten',
			`Nach dem Stufenmodell des CO2-Kostenaufteilungsgesetzes aufgeteilt; der Anteil des Vermieters (${percents}) ist vor der Umlage abgezogen.`
		]);
	}
	rows.push([
		'Nutzungszeitraum',
		occupancy.days < period.days
			? `Tagesgenau: ${occupancy.days} von ${period.days} Tagen, ${formatDate(occupancy.start)} bis ${formatDate(occupancy.end)}.`
			: `Der ganze Abrechnungszeitraum, ${period.days} Tage.`
	]);
	const months = statement.prepayments.filter((month) => month.amount !== 0).length;
	rows.push([
		'Vorauszahlungen',
		`Aus dem Mietkonto angerechnet: ${pluralize(months, 'Monat', 'Monate')}, zusammen ${formatCents(statement.prepaymentsTotal)}.`
	]);
	return rows;
}
