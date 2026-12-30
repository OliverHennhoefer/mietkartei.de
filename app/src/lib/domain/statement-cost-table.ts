import { formatDate, type IsoDate } from '../dates';
import { formatCents, proRata } from '../money';
import type { LetterAppendix, PdfTable } from './letters';
import type { CostLine, LeaseStatement, StatementReceipt } from './statement';

export type CostTableLabels = {
	title: string;
	columns: [string, string, string, string];
	betrkvRef: (item: number) => string;
	hoaTotal: (amount: string) => string;
	hoaShare: (amount: string) => string;
	total: string;
	count: (count: number) => string;
	seeReceipts: string;
	receiptTitle: string;
	receiptIntro: (start: string, end: string) => string;
	receiptColumns: [string, string, string, string, string, string];
	days: (receipt: StatementReceipt) => string;
	agreedShare: string;
	consumedPart: string;
	partialAmount: string;
};

const german: CostTableLabels = {
	title: 'Kostenaufstellung',
	columns: ['Kostenart', 'Gesamtkosten', 'Umlageschlüssel', 'Ihr Anteil'],
	betrkvRef: (item) => `§ 2 Nr. ${item} BetrKV`,
	hoaTotal: (amount) => `${amount} WEG`,
	hoaShare: (amount) => `Anteil ${amount}`,
	total: 'Summe',
	count: (count) => `${count} Belege`,
	seeReceipts: 'Anteile je Beleg siehe Anlage',
	receiptTitle: 'Anlage: Belegübersicht',
	receiptIntro: (start, end) =>
		`Die Spalte „Tage“ zeigt, wie viele Tage des Belegzeitraums in den Abrechnungszeitraum vom ${start} bis ${end} fallen. Unter „Kosten im Zeitraum“ steht der Betrag, der aus diesem Beleg in die Gesamtkosten eingeht.`,
	receiptColumns: [
		'Kostenart und Beleg',
		'Zeitraum',
		'Rechnungs-\nbetrag',
		'Tage',
		'Kosten im Zeitraum',
		'Ihr Anteil'
	],
	days: ({ periodDays, days }) => `${periodDays} von ${days}`,
	agreedShare: 'vereinbarter Anteil',
	consumedPart: 'davon verbraucht',
	partialAmount: 'Teilbetrag'
};

type CostTableFormat = {
	labels: CostTableLabels;
	money: (amount: number) => string;
	date: (date: IsoDate) => string;
	category: (line: CostLine) => string;
};

/** Keep the frozen lines intact for the portal, CO2 disclosure and § 35a certificate. */
function costGroups(statement: LeaseStatement): CostLine[][] {
	if (statement.costTableVersion !== 2) return statement.lines.map((line) => [line]);
	const groups: CostLine[][] = [];
	const byKey = new Map<number | string, CostLine[]>();
	for (const line of statement.lines) {
		const group = line.costGroup;
		if (!group) {
			groups.push([line]);
			continue;
		}
		const key =
			'id' in group ? group.id : JSON.stringify([group.categoryId, group.keyId, group.circleId]);
		const existing = byKey.get(key);
		if (existing) existing.push(line);
		else {
			const rows = [line];
			byKey.set(key, rows);
			groups.push(rows);
		}
	}
	// Keep receipt order within a number, put custom categories without a number last.
	const order = (line: CostLine) => line.betrkvItem ?? Number.MAX_SAFE_INTEGER;
	return groups.sort(([a], [b]) => order(a) - order(b));
}

function lines(...values: (string | null)[]): string {
	return values.filter((value) => value?.trim()).join('\n');
}

function allocation(line: CostLine, translate: boolean, grouped = false) {
	const key = (translate && line.translatedKey) || {
		name: line.keyName,
		total: line.keyTotal,
		share: line.share
	};
	if (!grouped) return key;
	// All 90 days of one invoice and all 275 days of the next have the same weight.
	const fullShare = translate ? line.costGroup?.translatedFullShare : line.costGroup?.fullShare;
	return { ...key, share: fullShare ?? key.share };
}

/** Add only the already allocated cents of this lease. A new distribution of the group total
 * would shift rounding remainders between tenants. */
function sum(lines: CostLine[], column: 'itemTotal' | 'amount'): number {
	return lines.reduce((total, line) => total + line[column], 0);
}

/** Both languages use the same groups and the same decision to show each receipt's key. */
export function statementCostTables(
	statement: LeaseStatement,
	translation?: CostTableFormat
): { table: PdfTable; appendix?: LetterAppendix } {
	const { labels, money, date, category } = translation ?? {
		labels: german,
		money: formatCents,
		date: formatDate,
		category: (line: CostLine) => line.categoryName
	};
	const groups = costGroups(statement);
	const details = new Set<CostLine>();
	const summaryShare = (line: CostLine) => line.costGroup?.fullShare ?? line.share;
	const table: PdfTable = {
		title: labels.title,
		columns: [
			{ label: labels.columns[0], width: 0.28 },
			{ label: labels.columns[1], align: 'right', width: 0.18 },
			{ label: labels.columns[2], width: 0.36 },
			{ label: labels.columns[3], align: 'right', width: 0.18 }
		],
		rows: groups.map((group) => {
			const [line] = group;
			const grouped = group.length > 1;
			const total = sum(group, 'itemTotal');
			const key = allocation(line, !!translation, grouped);
			const varies = group.some(
				(entry) => entry.keyTotal !== line.keyTotal || summaryShare(entry) !== summaryShare(line)
			);
			if (varies) group.forEach((entry) => details.add(entry));
			return [
				lines(
					grouped ? `${category(line)} (${labels.count(group.length)})` : category(line),
					line.betrkvItem ? labels.betrkvRef(line.betrkvItem) : null,
					!grouped && line.description !== line.categoryName ? line.description : null
				),
				lines(
					line.association ? labels.hoaTotal(money(line.association.total)) : null,
					line.association ? labels.hoaShare(money(total)) : money(total),
					line.allocated !== line.itemTotal
						? `− ${money(line.itemTotal - line.allocated)} CO2\n= ${money(line.allocated)}`
						: null
				),
				varies ? `${key.name}\n${labels.seeReceipts}` : `${key.name}: ${key.total}\n${key.share}`,
				money(sum(group, 'amount'))
			];
		}),
		footer: [labels.total, '', '', money(statement.costsTotal)]
	};

	const prorated = statement.lines.some(
		({ receipt }) => receipt && receipt.periodDays < receipt.days
	);
	if (statement.costTableVersion !== 2 || (!prorated && groups.length === statement.lines.length)) {
		return { table };
	}

	// The heating and lighting portions can share an invoice. List its face value just once,
	// with only the portions included in this lease. Opening stock is not a receipt.
	const receipts = new Map<string, CostLine[]>();
	for (const line of groups.flat()) {
		if (!line.receipt) continue;
		const id = line.receiptId ?? line.itemId;
		const parts = receipts.get(id);
		if (parts) parts.push(line);
		else receipts.set(id, [line]);
	}
	const [description, period, face, days, cost, share] = labels.receiptColumns;
	const overview: PdfTable = {
		columns: [
			{ label: description, width: 0.26 },
			{ label: period, width: 0.15 },
			{ label: face, width: 0.15, align: 'right' },
			{ label: days, width: 0.14, align: 'right' },
			{ label: cost, width: 0.15, align: 'right' },
			{ label: share, width: 0.15, align: 'right' }
		],
		rows: Array.from(receipts.values(), (parts) => {
			const [line] = parts;
			const receipt = line.receipt!;
			const name = receipt.description ?? line.description;
			const key = allocation(line, !!translation);
			const costInPeriod = sum(parts, 'itemTotal');
			const adjusted = costInPeriod !== proRata(receipt.amount, receipt.periodDays, receipt.days);
			const note = adjusted
				? line.association?.agreed
					? labels.agreedShare
					: parts.some((part) => part.co2?.fromStock)
						? labels.consumedPart
						: labels.partialAmount
				: null;
			return [
				lines(
					parts.map(category).join(' / '),
					name !== line.categoryName ? name : null,
					details.has(line) ? `${key.name}: ${key.total}\n${key.share}` : null
				),
				`${date(receipt.start)} – ${date(receipt.end)}`,
				money(receipt.amount),
				labels.days(receipt),
				lines(money(costInPeriod), note),
				money(sum(parts, 'amount'))
			];
		})
	};
	return {
		table,
		appendix: {
			title: labels.receiptTitle,
			blocks: [
				{
					paragraph: labels.receiptIntro(date(statement.period.start), date(statement.period.end))
				},
				{ table: overview }
			]
		}
	};
}
