import { fail, redirect } from '@sveltejs/kit';
import { count, eq } from 'drizzle-orm';
import { daysBetween, formatDate, localMinute } from '#lib/dates.ts';
import { parseTask, type TaskFormErrors } from '#lib/forms/tasks.ts';
import { instalmentReviewHref } from '#lib/arrears-summary.ts';
import { formatCents } from '#lib/money.ts';
import { appointmentLabel, upcomingAppointmentDays } from '#lib/server/appointments.ts';
import { listBankAccounts } from '#lib/server/bank/accounts.ts';
import { bankSyncOffered, connectionActive, listConnections } from '#lib/server/bank/sync.ts';
import { serviceProviderOptions } from '#lib/server/service-providers.ts';
import { countUnmatched } from '#lib/server/bank/transactions.ts';
import { costCategories } from '#lib/server/db/schema.ts';
import { deadlineRange } from '#lib/server/deadline-reminders.ts';
import { listDeadlines } from '#lib/server/deadlines.ts';
import { countReceiptDrafts } from '#lib/server/documents.ts';
import { leaseLabel, listLeases, listUnitsWithProperty } from '#lib/server/leases.ts';
import { lettingLabel, lettingSuggestions, listLettings } from '#lib/server/lettings.ts';
import { listBalances, type LeaseBalance } from '#lib/server/ledger.ts';
import { listProperties } from '#lib/server/properties.ts';
import { auditContext, requireAccount } from '#lib/server/session.ts';
import {
	createTask,
	deleteTask,
	getTask,
	listTasks,
	setDone,
	taskExpenses,
	updateTask,
	type TaskError
} from '#lib/server/tasks.ts';
import { leaseTenantName } from '#lib/domain/addressee.ts';
import { inquiryLabels } from '#lib/domain/tenant-portal.ts';
import { countOpenInquiries } from '#lib/server/portal-statements.ts';
import { pluralize } from '#lib/format.ts';
import { listTenants } from '#lib/server/tenants.ts';
import { countMeterReports } from '#lib/server/tenant-portal.ts';
import { taskTemplates } from '#lib/task-templates.ts';
import type { Actions, PageServerLoad } from './$types';

// The start page: the first-run checklist until the account has a lease and a bank account, then
// the next deadlines, and everything that needs doing: the user's own tasks, with reminders that
// follow from the data (arrears, unmatched bank transactions, statements not loaded, vacant
// units, units that become free and open lettings). listBalances syncs the rent charges first, so the arrears are current when the page opens
// (the same as /mietkonto does).

export type FirstRun = {
	properties: boolean;
	units: boolean;
	tenants: boolean;
	leases: boolean;
	bankAccounts: boolean;
	/**
	 * The default cost categories are created when a Betriebskosten page is first opened, or with
	 * the demo data.
	 */
	categories: boolean;
	/** Where "Einheit anlegen" leads: the first property's page, which has the unit form. */
	firstPropertyId: string | null;
};

export type Reminder = {
	/** Unique within the list: the kind and what it is about. */
	id: string;
	kind:
		| 'receipt'
		| 'arrears'
		| 'bank'
		| 'bank_import'
		| 'vacancy'
		| 'letting'
		| 'portal'
		| 'appointment';
	title: string;
	detail?: string;
	/** Cents, for the arrears. */
	amount?: number;
	href: string;
};

/** Days after the newest transaction of a bank account until its statements count as not loaded. */
const STATEMENT_DAYS = 30;
/** Vacant units listed one by one. */
const VACANT_LISTED = 5;

const linkErrors = {
	'unknown-property': 'Dieses Objekt gibt es nicht.',
	'unknown-lease': 'Diesen Mietvertrag gibt es nicht.',
	'unknown-service-provider': 'Diesen Dienstleister gibt es nicht.',
	'provider-required': 'Wähle für den erteilten Auftrag einen Dienstleister.',
	'unknown-equipment': 'Diese Aufgabe gehört zu einem Gerät. Behalte das zugehörige Objekt bei.',
	'before-installation': 'Die Wartung kann nicht vor dem Einbau liegen.',
	'unknown-expense':
		'Eine der Ausgaben gibt es nicht mehr, oder sie gehört inzwischen zu einer anderen Aufgabe.',
	missing: 'Diese Aufgabe gibt es nicht.'
};

/** The field a refusal of the server module belongs to. */
function refusal(reason: TaskError): TaskFormErrors {
	if (reason === 'before-installation') return { dueDate: linkErrors[reason] };
	if (reason === 'unknown-service-provider' || reason === 'provider-required')
		return { serviceProviderId: linkErrors[reason] };
	return { link: linkErrors[reason] };
}

export const load: PageServerLoad = async ({ locals, url, cookies }) => {
	const accountId = requireAccount(locals);
	// ?vorlage=<key> fills the create form from a template.
	const template = taskTemplates.find((entry) => entry.key === url.searchParams.get('vorlage'));
	// ?bearbeiten=<id> opens the task in the edit dialog.
	const editId = url.searchParams.get('bearbeiten');
	const editing = editId ? ((await getTask(locals.db, accountId, editId)) ?? null) : null;
	const minute = localMinute();
	const date = minute.slice(0, 10);
	const { months, to } = deadlineRange(url, cookies, date);
	const [
		deadlines,
		tasks,
		properties,
		leases,
		tenants,
		units,
		balances,
		unmatched,
		bankAccounts,
		[categories],
		connections,
		serviceProviders,
		editingExpenses,
		lettings,
		suggestions
	] = await Promise.all([
		listDeadlines(locals.db, accountId, { today: date, to, reminders: 'visible' }),
		listTasks(locals.db, accountId),
		listProperties(locals.db, accountId, { archived: true }),
		listLeases(locals.db, accountId),
		listTenants(locals.db, accountId, { archived: true }),
		listUnitsWithProperty(locals.db, accountId, { archived: true }),
		listBalances(locals.db, accountId),
		countUnmatched(locals.db, accountId),
		listBankAccounts(locals.db, accountId),
		locals.db
			.select({ value: count() })
			.from(costCategories)
			.where(eq(costCategories.accountId, accountId)),
		// A Bankabruf the account no longer gets fetches nothing, so its statements are reminded.
		bankSyncOffered(locals.db, accountId).then((offered) =>
			offered ? listConnections(locals.db, accountId) : []
		),
		serviceProviderOptions(locals.db, accountId),
		editing ? taskExpenses(locals.db, accountId, editing, date) : null,
		listLettings(locals.db, accountId),
		lettingSuggestions(locals.db, accountId)
	]);

	const [meterReports, inquiries, draftCount, appointmentDays] = await Promise.all([
		countMeterReports(locals.db, accountId),
		countOpenInquiries(locals.db, accountId),
		countReceiptDrafts(locals.db, accountId),
		upcomingAppointmentDays(locals.db, accountId, minute)
	]);
	// Active and upcoming leases already cover their units, so they do not ask for a new lease.
	const occupied = new Set(
		leases
			.filter((lease) => lease.active || lease.upcoming)
			.flatMap((lease) => [lease.unitId, ...lease.extraUnits.map((unit) => unit.id)])
	);
	// Archived properties (sold) count for the first steps, but not as vacancy.
	const vacant = units.filter((row) => !row.property.archivedAt && !occupied.has(row.unit.id));
	const firstRun: FirstRun = {
		properties: properties.length > 0,
		units: units.length > 0,
		tenants: tenants.length > 0,
		leases: leases.length > 0,
		bankAccounts: bankAccounts.length > 0,
		categories: categories.value > 0,
		firstPropertyId: properties[0]?.id ?? null
	};
	const settingUp = !firstRun.leases || !firstRun.bankAccounts;
	// Automatic reminders: what the data says needs doing now. They sit in the task list without a
	// checkbox and go away once the matter is handled where they link to. While setting up, the
	// first-run checklist stands in for them.
	const reminders: Reminder[] = [];
	// Review each disputed agreement once, even before bank setup. Only the remaining
	// leases contribute to the ordinary arrears reminder and its count.
	const arrears: LeaseBalance[] = [];
	for (const balance of balances) {
		if (!balance.instalmentReview) {
			if (balance.overdue > 0) arrears.push(balance);
			continue;
		}
		const lease = leases.find((row) => row.id === balance.leaseId);
		if (!lease) continue;
		reminders.push({
			id: `instalment:${lease.id}`,
			kind: 'arrears',
			title: `Ratenvereinbarung prüfen · ${leaseLabel(lease)}`,
			detail: [
				leaseTenantName(lease.tenants),
				`Vorläufiger Rückstand ${formatCents(balance.overdue)}`
			]
				.filter(Boolean)
				.join(' · '),
			href: instalmentReviewHref(lease.id)
		});
	}
	for (const { id, title, propertyId, day, from, to, bookings } of appointmentDays) {
		const property = properties.find((row) => row.id === propertyId) ?? null;
		reminders.push({
			id: `appointment:${id}:${day}`,
			kind: 'appointment',
			title: `${day === date ? 'Heute' : 'Morgen'} · ${appointmentLabel({ title, property })}`,
			detail: `${from}–${to} Uhr · ${pluralize(bookings, 'Buchung', 'Buchungen')}`,
			href: `/fristen/termine/${id}?tag=${day}#tag-${day}`
		});
	}
	if (draftCount > 0) {
		reminders.push({
			id: 'receipt',
			kind: 'receipt',
			title: draftCount === 1 ? '1 Beleg prüfen' : `${draftCount} Belege prüfen`,
			href: '/betriebskosten/belege/eingang'
		});
	}
	// Actual tenant messages need attention even before the landlord sets up a bank account.
	for (const inquiry of inquiries) {
		const lease = leases.find((row) => row.id === inquiry.leaseId);
		if (!lease) continue;
		reminders.push({
			id: `inquiry:${lease.id}:${inquiry.kind}`,
			kind: 'portal',
			title: `${inquiryLabels[inquiry.kind]} zur Abrechnung prüfen · ${leaseTenantName(lease.tenants) || leaseLabel(lease)}`,
			detail: `${pluralize(inquiry.count, 'offenes Anliegen', 'offene Anliegen')} · ${leaseLabel(lease)}`,
			href: `/vertraege/${lease.id}/mieterportal#abrechnungen`
		});
	}
	if (!settingUp) {
		// Zählerstände the tenants sent through the Mieterportal wait to be taken over.
		for (const report of meterReports) {
			const lease = leases.find((row) => row.id === report.leaseId);
			if (!lease) continue;
			reminders.push({
				id: `portal:${lease.id}`,
				kind: 'portal',
				title: `Gemeldete Zählerstände prüfen: ${leaseTenantName(lease.tenants) || leaseLabel(lease)}`,
				detail: `${pluralize(report.count, 'Zählerstand', 'Zählerstände')} aus dem Mieterportal, ${leaseLabel(lease)}`,
				href: `/vertraege/${lease.id}/mieterportal`
			});
		}
		if (arrears.length > 0) {
			reminders.push({
				id: 'arrears',
				kind: 'arrears',
				title: `Rückstände bei ${pluralize(arrears.length, 'Mietvertrag', 'Mietverträgen')}`,
				detail: arrears
					.map((balance) => leases.find((lease) => lease.id === balance.leaseId))
					.map((lease) => (lease ? leaseTenantName(lease.tenants) || leaseLabel(lease) : ''))
					.filter(Boolean)
					.join(' · '),
				amount: arrears.reduce((sum, balance) => sum + balance.overdue, 0),
				href: '/mietkonto?filter=rueckstaende'
			});
		}
		if (unmatched > 0) {
			reminders.push({
				id: 'bank',
				kind: 'bank',
				title: `${pluralize(unmatched, 'Bankumsatz', 'Bankumsätze')} zuordnen`,
				detail:
					'Mietzahlungen und Ausgaben, die noch keinem Mietvertrag oder keiner Kostenart zugeordnet sind',
				href: '/bank'
			});
		}
		// A bank account whose newest transaction is over a month old: its statements are not loaded.
		// One the Bankabruf fetches on its own needs nothing, unless its authorization ran out.
		const now = new Date();
		for (const bankAccount of bankAccounts) {
			const connection = connections.find((row) => row.bankAccountId === bankAccount.id);
			const fetching = connection !== undefined && connectionActive(connection, now);
			if (fetching) continue;
			if (connection?.sessionId) {
				reminders.push({
					id: `bank_import:${bankAccount.id}`,
					kind: 'bank_import',
					title: `Bankabruf erneuern: ${bankAccount.name}`,
					detail: 'Die Freigabe bei der Bank ist abgelaufen, neue Umsätze kommen nicht mehr an.',
					href: `/bank/konten/${bankAccount.id}/abruf`
				});
				continue;
			}
			const latest = bankAccount.lastBookingDate;
			if (bankAccount.fromProfile && !latest && !bankAccount.lastImportAt) continue;
			if (latest && daysBetween(latest, date) <= STATEMENT_DAYS) continue;
			reminders.push({
				id: `bank_import:${bankAccount.id}`,
				kind: 'bank_import',
				title: `Kontoauszug laden: ${bankAccount.name}`,
				detail: latest
					? `Der letzte Umsatz ist vom ${formatDate(latest)}.`
					: 'Auf diesem Konto sind noch keine Umsätze.',
				href: `/bank/import?konto=${encodeURIComponent(bankAccount.id)}`
			});
		}
		// A vacant unit asks for its lease; past five, one row leads to the rest.
		for (const row of vacant.slice(0, VACANT_LISTED)) {
			reminders.push({
				id: `vacancy:${row.unit.id}`,
				kind: 'vacancy',
				title: `Mietvertrag anlegen: ${row.unit.name} · ${row.property.name}`,
				detail: 'Die Einheit steht leer.',
				href: `/vertraege/neu?unitId=${row.unit.id}`
			});
		}
		// Neuvermietung has no section of its own: a letting is rare, so it shows up here while it
		// matters, from the lease that ends until the Zusage.
		for (const { unit, property, freeFrom } of suggestions) {
			if (!freeFrom) continue;
			reminders.push({
				id: `letting:${unit.id}`,
				kind: 'letting',
				title: `Neuvermietung anlegen: ${lettingLabel({ unit, property })}`,
				detail: `Frei ab ${formatDate(freeFrom)}. Sammle Interessenten und ihre Selbstauskunft.`,
				href: `/vermietung/neu?unitId=${unit.id}`
			});
		}
		for (const letting of lettings.filter((row) => row.closedAt === null)) {
			reminders.push({
				id: `letting:${letting.id}`,
				kind: 'letting',
				title: `Neuvermietung: ${lettingLabel(letting)}`,
				detail: letting.total
					? pluralize(letting.total, 'Mietinteressent', 'Mietinteressenten')
					: 'Noch keine Mietinteressenten eingetragen.',
				href: `/vermietung/${letting.id}`
			});
		}
		if (vacant.length > VACANT_LISTED) {
			reminders.push({
				id: 'vacancy',
				kind: 'vacancy',
				title: `${pluralize(vacant.length - VACANT_LISTED, 'weitere Einheit', 'weitere Einheiten')} ohne Mietvertrag`,
				href: '/objekte'
			});
		}
	}
	return {
		today: date,
		months,
		reminders,
		firstRun: settingUp ? firstRun : null,
		template: template
			? {
					key: template.key,
					title: template.title,
					category: template.category,
					repeatMonths: String(template.repeatMonths),
					note: template.note
				}
			: null,
		editing,
		// The banner at the top: the deadlines of the next two weeks and those overdue, at least the
		// next one, at most three. The whole list is on /fristen.
		upcoming: deadlines
			.filter(
				(deadline, index) =>
					index === 0 || deadline.overdue || daysBetween(date, deadline.date) <= 14
			)
			.slice(0, 3),
		editingExpenses,
		open: tasks.open,
		done: tasks.done,
		// Archived properties only for the task in the edit dialog that is linked to one.
		properties: properties
			.filter((property) => !property.archivedAt || property.id === editing?.propertyId)
			.map((property) => ({ id: property.id, name: property.name })),
		leases: leases.map((lease) => ({
			id: lease.id,
			label: leaseLabel(lease),
			active: lease.active
		})),
		serviceProviders
	};
};

export const actions: Actions = {
	create: async ({ request, locals }) => {
		const result = parseTask(await request.formData());
		if (!result.ok) return fail(400, { errors: result.errors, values: result.values });
		const created = await createTask(locals.db, auditContext(locals), result.data);
		if (!created.ok) {
			return fail(400, { errors: refusal(created.reason), values: result.values });
		}
		return { created: result.data.title };
	},
	done: async ({ request, locals }) => {
		const form = await request.formData();
		const id = String(form.get('id') ?? '');
		const done = form.get('done') === 'true';
		if (!(await setDone(locals.db, auditContext(locals), id, done))) {
			return fail(404, { message: 'Diese Aufgabe gibt es nicht.' });
		}
		return { toggled: id };
	},
	update: async ({ request, locals }) => {
		const form = await request.formData();
		const id = String(form.get('id') ?? '');
		const result = parseTask(form);
		if (!result.ok) {
			return fail(400, { edit: true, errors: result.errors, values: result.values });
		}
		// The edit dialog lists the expenses that can be linked; the checked ones are linked.
		const expenseIds = form.has('expenses')
			? form.getAll('expenseId').map((value) => String(value))
			: undefined;
		const updated = await updateTask(locals.db, auditContext(locals), id, result.data, expenseIds);
		if (!updated.ok) {
			if (updated.reason === 'missing') return fail(404, { message: linkErrors.missing });
			if (updated.reason === 'unknown-expense') {
				return fail(400, {
					edit: true,
					message: linkErrors[updated.reason],
					values: result.values
				});
			}
			return fail(400, {
				edit: true,
				errors: refusal(updated.reason),
				values: result.values
			});
		}
		redirect(303, '/aufgaben');
	},
	delete: async ({ request, locals }) => {
		const form = await request.formData();
		const id = String(form.get('id') ?? '');
		if (!(await deleteTask(locals.db, auditContext(locals), id))) {
			return fail(404, { message: 'Diese Aufgabe gibt es nicht.' });
		}
		redirect(303, '/aufgaben');
	}
};
