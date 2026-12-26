import { csvText as text, formatCsv } from '../../csv';
import { formatDate, formatDateTime } from '../../dates';
import { pluralize } from '../../format';
import { expenseCategoryLabels } from '../../labels';
import { formatCents, formatCentsPlain } from '../../money';
import type { Report } from '../pdf';
import type { Receipt } from './receipts';
import type { TaxPackage } from './review';

export function overviewReport({ summary, datev }: TaxPackage, createdAt: Date): Report {
	const {
		year,
		findings,
		bookings,
		properties,
		linked,
		expenses,
		files,
		corrections,
		manualPayments,
		manualExpenses
	} = summary;
	const blocks: Report['blocks'] = [
		{
			paragraph: `Anlage V für ${pluralize(properties, 'Objekt', 'Objekte')} als PDF und CSV. Das Belegjournal führt ${pluralize(expenses, 'Ausgabe', 'Ausgaben')} nach Zahlungsdatum auf. ${pluralize(files, 'Originaldatei', 'Originaldateien')} im Paket. Jede Datei ist auch bei mehreren Zahlungen nur einmal enthalten.`
		},
		{
			paragraph: datev
				? `DATEV enthält ${pluralize(bookings, 'Buchung', 'Buchungen')} aus zugeordneten Bankumsätzen. Den EXTF-Buchungsstapel nur einmal einlesen. Vor einem erneuten Import frühere Übergaben abgleichen.`
				: 'Dieses Paket enthält keinen DATEV-Buchungsstapel.'
		}
	];
	if (manualExpenses || manualPayments) {
		blocks.push({
			paragraph: `Ohne Bankumsatz erfasst sind ${pluralize(manualExpenses, 'Ausgabe', 'Ausgaben')} und ${pluralize(manualPayments, 'Mietzahlung', 'Mietzahlungen')}. Die Steuerübersichten berücksichtigen auch Zahlungen außerhalb des DATEV-Stapels.`
		});
	}
	if (linked)
		blocks.push({
			paragraph: `${pluralize(linked, 'Buchung verweist', 'Buchungen verweisen')} auf Belege.zip. Diese innere ZIP-Datei unverändert über den DATEV Belegtransfer einspielen.`
		});
	if (corrections)
		blocks.push({
			paragraph:
				'Das Stornoprotokoll zeigt aufgehobene Bankzuordnungen und stornierte Sollstellungen. Der Stapel enthält den aktuellen Stand. Bereits importierte Buchungen müssen in der Kanzlei abgeglichen werden.'
		});
	if (findings.length) {
		blocks.push({
			table: {
				title: `Offene Punkte (${findings.length})`,
				columns: [
					{ label: 'Bereich', width: 0.15 },
					{ label: 'Position', width: 0.35 },
					{ label: 'Bitte prüfen' }
				],
				rows: findings.map((item) => [item.group, item.label, item.message])
			}
		});
	} else {
		blocks.push({
			paragraph:
				'Die Prüfung der in mietkartei erfassten Daten ergab keine offenen Punkte. Nicht erfasste Buchungen und Belege können fehlen.'
		});
	}
	return {
		title: `Steuerberaterpaket ${year}`,
		subtitle: [`Gesamter Bestand · Stand ${formatDateTime(createdAt)}`],
		blocks
	};
}

function path(file: Receipt) {
	if (file.missing) return 'Datei fehlt';
	return `${file.guid ? 'Belege.zip' : 'Originale'}/${file.filename}`;
}

export function journalCsv({ journal }: TaxPackage) {
	return formatCsv([
		[
			'Zahlungstag',
			'Objekt oder Einheit',
			'Kategorie',
			'Ausgabe',
			'Betrag in EUR',
			'Ausgabe-ID',
			'Bankumsatz-ID',
			'Beleg-ID',
			'Konto',
			'Gegenkonto',
			'EXTF-Zeile',
			'Beleglink (GUID)',
			'Originalnamen',
			'Dateien im Paket'
		],
		...journal.map(({ expense, booking, line, files }) => [
			expense.date,
			text(expense.scopeLabel),
			expenseCategoryLabels[expense.category],
			text(expense.description),
			formatCentsPlain(expense.amount),
			text(expense.id),
			text(expense.bankTransactionId ?? ''),
			text(expense.costItemId ?? ''),
			booking?.account ?? '',
			booking?.contraAccount ?? '',
			String(line ?? ''),
			booking?.receiptGuid ?? '',
			text(files.map((file) => file.name).join('\n')),
			files.map(path).join('\n')
		])
	]);
}

export function journalReport({ summary, journal }: TaxPackage): Report {
	return {
		title: `Belegjournal ${summary.year}`,
		subtitle: ['Ausgaben nach Zahlungstag · Erstattungen mit Minuszeichen'],
		blocks: [
			{
				table: {
					columns: [
						{ label: 'Datum', width: 0.15 },
						{ label: 'Objekt und Ausgabe', width: 0.34 },
						{ label: 'Betrag', align: 'right', width: 0.19 },
						{ label: 'Datei und EXTF-Zeile' }
					],
					rows: journal.map(({ expense, files, line }) => [
						formatDate(expense.date),
						`${expense.scopeLabel}\n${expense.description}\n${expenseCategoryLabels[expense.category]}`,
						formatCents(expense.amount),
						[files.map(path).join('\n') || 'Keine Datei', line ? `Zeile ${line}` : '']
							.filter(Boolean)
							.join('\n')
					]),
					footer: [
						'',
						'Summe der Ausgaben',
						formatCents(journal.reduce((total, { expense }) => total + expense.amount, 0)),
						''
					]
				}
			}
		]
	};
}

export function correctionsCsv({ changes }: TaxPackage) {
	const status = { unmatched: 'offen', matched: 'zugeordnet', ignored: 'ignoriert' };
	return formatCsv([
		[
			'Art',
			'Zeitpunkt (UTC)',
			'Buchungstag, Fälligkeit oder Monat',
			'Ursprungs-ID',
			'Ursprungsbetrag in EUR',
			'Storno-ID',
			'Stornobetrag in EUR',
			'Abrechnung alt',
			'Abrechnung Storno',
			'Status oder Objekt',
			'Vorgang'
		],
		...changes.bank.map((row) => [
			row.action === 'undo' ? 'Zuordnung aufgehoben' : 'Zugeordnet',
			row.at.toISOString(),
			row.date,
			text(row.id),
			formatCentsPlain(row.amount),
			row.action === 'undo' ? text(row.eventId) : '',
			'',
			'',
			'',
			status[row.status],
			text(row.summary)
		]),
		...changes.charges.map((row) => [
			'Sollstellung storniert',
			row.at.toISOString(),
			row.date,
			text(row.originalId),
			formatCentsPlain(row.originalAmount),
			text(row.id),
			formatCentsPlain(row.amount),
			text(row.originalStatement ?? ''),
			text(row.statement ?? ''),
			text(`${row.property} · ${row.unit}`),
			text(row.note ?? '')
		])
	]);
}
