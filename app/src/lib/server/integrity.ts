import { is, sql, type SQL } from 'drizzle-orm';
import { getTableConfig, SQLiteSyncDialect, SQLiteTable } from 'drizzle-orm/sqlite-core';
import type { Database } from './db';
import * as schema from './db/schema';
import { leases, loans, operatingCostStatements } from './db/schema';

// The rules of the data that the schema cannot express, as SQL. The write paths keep them (leases
// and statements share the two overlap conditions below), and integrityProblems checks a whole
// database against them: the unit tests after deleting and changing records, the demo seed, the
// migration rehearsal on a copy of production and the nightly check of the hosted databases
// (scripts/check-integrity.ts, .github/workflows/integrity.yml). It imports nothing but the
// schema, so that script can run it outside the app.

export function invalidLoanDates(): SQL {
	return sql`(${loans.settledDate} < ${loans.disbursementDate} or exists (
		select 1 from loans p where p.id = ${loans.replacesLoanId}
			and (p.settled_date is not null or p.disbursement_date >= ${loans.disbursementDate})
	))`;
}

export function invalidRoomLease(): SQL {
	return sql`${leases.roomId} is not null and not exists (
 select 1 from unit_rooms r join units u on u.id = r.unit_id
 where r.id = ${leases.roomId} and r.unit_id = ${leases.unitId} and r.account_id = ${leases.accountId}
 and u.kind = 'apartment' and r.start_date <= ${leases.startDate}
 and coalesce(r.end_date,'9999-12-31') >= coalesce(${leases.endDate},'9999-12-31')
 )`;
}

/**
 * The SQL condition that the lease row of the surrounding query shares a day and a unit (as main
 * or extra unit, on either side) with another lease of its account. Shared with integrityProblems.
 */
export function overlapsOtherLease(): SQL {
	const lease = leases;
	return sql`exists (
		select 1 from leases other
		where other.account_id = ${lease.accountId} and other.id <> ${lease.id}
			and other.start_date <= coalesce(${lease.endDate}, '9999-12-31')
			and ${lease.startDate} <= coalesce(other.end_date, '9999-12-31')
			and (
				(other.unit_id = ${lease.unitId}
    and (other.room_id is null or ${lease.roomId} is null or other.room_id = ${lease.roomId}))
				or other.unit_id in (select own.unit_id from lease_units own where own.lease_id = ${lease.id})
				or ${lease.unitId} in (select theirs.unit_id from lease_units theirs where theirs.lease_id = other.id)
				or exists (
					select 1 from lease_units own join lease_units theirs on theirs.unit_id = own.unit_id
					where own.lease_id = ${lease.id} and theirs.lease_id = other.id
				)
			)
	)`;
}

/**
 * The SQL condition that the statement row of the surrounding query shares a month with a
 * statement of another period of its property; versions of the same period are corrections.
 * Shared with integrityProblems.
 */
export function overlapsOtherPeriod(): SQL {
	const statement = operatingCostStatements;
	return sql`exists (
		select 1 from operating_cost_statements other
		where other.account_id = ${statement.accountId}
			and other.property_id = ${statement.propertyId}
			and other.id <> ${statement.id}
			and not (other.period_start = ${statement.periodStart} and other.period_end = ${statement.periodEnd})
			and other.period_start <= ${statement.periodEnd}
			and ${statement.periodStart} <= other.period_end
	)`;
}

/** One check: what is wrong when the query counts more than zero rows (as `value`). */
export interface IntegrityCheck {
	problem: string;
	query: SQL;
}

/**
 * Every check of the database, each a query that counts the rows breaking one rule. They read
 * only, take no parameters and say nothing about the rows but how many there are, so their
 * results can go into a public CI log.
 */
export function integrityChecks(): IntegrityCheck[] {
	const checks: IntegrityCheck[] = [];
	// Every reference stays within one account: compared with the row's own account, or, for a link
	// table without one (lease_tenants), between the rows it links.
	for (const table of Object.values(schema)) {
		if (!is(table, SQLiteTable)) continue;
		const config = getTableConfig(table);
		const parents = config.foreignKeys
			.map((foreignKey) => foreignKey.reference())
			.map((reference) => ({
				column: reference.columns[0].name,
				parent: getTableConfig(reference.foreignTable)
			}))
			.filter(
				({ parent }) =>
					parent.name !== 'accounts' &&
					parent.columns.some((column) => column.name === 'account_id')
			);
		const own = config.columns.some((column) => column.name === 'account_id');
		const [first, ...rest] = parents;
		const pairs = own
			? parents.map((entry) => ({ entry, other: undefined }))
			: rest.map((entry) => ({ entry, other: first }));
		for (const { entry, other } of pairs) {
			const otherAccount = other
				? sql`(select account_id from ${sql.identifier(other.parent.name)} where id = child.${sql.identifier(other.column)})`
				: sql`child.account_id`;
			checks.push({
				problem: `rows of ${config.name}.${entry.column} point into another account`,
				query: sql`select count(*) as value from ${sql.identifier(config.name)} child join ${sql.identifier(entry.parent.name)} parent on parent.id = child.${sql.identifier(entry.column)} where parent.account_id <> ${otherAccount}`
			});
		}
	}
	checks.push({
		problem: 'bank transactions whose status disagrees with their assignment',
		query: sql`select count(*) as value from bank_transactions t
			where (t.status = 'matched') <> (
				exists (select 1 from payments where bank_transaction_id = t.id)
				or exists (select 1 from deposit_transactions where bank_transaction_id = t.id)
				or exists (select 1 from expenses where bank_transaction_id = t.id)
				or exists (select 1 from other_bookings where bank_transaction_id = t.id)
			)`
	});
	checks.push({
		problem: 'association keys with an invalid year or share',
		query: sql`select count(*) as value from association_keys
			where from_year not between 1900 and 2100 or share < 0 or share > total
				or total <= 0 or total > 1000000000`
	});
	checks.push({
		problem: 'property shares that do not form a complete ownership distribution',
		query: sql`select count(*) as value from (
			select property_id, from_year from property_shares group by property_id, from_year
			having min(basis_points) <= 0 or sum(basis_points) <> 10000
		)`
	});
	// The log keeps who made a change after the user is gone, so every entry of a user names them.
	checks.push({
		problem: 'log entries of a user do not keep the user’s name',
		query: sql`select count(*) as value from audit_log where user_id is not null and actor_name is null`
	});
	checks.push({
		problem: 'leases outside their room or rental period',
		query: sql`select count(*) as value from ${leases} where ${invalidRoomLease()}`
	});
	// Whole-unit claims include every room. Extra units are always whole.

	checks.push({
		problem: 'leases share a unit on a day with another lease',
		query: sql`select count(*) as value from ${leases} where ${overlapsOtherLease()}`
	});
	// Every month of a property is settled once; versions of one period are its corrections.
	checks.push({
		problem: 'statements share a month with another period',
		query: sql`select count(*) as value from ${operatingCostStatements} where ${overlapsOtherPeriod()}`
	});
	checks.push({
		problem: 'loans have an invalid refinancing or settlement date',
		query: sql`select count(*) as value from ${loans} where ${invalidLoanDates()}`
	});
	// Rows that belong to one property only point at what belongs to the same property.
	for (const [problem, query] of sameProperty) {
		checks.push({ problem, query: sql.raw(query) });
	}
	return checks;
}

const sameProperty: [string, string][] = [
	[
		'expenses pay a cost item of another property',
		`select count(*) as value from expenses e join cost_items i on i.id = e.cost_item_id
		where e.property_id is null or e.property_id <> i.property_id`
	],
	[
		'expenses matched from a hand entry have no bank transaction',
		`select count(*) as value from expenses where entered_by_hand = 1 and bank_transaction_id is null`
	],
	[
		'expenses name a unit of another property',
		`select count(*) as value from expenses e join units u on u.id = e.unit_id
		where e.property_id is null or e.property_id <> u.property_id`
	],
	[
		'cost items use an allocation key of another property',
		`select count(*) as value from cost_items i join allocation_keys k on k.id = i.allocation_key_id
		where k.property_id is not null and k.property_id <> i.property_id`
	],
	[
		'cost items use a billing circle of another property',
		`select count(*) as value from cost_items i join billing_circles c on c.id = i.billing_circle_id
		where c.property_id <> i.property_id`
	],
	[
		'cost items belong to an insurance policy of another property',
		`select count(*) as value from cost_items i join insurance_policies p on p.id = i.insurance_policy_id
		where p.property_id <> i.property_id`
	],
	[
		'cost items split amounts onto units of another property',
		`select count(*) as value from cost_item_unit_amounts a
		join cost_items i on i.id = a.cost_item_id join units u on u.id = a.unit_id
		where u.property_id <> i.property_id`
	],
	[
		'allocation keys have shares of units of another property',
		`select count(*) as value from allocation_key_shares s
		join allocation_keys k on k.id = s.key_id join units u on u.id = s.unit_id
		where k.property_id is null or u.property_id <> k.property_id`
	],
	[
		'billing circles hold units of another property',
		`select count(*) as value from billing_circle_units cu
		join billing_circles c on c.id = cu.circle_id join units u on u.id = cu.unit_id
		where u.property_id <> c.property_id`
	],
	[
		'meters hang on a unit of another property',
		`select count(*) as value from meters m join units u on u.id = m.unit_id
		where u.property_id <> m.property_id`
	],
	[
		'equipment belongs to a unit of another property',
		`select count(*) as value from equipment e join units u on u.id = e.unit_id
		where u.property_id <> e.property_id`
	],
	[
		'tasks refer to equipment outside their property',
		`select count(*) as value from tasks t join equipment e on e.id = t.equipment_id
		where t.property_id is not e.property_id or t.lease_id is not null`
	],
	[
		'contracts refer to equipment outside their property',
		`select count(*) as value from documents d join equipment e on e.id = d.equipment_id
		where d.property_id is not e.property_id`
	],
	[
		'documents name a unit of another property',
		`select count(*) as value from documents d join units u on u.id = d.unit_id
		where d.property_id is not null and d.property_id <> u.property_id`
	],
	[
		'photos name a handover protocol of another lease',
		`select count(*) as value from documents d join handover_protocols h on h.id = d.handover_id
		where d.lease_id is not h.lease_id`
	],
	[
		'documents name a cost item of another property',
		`select count(*) as value from documents d join cost_items i on i.id = d.cost_item_id
		where d.property_id is not null and d.property_id <> i.property_id`
	],
	[
		'additional receipt links duplicate the first link or belong to another property',
		`select count(*) as value from document_cost_items l join documents d on d.id = l.document_id
        join cost_items i on i.id = l.cost_item_id
        left join cost_items p on p.id = d.cost_item_id
        where p.id is null or p.id = i.id or p.property_id <> i.property_id`
	],
	[
		'association statements link a document of another property',
		`select count(*) as value from association_statements s join documents d on d.id = s.document_id
		where d.property_id is null or d.property_id <> s.property_id`
	],
	[
		'association statement lines link a cost item of another property',
		`select count(*) as value from association_statement_lines l
		join association_statements s on s.id = l.statement_id
		join cost_items i on i.id = l.cost_item_id
		where s.property_id <> i.property_id`
	],
	[
		'receipt drafts are linked to another record',
		`select count(*) as value from documents
		where receipt_draft is not null and (
			property_id is not null or unit_id is not null or lease_id is not null
			or tenant_id is not null or cost_item_id is not null or expense_id is not null
			or task_id is not null or handover_id is not null or equipment_id is not null
		)`
	],
	[
		'documents keep an invoice key without a cost item',
		`select count(*) as value from documents
		where invoice_key is not null and cost_item_id is null`
	],
	[
		'statement results name a lease without a unit in the statement’s property',
		`select count(*) as value from statement_results r
		join operating_cost_statements s on s.id = r.statement_id
		where not exists (
			select 1 from leases l join units u on u.id = l.unit_id
			where l.id = r.lease_id and u.property_id = s.property_id
		) and not exists (
			select 1 from lease_units lu join units u on u.id = lu.unit_id
			where lu.lease_id = r.lease_id and u.property_id = s.property_id
		)`
	],
	[
		'leases name their main unit again as an extra unit',
		`select count(*) as value from lease_units lu join leases l on l.id = lu.lease_id
		where l.unit_id = lu.unit_id`
	],
	[
		'statement postings point at a missing statement',
		`select count(*) as value from rent_charges c where c.kind = 'statement_balance'
		and not exists (select 1 from operating_cost_statements s where s.id = c.reference_id)`
	],
	[
		'CO₂ postings point at a missing split',
		`select count(*) as value from rent_charges c where c.kind = 'co2_reimbursement'
		and c.reverses_charge_id is null
		and not exists (select 1 from co2_cost_splits s where s.id = c.reference_id)`
	],
	[
		'corrections point at a missing statement',
		`select count(*) as value from operating_cost_statements s where s.corrects_id is not null
		and not exists (select 1 from operating_cost_statements o where o.id = s.corrects_id)`
	],
	[
		'private-use periods end before they start',
		`select count(*) as value from tax_self_use where end_date is not null and end_date < start_date`
	],
	[
		'expenses have an invalid § 82b end year',
		`select count(*) as value from expenses
		where maintenance_end_year is not null and (
			maintenance_years is null
			or maintenance_end_year < cast(substr(date, 1, 4) as integer)
			or maintenance_end_year >= cast(substr(date, 1, 4) as integer) + maintenance_years - 1
		)`
	],
	[
		'expenses spread a non-spreadable or zero-share cost',
		`select count(*) as value from expenses
		where maintenance_years is not null and (
			maintenance_years not in (2, 3, 4, 5)
			or category not in ('maintenance', 'special_levy')
			or amount <= 0
			or tax_rental_share = 0
		)`
	],
	[
		'expenses have a rental share outside 0..100',
		`select count(*) as value from expenses where tax_rental_share is not null and (tax_rental_share < 0 or tax_rental_share > 100)`
	],
	[
		'association statements have an invalid § 82b end year',
		`select count(*) as value from association_statements
		where maintenance_end_year is not null and (
			maintenance_years is null
			or maintenance_end_year < cast(substr(period_start, 1, 4) as integer)
			or maintenance_end_year >= cast(substr(period_start, 1, 4) as integer) + maintenance_years - 1
		)`
	],
	[
		'association statements spread a non-positive or zero-share withdrawal',
		`select count(*) as value from association_statements
		where maintenance_years is not null and (
			maintenance_years not in (2, 3, 4, 5)
			or reserve_withdrawal <= 0
			or tax_rental_share = 0
		)`
	],
	[
		'association statements have a rental share outside 0..100',
		`select count(*) as value from association_statements where tax_rental_share is not null and (tax_rental_share < 0 or tax_rental_share > 100)`
	],
	[
		'tax years have a rental share outside 0..100',
		`select count(*) as value from tax_years where rental_share is not null and (rental_share < 0 or rental_share > 100)`
	],
	[
		'instalment agreements have invalid dates, amounts or terms',
		`select count(*) as value from instalment_agreements
		where charge_due_date >= start_date
			or (end_date is not null and end_date < start_date)
			or amount < 2
			or amount > charge_amount
			or designated_at_start < 0
			or designated_at_start > charge_amount - amount
			or json_valid(terms) = 0
			or json_type(terms) <> 'array'
			or json_array_length(terms) < 2
			or json_array_length(terms) > 6`
	],
	[
		'instalment agreements overlap on one lease',
		`select count(*) as value from instalment_agreements a
		join instalment_agreements b on b.lease_id = a.lease_id and b.id > a.id
		where a.start_date < coalesce(b.end_date, '9999-12-31')
			and b.start_date < coalesce(a.end_date, '9999-12-31')`
	],
	[
		'loans replace themselves or a loan of another property',
		`select count(*) as value from loans l
		join loans p on p.id = l.replaces_loan_id
		where l.id = p.id or l.property_id <> p.property_id`
	]
];

/** The SQL of a check, for a database the app does not open itself (scripts/check-integrity.ts). */
export function checkSql(query: SQL): string {
	const { sql: text, params } = new SQLiteSyncDialect().sqlToQuery(query);
	if (params.length > 0) throw new Error(`An integrity check has parameters: ${text}`);
	return text.replace(/\s+/g, ' ').trim();
}

/**
 * What is inconsistent in the database, empty when nothing is: references the database lets
 * through (a foreign key check, rows pointing into another account) and the rules the schema
 * cannot express. Tests run it after deleting and changing records, so a new table or reference
 * is covered without naming it here.
 */
export async function integrityProblems(db: Database): Promise<string[]> {
	const problems: string[] = [];
	for (const row of await db.all<{ table: string; parent: string }>(
		sql`pragma foreign_key_check`
	)) {
		problems.push(`${row.table} points at a missing row of ${row.parent}`);
	}
	for (const { problem, query } of integrityChecks()) {
		const [{ value }] = await db.all<{ value: number }>(query);
		if (value > 0) problems.push(`${value} ${problem}`);
	}
	return problems;
}
