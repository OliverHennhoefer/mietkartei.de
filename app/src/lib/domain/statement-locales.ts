import { defaultCategories } from './operating-cost-defaults';
import { formatIban } from './bank-matching';
import { paymentDestination } from './statement-payment';
import {
	changeLabel,
	DUE_DAYS,
	periodLabel,
	taxReliefTotals,
	type LeaseStatement
} from './statement';
import type { LetterAppendix, LetterBlock, LetterScript, PdfTable } from './letters';
import type { IsoDate, IsoMonth } from '../dates';
import type { LetterLanguage, TaxReliefKind } from '../server/db/schema';

// German is the binding original. The appendix uses the same frozen statement,
// including the translated calculation details captured at approval.

export type TranslationLanguage = Exclude<LetterLanguage, 'de'>;

export type StatementLocale = {
	code: TranslationLanguage;
	/** BCP 47 tag for Intl formatters and PDF metadata, e.g. `en-GB`, `uk-UA`. */
	bcp47: string;
	/** Script needed to draw the text in pdf.ts (`latin` = standard Helvetica; `unicode` = TTF). */
	script: LetterScript;
	/** German name of this language, used in the binding-version notice on the German letter. */
	germanName: string;
	/** Short note appended to the German letter pointing to this translation. */
	germanNotice: string;
	/** Title of the translation appendix in the target language. */
	appendixTitle: (period: string) => string;
	/** First paragraph of the translation stating that the German original is legally binding. */
	bindingNotice: string;
	/** The 17 categories of § 2 BetrKV; rendered as `<translation> (<German original>)`. */
	betrkvCategories: Record<number, string>;
	taxReliefKinds: Record<TaxReliefKind, { label: string; paragraph: string; prose: string }>;
	dateSeparator: string;
	intro: (params: {
		units: string;
		property: string;
		period: string;
		occupancy: string;
		occupancyDays: number;
		periodDays: number;
		area: string;
		persons: string;
	}) => string;
	personsLabel: (count: number) => string;
	personsPeriod: (count: number, from: string, to: string) => string;
	costTable: {
		title: string;
		columns: [string, string, string, string];
		betrkvRef: (item: number) => string;
		hoaTotal: (amount: string) => string;
		hoaShare: (amount: string) => string;
		total: string;
	};
	ownHeatingContract: string;
	co2Note: (params: {
		description: string;
		co2Kg: string;
		fromStock: boolean;
		buildingCo2Kg: string;
		area: string;
		kgPerSqm: string;
		landlordPercent: number;
		co2Cost: string;
		landlordAmount: string;
		alreadyDeducted: boolean;
	}) => string;
	prepaymentTable: {
		title: string;
		columns: [string, string, string, string, string];
		total: string;
	};
	unpaidPrepayments: (charged: string, unpaid: string) => string;
	resultSummary: (params: {
		costsTotal: string;
		prepaymentsTotal: string;
		balance: number;
		amount: string;
	}) => string;
	lateLimit: (params: {
		kind: 'zero' | 'unpaid_only' | 'previous';
		amount: string;
		claimed: string;
	}) => string;
	payment: {
		transfer: (amount: string, dueDays: number, holder: string, iban: string) => string;
		legacyTransfer: (amount: string, dueDays: number, account: string) => string;
		manual: (amount: string, dueDays: number) => string;
		credit: (amount: string, dueDate: string | null) => string;
		balanced: string;
	};
	excludedCosts: (reason: string, items: string) => string;
	comparisonTable: {
		title: (previousPeriod: string) => string;
		categoryColumn: string;
		changeColumn: string;
	};
	taxRelief: {
		title: string;
		columns: [string, string, string];
		and: string;
		explanation: (totals: string) => string;
	};
	receiptsAndObjection: string;
	closing: (landlordName: string) => string[];
};

const en: StatementLocale = {
	code: 'en',
	bcp47: 'en-GB',
	script: 'latin',
	germanName: 'Englisch',
	germanNotice:
		'Eine unverbindliche Übersetzung auf Englisch ist als Anlage beigefügt. Rechtlich maßgeblich ist ausschließlich diese deutsche Fassung.',
	appendixTitle: (period) =>
		`English Translation (for convenience): Operating Cost Statement ${period}`,
	bindingNotice:
		'This is a non-binding English translation of the German operating cost statement (Betriebskostenabrechnung) above, prepared with the same figures to assist understanding. Only the German version is legally binding.',
	betrkvCategories: {
		1: 'Property tax',
		2: 'Water supply',
		3: 'Drainage and sewage',
		4: 'Heating',
		5: 'Hot water',
		6: 'Combined heating and hot water',
		7: 'Elevator',
		8: 'Street cleaning and waste disposal',
		9: 'Building cleaning and pest control',
		10: 'Garden maintenance',
		11: 'Lighting',
		12: 'Chimney sweeping',
		13: 'Property and liability insurance',
		14: 'Caretaker',
		15: 'Communal antenna and cable network',
		16: 'Laundry facilities',
		17: 'Other operating costs'
	},
	taxReliefKinds: {
		household_service: {
			label: 'Household-related services',
			paragraph: '§ 35a (2) EStG',
			prose: 'household-related services'
		},
		craftsman: {
			label: 'Tradesperson services',
			paragraph: '§ 35a (3) EStG',
			prose: 'tradesperson services'
		}
	},
	dateSeparator: ' to ',
	intro: ({ units, property, period, occupancy, occupancyDays, periodDays, area, persons }) =>
		`Operating cost statement for ${units} at ${property} for the billing period ${period}. ` +
		`Occupancy period: ${occupancy} (${occupancyDays} of ${periodDays} days), floor area ${area}, ${persons}.`,
	personsLabel: (count) => (count === 1 ? '1 person' : `${count} persons`),
	personsPeriod: (count, from, to) =>
		`${count === 1 ? '1 person' : `${count} persons`} from ${from} to ${to}`,
	costTable: {
		title: 'Cost breakdown (Kostenaufstellung)',
		columns: ['Cost item', 'Total cost', 'Allocation key', 'Your share'],
		betrkvRef: (item) => `§ 2 No. ${item} BetrKV`,
		hoaTotal: (amount) => `${amount} HOA`,
		hoaShare: (amount) => `Share ${amount}`,
		total: 'Total'
	},
	ownHeatingContract:
		'You operate your heating under a direct supply contract. Gas or heat is billed directly by your supplier and is not part of this statement.',
	co2Note: ({
		description,
		co2Kg,
		fromStock,
		buildingCo2Kg,
		area,
		kgPerSqm,
		landlordPercent,
		co2Cost,
		landlordAmount,
		alreadyDeducted
	}) =>
		`CO2 cost split (CO2KostAufG) for ${description}: ${co2Kg} kg CO2 ${fromStock ? 'for the consumed fuel' : 'per invoice'}; ` +
		`the building emits ${buildingCo2Kg} kg CO2 per year, which equals ${kgPerSqm} kg CO2 per m² and year across ${area} floor area. ` +
		`Landlord share ${landlordPercent}%: of the ${co2Cost} CO2 cost, the landlord bears ${landlordAmount}. ` +
		(alreadyDeducted
			? 'The metering service has already deducted this amount.'
			: 'This amount has been deducted from the total cost before allocation.'),
	prepaymentTable: {
		title: 'Prepayments made (Geleistete Vorauszahlungen)',
		columns: ['Month', 'Due', 'Operating costs', 'Heating costs', 'Paid'],
		total: 'Total'
	},
	unpaidPrepayments: (charged, unpaid) =>
		`Of the prepayments due for the billing period (${charged}), ${unpaid} were not paid. This statement credits only the payments received; unpaid prepayments are included in the balance and are not claimed twice.`,
	resultSummary: ({ costsTotal, prepaymentsTotal, balance, amount }) =>
		`Total costs ${costsTotal}, prepayments received ${prepaymentsTotal}: ` +
		(balance > 0
			? `additional payment due (Nachzahlung) ${amount}.`
			: balance < 0
				? `credit (Guthaben) ${amount}.`
				: 'costs and prepayments balance out.'),
	lateLimit: ({ kind, amount, claimed }) => {
		const late = 'This statement reaches you after the statutory billing deadline (§ 556 (3) BGB)';
		if (kind === 'zero') return `${late}; the additional payment of ${amount} is not claimed.`;
		if (kind === 'unpaid_only') {
			return `${late}; of the additional payment we only claim the ${claimed} in prepayments that were not paid.`;
		}
		return 'After the statutory billing deadline (§ 556 (3) BGB), the timely settled balance remains binding.';
	},
	payment: {
		transfer: (amount, dueDays, holder, iban) =>
			`Please transfer the additional payment of ${amount} within ${dueDays} days of receiving this statement to ${holder} (IBAN ${iban}).`,
		legacyTransfer: (amount, dueDays, account) =>
			`Please transfer the additional payment of ${amount} within ${dueDays} days of receiving this statement` +
			(account ? ` to account ${account}.` : '.'),
		manual: (amount, dueDays) =>
			`The additional payment of ${amount} is due within ${dueDays} days of receiving this statement. Please coordinate the payment method with us.`,
		credit: (amount, dueDate) =>
			`We will refund the credit of ${amount}${dueDate ? ` by ${dueDate}` : ''} or offset it against the next rent payment.`,
		balanced: 'No payment or refund is due.'
	},
	excludedCosts: (reason, items) => {
		const label =
			reason === 'Betriebskostenpauschale'
				? 'flat rate for operating costs'
				: reason === 'Heizkostenpauschale'
					? 'flat rate for heating costs'
					: reason === 'Inklusivmiete'
						? 'included in rent'
						: reason.replace(/^Pauschale für /, 'flat rate for ');
		return `Not included (${label}): ${items}.`;
	},
	comparisonTable: {
		title: (previousPeriod) => `Comparison with statement ${previousPeriod}`,
		categoryColumn: 'Cost item',
		changeColumn: 'Change'
	},
	taxRelief: {
		title: 'Tax relief certificate pursuant to § 35a EStG',
		columns: ['Cost item', 'Type of service', 'Your share'],
		and: ' and ',
		explanation: (totals) =>
			`Your share of operating costs includes labour costs eligible for tax relief in your German income tax return under § 35a EStG: ${totals}. ` +
			'These amounts cover labour, travel and equipment costs including VAT, excluding materials, allocated using the respective allocation key.'
	},
	receiptsAndObjection:
		'You may inspect the underlying invoices and receipts by prior arrangement. Please notify us of any objections to this statement within twelve months of receipt (§ 556 (3) BGB).',
	closing: (landlordName) => ['Kind regards,', '', landlordName]
};

/** Registry of all non-German statement translations; TypeScript enforces completeness for every code in `letterLanguages`. */
export const statementTranslations: Record<TranslationLanguage, StatementLocale> = {
	en
};

export function translationFor(language: LetterLanguage | undefined): StatementLocale | undefined {
	if (!language || language === 'de') return undefined;
	return statementTranslations[language];
}

function lines(...parts: (string | null | undefined)[]): string[] {
	return parts.filter((part): part is string => Boolean(part && part.trim()));
}

function formatLocaleDate(date: IsoDate, bcp47: string): string {
	const [year, month, day] = date.split('-').map(Number);
	return new Intl.DateTimeFormat(bcp47, {
		day: '2-digit',
		month: '2-digit',
		year: 'numeric',
		timeZone: 'UTC'
	}).format(new Date(Date.UTC(year, month - 1, day)));
}

function formatLocaleMonth(month: IsoMonth, bcp47: string): string {
	const [year, monthNumber] = month.split('-').map(Number);
	return new Intl.DateTimeFormat(bcp47, {
		month: 'long',
		year: 'numeric',
		timeZone: 'UTC'
	}).format(new Date(Date.UTC(year, monthNumber - 1, 1)));
}

const categoryNumbers = new Map(
	defaultCategories.map(({ name, betrkvItem }) => [name, betrkvItem])
);

function translatedCategory(
	categoryName: string,
	betrkvItem: number | null,
	locale: StatementLocale
): string {
	const translated = betrkvItem ? locale.betrkvCategories[betrkvItem] : undefined;
	return translated ? `${translated} (${categoryName})` : categoryName;
}

/**
 * Builds the non-binding translation appendix for a frozen LeaseStatement in `locale`.
 * Every monetary figure and period matches the legally binding German letter verbatim.
 */
export function translatedStatementAppendix(
	statement: LeaseStatement,
	locale: StatementLocale
): LetterAppendix {
	const { bcp47 } = locale;
	const currency = new Intl.NumberFormat(bcp47, { style: 'currency', currency: 'EUR' });
	const fmtCents = (cents: number) => currency.format(cents / 100);
	const fmtNum = new Intl.NumberFormat(bcp47, { maximumFractionDigits: 2 }).format;
	const fmtDate = (date: IsoDate) => formatLocaleDate(date, bcp47);
	const fmtArea = (sqm: number) => `${fmtNum(sqm)} m²`;

	const categoryLabel = (name: string) =>
		translatedCategory(name, categoryNumbers.get(name) ?? null, locale);
	const { landlord, property } = statement;
	const unitNames = statement.units.map((unit) => unit.name).join(' + ');
	const periodRange = `${fmtDate(statement.period.start)}${locale.dateSeparator}${fmtDate(statement.period.end)}`;
	const occupancyRange = `${fmtDate(statement.occupancy.start)}${locale.dateSeparator}${fmtDate(statement.occupancy.end)}`;
	const area = statement.units.reduce((sum, unit) => sum + (unit.floorArea ?? 0), 0);
	const persons = statement.persons
		.map((entry) =>
			statement.persons.length === 1
				? locale.personsLabel(entry.persons)
				: locale.personsPeriod(entry.persons, fmtDate(entry.from), fmtDate(entry.to))
		)
		.join(', ');

	const intro = locale.intro({
		units: unitNames,
		property: `${property.name}, ${property.street}, ${property.postalCode} ${property.city}`,
		period: periodRange,
		occupancy: occupancyRange,
		occupancyDays: statement.occupancy.days,
		periodDays: statement.period.days,
		area: fmtArea(area),
		persons
	});

	const costTable: PdfTable = {
		title: locale.costTable.title,
		columns: [
			{ label: locale.costTable.columns[0], width: 0.28 },
			{ label: locale.costTable.columns[1], align: 'right', width: 0.18 },
			{ label: locale.costTable.columns[2], width: 0.36 },
			{ label: locale.costTable.columns[3], align: 'right', width: 0.18 }
		],
		rows: statement.lines.map((line) => [
			lines(
				translatedCategory(line.categoryName, line.betrkvItem, locale),
				line.betrkvItem ? locale.costTable.betrkvRef(line.betrkvItem) : null,
				line.description !== line.categoryName ? line.description : null
			).join('\n'),
			lines(
				line.association ? locale.costTable.hoaTotal(fmtCents(line.association.total)) : null,
				line.association
					? locale.costTable.hoaShare(fmtCents(line.itemTotal))
					: fmtCents(line.itemTotal),
				line.allocated !== line.itemTotal
					? `− ${fmtCents(line.itemTotal - line.allocated)} CO2\n= ${fmtCents(line.allocated)}`
					: null
			).join('\n'),
			line.translatedKey
				? `${line.translatedKey.name}: ${line.translatedKey.total}\n${line.translatedKey.share}`
				: `${line.keyName}: ${line.keyTotal}\n${line.share}`,
			fmtCents(line.amount)
		]),
		footer: [locale.costTable.total, '', '', fmtCents(statement.costsTotal)]
	};

	const co2 = statement.lines
		.filter((line) => line.co2)
		.map((line) => {
			const data = line.co2!;
			return locale.co2Note({
				description: line.description,
				co2Kg: fmtNum(data.co2Kg),
				fromStock: Boolean(data.fromStock),
				buildingCo2Kg: fmtNum(data.buildingCo2Kg),
				area: fmtArea(data.area),
				kgPerSqm: fmtNum(data.kgPerSquareMetre),
				landlordPercent: data.landlordPercent,
				co2Cost: fmtCents(data.co2Cost),
				landlordAmount: fmtCents(data.landlordAmount),
				alreadyDeducted: Boolean(data.alreadyDeducted)
			});
		});

	const chargedTotal = statement.prepayments.reduce((sum, month) => sum + month.charged, 0);
	const prepaymentTable: PdfTable = {
		title: locale.prepaymentTable.title,
		columns: [
			{ label: locale.prepaymentTable.columns[0], width: 0.24 },
			{ label: locale.prepaymentTable.columns[1], align: 'right', width: 0.19 },
			{ label: locale.prepaymentTable.columns[2], align: 'right', width: 0.19 },
			{ label: locale.prepaymentTable.columns[3], align: 'right', width: 0.19 },
			{ label: locale.prepaymentTable.columns[4], align: 'right', width: 0.19 }
		],
		rows: statement.prepayments.map((month) => [
			formatLocaleMonth(month.period, bcp47),
			fmtCents(month.charged),
			fmtCents(month.operatingCostPrepayment),
			fmtCents(month.heatingCostPrepayment),
			fmtCents(month.amount)
		]),
		footer: [
			locale.prepaymentTable.total,
			fmtCents(chargedTotal),
			'',
			'',
			fmtCents(statement.prepaymentsTotal)
		]
	};

	const unpaid =
		statement.unpaidPrepayments > 0
			? locale.unpaidPrepayments(fmtCents(chargedTotal), fmtCents(statement.unpaidPrepayments))
			: null;

	const absBalance = fmtCents(Math.abs(statement.balance));
	const result = locale.resultSummary({
		costsTotal: fmtCents(statement.costsTotal),
		prepaymentsTotal: fmtCents(statement.prepaymentsTotal),
		balance: statement.balance,
		amount: absBalance
	});

	const claimed = statement.posted ?? statement.balance;
	const limited =
		claimed >= statement.balance
			? null
			: locale.lateLimit({
					kind:
						claimed === 0
							? 'zero'
							: claimed === statement.unpaidPrepayments
								? 'unpaid_only'
								: 'previous',
					amount: absBalance,
					claimed: fmtCents(Math.abs(claimed))
				});

	const claimedAmount = fmtCents(Math.abs(claimed));
	let settlementText: string;
	if (claimed > 0) {
		if (statement.approvedOn && !statement.paymentRoute) {
			const account = lines(
				landlord.iban ? `IBAN ${landlord.iban}` : null,
				landlord.bankName ? `(${landlord.bankName})` : null
			).join(' ');
			settlementText = locale.payment.legacyTransfer(claimedAmount, DUE_DAYS, account);
		} else {
			const destination = paymentDestination(landlord, statement.paymentSource);
			settlementText =
				statement.paymentRoute === 'manual' || destination.kind === 'manual'
					? locale.payment.manual(claimedAmount, DUE_DAYS)
					: locale.payment.transfer(
							claimedAmount,
							DUE_DAYS,
							destination.holder,
							formatIban(destination.iban)
						);
		}
	} else if (claimed < 0) {
		settlementText = locale.payment.credit(
			claimedAmount,
			statement.dueDate ? fmtDate(statement.dueDate) : null
		);
	} else {
		settlementText = limited ? '' : locale.payment.balanced;
	}
	const settlement = [limited, settlementText].filter(Boolean).join(' ');

	const comparison = statement.comparison;
	const comparisonTable: PdfTable | null = comparison && {
		title: locale.comparisonTable.title(
			periodLabel(comparison.previous.start, comparison.previous.end, fmtDate)
		),
		columns: [
			{ label: locale.comparisonTable.categoryColumn, width: 0.4 },
			{
				label: periodLabel(comparison.previous.start, comparison.previous.end, fmtDate),
				align: 'right',
				width: 0.2
			},
			{
				label: periodLabel(statement.period.start, statement.period.end, fmtDate),
				align: 'right',
				width: 0.2
			},
			{ label: locale.comparisonTable.changeColumn, align: 'right', width: 0.2 }
		],
		rows: comparison.rows.map((row) => [
			categoryLabel(row.categoryName),
			row.previous === null ? '–' : fmtCents(row.previous),
			row.current === null ? '–' : fmtCents(row.current),
			changeLabel(row.previous, row.current)
		])
	};

	const taxReliefRows = statement.lines.filter((line) => line.taxRelief);
	const taxRelief: LetterBlock[] =
		taxReliefRows.length === 0
			? []
			: [
					{
						table: {
							title: locale.taxRelief.title,
							columns: [
								{ label: locale.taxRelief.columns[0], width: 0.42 },
								{ label: locale.taxRelief.columns[1], width: 0.4 },
								{ label: locale.taxRelief.columns[2], align: 'right', width: 0.18 }
							],
							rows: taxReliefRows.map((line) => {
								const info = locale.taxReliefKinds[line.taxRelief!.kind];
								return [
									lines(
										translatedCategory(line.categoryName, line.betrkvItem, locale),
										line.description !== line.categoryName ? line.description : null
									).join('\n'),
									`${info.label}\n${info.paragraph}`,
									fmtCents(line.taxRelief!.amount)
								];
							})
						}
					},
					{
						paragraph: locale.taxRelief.explanation(
							taxReliefTotals(taxReliefRows)
								.map(({ kind, amount }) => {
									const info = locale.taxReliefKinds[kind];
									return `${info.prose} ${fmtCents(amount)} (${info.paragraph})`;
								})
								.join(locale.taxRelief.and)
						)
					}
				];

	const excluded =
		statement.excluded.length > 0
			? [
					locale.excludedCosts(
						statement.excluded[0].reason,
						statement.excluded
							.map((line) => `${categoryLabel(line.categoryName)} ${fmtCents(line.amount)}`)
							.join(', ')
					)
				]
			: [];

	const period = periodLabel(statement.period.start, statement.period.end, fmtDate);

	return {
		title: locale.appendixTitle(period),
		language: locale.bcp47,
		script: locale.script,
		blocks: [
			{ paragraph: locale.bindingNotice },
			{ paragraph: intro },
			{ table: costTable },
			...(statement.translatedHeatingNotes ?? statement.heatingNotes ?? []).map((paragraph) => ({
				paragraph,
				keepTogether: true
			})),
			...co2.map((paragraph) => ({ paragraph })),
			...(statement.ownHeatingContract ? [{ paragraph: locale.ownHeatingContract }] : []),
			{ table: prepaymentTable },
			...(unpaid ? [{ paragraph: unpaid }] : []),
			{ paragraph: result },
			{ paragraph: settlement },
			...excluded.map((paragraph) => ({ paragraph })),
			...(comparisonTable ? [{ table: comparisonTable }] : []),
			...taxRelief,
			{ paragraph: locale.receiptsAndObjection }
		],
		closing: locale.closing(landlord.name)
	};
}
