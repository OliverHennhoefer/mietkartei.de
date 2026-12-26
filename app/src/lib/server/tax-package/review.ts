import { and, asc, count, eq, gte, isNull, lte, sql } from 'drizzle-orm';
import { formatDate } from '../../dates';
import { datevGapLabels } from '../../domain/datev';
import { formatCents } from '../../money';
import { datevExport, getDatevNumbers } from '../bank/datev';
import type { Database } from '../db';
import { bankTransactions, costItems, expenses, payments, properties } from '../db/schema';
import { listProperties } from '../properties';
import type { Storage } from '../storage';
import { loadTaxOverviews } from '../tax';
import { corrections } from './corrections';
import { expenseJournal } from './receipts';

type Finding = {
	group: 'DATEV' | 'Bank' | 'Belege' | 'Anlage V';
	label: string;
	message: string;
	href: string;
	/** Missing receipt with no shared invoice. The owner can attach it right on the review. */
	uploadFor?: string;
};

async function openInvoices(db: Database, accountId: string, from: string, to: string) {
	// Compare with all linked payments, including instalments in other years. Do not book the
	// invoice total a second time. Without an invoice date use the end of the service period.
	const date = sql<string>`coalesce(${costItems.invoiceDate}, ${costItems.periodEnd})`;
	const balance = sql<number>`${costItems.amount} - coalesce(sum(${expenses.amount}), 0)`;
	return db
		.select({ id: costItems.id, name: costItems.description, property: properties.name, balance })
		.from(costItems)
		.innerJoin(
			properties,
			and(eq(properties.id, costItems.propertyId), eq(properties.accountId, accountId))
		)
		.leftJoin(
			expenses,
			and(eq(expenses.costItemId, costItems.id), eq(expenses.accountId, accountId))
		)
		.where(and(eq(costItems.accountId, accountId), gte(date, from), lte(date, to)))
		.groupBy(costItems.id)
		.having(sql`${balance} <> 0`)
		.orderBy(asc(date), asc(costItems.id));
}

/** The review and the download use the same checks. Return only summary to the browser. */
export async function reviewTaxPackage(
	db: Database,
	accountId: string,
	year: number,
	storage?: Storage
) {
	const from = `${year}-01-01`;
	const to = `${year}-12-31`;
	const [objects, numbers, data, open, unpaid, changes, [outsideBank]] = await Promise.all([
		listProperties(db, accountId, { archived: true }),
		getDatevNumbers(db, accountId),
		datevExport(db, accountId, from, to),
		db
			.select({
				id: bankTransactions.id,
				name: bankTransactions.counterpartName,
				date: bankTransactions.bookingDate,
				amount: bankTransactions.amount
			})
			.from(bankTransactions)
			.where(
				and(
					eq(bankTransactions.accountId, accountId),
					eq(bankTransactions.status, 'unmatched'),
					gte(bankTransactions.bookingDate, from),
					lte(bankTransactions.bookingDate, to)
				)
			)
			.orderBy(asc(bankTransactions.bookingDate), asc(bankTransactions.id)),
		openInvoices(db, accountId, from, to),
		corrections(db, accountId, from, to),
		db
			.select({ count: count() })
			.from(payments)
			.where(
				and(
					eq(payments.accountId, accountId),
					isNull(payments.bankTransactionId),
					gte(payments.date, from),
					lte(payments.date, to)
				)
			)
	]);
	const findings: Finding[] = [];
	const datevHref = `/bank/datev?von=${from}&bis=${to}`;
	const { advisorNumber, clientNumber } = numbers;
	const invalidLength = data.uneven.length > 0 || data.accountLength > 8;
	if (data.bookings.length && (!advisorNumber || !clientNumber)) {
		findings.push({
			group: 'DATEV',
			label: 'Buchungsstapel',
			message: 'Beraternummer oder Mandantennummer fehlt. Das Paket enthält keinen Buchungsstapel.',
			href: datevHref
		});
	}
	if (invalidLength) {
		findings.push({
			group: 'DATEV',
			label: 'Kontonummern',
			message:
				'Prüfe die Kontonummern. Für den Stapel müssen alle gleich lang sein und vier bis acht Stellen haben. Das Paket enthält keinen Buchungsstapel.',
			href: datevHref
		});
	}
	const datev =
		advisorNumber && clientNumber && data.bookings.length && !invalidLength
			? { numbers: { advisorNumber, clientNumber }, data, from, to }
			: null;
	for (const row of data.skipped) {
		findings.push({
			group: 'DATEV',
			label: `${formatDate(row.date)} · ${row.counterpartName || row.bankAccount} · ${formatCents(row.amount)}`,
			message: `Fehlt im Stapel. ${datevGapLabels[row.reason]}`,
			href: `/bank?umsatz=${row.id}`
		});
	}
	for (const row of open) {
		findings.push({
			group: 'Bank',
			label: `${formatDate(row.date)} · ${row.name || 'Umsatz'} · ${formatCents(row.amount)}`,
			message: 'Umsatz zuordnen oder ignorieren.',
			href: `/bank?umsatz=${row.id}`
		});
	}

	const { journal, receipts } = await expenseJournal(
		db,
		accountId,
		{ from, to },
		datev?.data.bookings ?? [],
		storage
	);
	let withReceipt = 0;
	for (const { expense, files, booking } of journal) {
		const label = `${expense.scopeLabel} · ${formatDate(expense.date)} · ${expense.description} · ${formatCents(expense.amount)}`;
		const missing = files.filter((file) => file.missing);
		const file = missing[0] ?? files[0];
		const href =
			expense.costItemId && file?.expenseId !== expense.id
				? `/betriebskosten/belege/${expense.costItemId}`
				: `/dokumente?expenseId=${expense.id}`;
		if (files.length > missing.length) withReceipt++;
		if (!files.length) {
			findings.push({
				group: 'Belege',
				label,
				message: 'Zur Ausgabe fehlt eine Belegdatei.',
				uploadFor: expense.costItemId ? undefined : expense.id,
				href
			});
		} else if (missing.length) {
			findings.push({
				group: 'Belege',
				label,
				message: `Im Speicher fehlt die Datei „${missing.map((file) => file.name).join('“, „')}“.`,
				href
			});
		} else if (booking && !booking.receiptGuid) {
			findings.push({
				group: 'Belege',
				label,
				message:
					files.length > 1
						? 'Mehrere Dateien. Bitte den passenden Beleg in DATEV selbst zuordnen.'
						: 'Für dieses Dateiformat gibt es keinen DATEV-Beleglink.',
				href
			});
		}
		if (!expense.propertyId && !expense.unitId) {
			findings.push({
				group: 'Anlage V',
				label,
				message:
					'Die Ausgabe für den gesamten Bestand fehlt in den Anlagen V. Prüfe die Aufteilung.',
				href: expense.bankTransactionId
					? `/bank?umsatz=${expense.bankTransactionId}`
					: `/auswertung/ausgaben?jahr=${year}&bearbeiten=${expense.id}`
			});
		}
	}
	for (const item of unpaid) {
		findings.push({
			group: 'Belege',
			label: `${item.property} · ${item.name}`,
			message: `Beleg und verknüpfte Zahlungen weichen um ${formatCents(item.balance)} ab.`,
			href: `/betriebskosten/belege/${item.id}`
		});
	}

	const reports = await loadTaxOverviews(db, accountId, objects, year);
	for (const { property, page } of reports) {
		for (const finding of page.findings) {
			// Portfolio expenses are already listed individually above.
			if (finding.code === 'portfolio-expenses') continue;
			findings.push({
				group: 'Anlage V',
				label: property.name,
				message: finding.message,
				href: `/objekte/${property.id}/steuer?jahr=${year}`
			});
		}
	}
	const summary = {
		year,
		findings,
		properties: objects.length,
		expenses: journal.length,
		withReceipt,
		files: receipts.length,
		bookings: datev?.data.bookings.length ?? 0,
		linked: journal.filter(({ booking }) => booking?.receiptGuid).length,
		manualExpenses: journal.filter(({ expense }) => !expense.bankTransactionId).length,
		manualPayments: outsideBank.count,
		corrections: changes.count
	};
	return { summary, datev, journal, receipts, reports, changes };
}

export type TaxPackage = Awaited<ReturnType<typeof reviewTaxPackage>>;
