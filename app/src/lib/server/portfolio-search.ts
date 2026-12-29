import { and, or, sql, type SQL } from 'drizzle-orm';
import { formatDate, formatDateTime, monthOf, parseGermanDate } from '../dates';
import { formatCents, parseAmount } from '../money';
import { searchKey } from '../multi-select';
import {
	hitsPerKind,
	maxSearchLength,
	maxSearchWords,
	minSearchLength,
	type SearchHit,
	type SearchResult
} from '../portfolio-search';
import type { SessionUser } from './auth';
import type { Database } from './db';

// SQLite's lower() only handles ASCII. D1 caps GLOB patterns at 50 bytes,
// so fold common Latin accents explicitly and use literal substring matching.
// Only these fixed pairs go into SQL. All query terms are bound parameters.
const accents = 'ÄÖÜÁÉÍÓÚÀÈÙÂÊÎÔÛÃÕÑÅÇËÏÝČĆŠŽĞŞĄĘŃŚŹŻŘĚŮ';
const combining = '\u0308\u0301\u0300\u0303\u0307\u0327\u0302\u0306\u030a\u030c\u0328';
const extraFolds: Record<string, string> = { Ł: 'l', ł: 'l' };
const folds = Array.from(accents + accents.toLowerCase() + 'ßẞİıŁł' + combining, (letter) => {
	const key = extraFolds[letter] ?? searchKey(letter);
	return { letter, key, pair: sql.raw(`'${letter}', '${key}'`) };
});

function foldQuery(text: string) {
	let folded = text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
	for (const { letter, key } of folds) {
		folded = folded.replaceAll(letter, key);
	}
	return folded;
}

// D1 caps SQLite's expression tree depth at 100. Split active replacements across
// chained FROM subqueries so worst-case queries stay well below that ceiling.
const foldChunk = 40;

function foldSource(text: SQL, query: string): SQL {
	if (!/\p{Letter}/u.test(query)) return sql`(select ${text} as search_text)`;
	const active = folds.filter(({ key }) => !key || query.includes(key[0]));
	let source = sql`(select ${text} as raw)`;
	let value: SQL = sql`lower(raw)`;
	for (let i = 0; i < active.length; i += foldChunk) {
		let folded = value;
		for (const { pair } of active.slice(i, i + foldChunk)) {
			folded = sql`replace(${folded}, ${pair})`;
		}
		// Most addresses and banking lines only need ASCII case folding.
		const next = sql`case when raw glob '*[^ -~]*' then ${folded} else ${value} end as search_text`;
		source =
			i + foldChunk < active.length
				? sql`(select raw, ${next} from ${source})`
				: sql`(select ${next} from ${source})`;
		value = sql`search_text`;
	}
	return source;
}

type Row = {
	kind: 'property' | 'unit' | 'tenant' | 'lease' | 'bank' | 'payment' | 'receipt' | 'document';
	id: string;
	title: string;
	detail: string | null;
	parent: string | null;
	date: string | null;
	until: string | null;
	cents: number | null;
};

function hit(row: Row): SearchHit {
	const id = encodeURIComponent(row.id);
	const parent = encodeURIComponent(row.parent ?? '');
	const parts = (items: (string | null)[]) => {
		const label = items.filter(Boolean).join(' · ');
		return label.length > 120 ? label.slice(0, 119) + '…' : label;
	};
	const range = () =>
		row.until ? `${formatDate(row.date!)} – ${formatDate(row.until)}` : formatDate(row.date!);
	const result = (destination: string, href: string, date?: string) => ({
		href,
		destination,
		title: parts([row.cents === null ? null : formatCents(row.cents), row.title]),
		detail: parts([date ?? null, row.detail])
	});
	switch (row.kind) {
		case 'property':
			return result('Objekt', `/objekte/${id}`);
		case 'unit':
			return result('Einheit', `/objekte/${parent}/einheiten/${id}`);
		case 'tenant':
			return result('Mieter', `/mieter/${id}`);
		case 'lease':
			return result('Mietvertrag', `/vertraege/${id}`, row.until ? range() : `ab ${range()}`);
		case 'bank':
			return result('Bankumsatz', `/bank?umsatz=${id}`, range());
		case 'payment': {
			const month = monthOf(row.date!);
			return result(
				'Mietkonto',
				`/vertraege/${parent}/mietkonto?from=${month}&to=${month}#zahlung-${id}`,
				range()
			);
		}
		case 'receipt':
			return result('Beleg', `/betriebskosten/belege/${id}`, range());
		case 'document':
			return result(
				'Dokument',
				`/dokumente?bearbeiten=${id}`,
				formatDateTime(new Date(Number(row.date)))
			);
	}
}

/**
 * The same read destinations are available to all three roles. Nothing from
 * owner-only profiles, bank credentials, tenant portal links or document bodies
 * belongs in these projections. Every join stays within the signed-in account,
 * even if a restored database contains an inconsistent reference.
 */
export async function searchPortfolio(
	db: Database,
	user: SessionUser,
	query: string
): Promise<SearchResult | { message: string }> {
	if (query.length > maxSearchLength)
		return { message: `Gib höchstens ${maxSearchLength} Zeichen ein.` };
	const key = foldQuery(query.replaceAll('€', '')).trim();
	if (key.length < minSearchLength || key.includes('\0')) {
		return { message: `Gib mindestens ${minSearchLength} Zeichen ein.` };
	}
	const words = key.split(/\s+/);
	if (words.length > maxSearchWords)
		return { message: `Gib höchstens ${maxSearchWords} Suchbegriffe ein.` };
	const terms = words.map((word) => ({
		word,
		date: parseGermanDate(word),
		cents: parseAmount(word, user.amountInput),
		signed: /^[+-]/.test(word)
	}));
	// All terms must occur, in any order. An unsigned amount also finds outgoing
	// transactions. Only whole dates match dates, so "20" won't find every year.
	function matches(text: SQL, dates?: SQL, amount?: SQL) {
		const found = and(
			...terms.map(({ word, date, cents, signed }) =>
				or(
					dates && date
						? sql`instr(${dates}, ${date})`
						: amount && cents !== undefined
							? sql`${signed ? amount : sql`abs(${amount})`} = ${cents}`
							: undefined,
					sql`instr(search_text, ${word})`
				)
			)
		);
		// Fold the row once even with several terms or a long filename.
		return sql`(select ${found} from ${foldSource(text, key)})`;
	}

	const { accountId } = user;
	const sources = [
		sql`select 'property' as kind, id, name as title, address || archived as detail,
				null as parent, null as date, null as until, null as cents
			from homes where ${matches(sql`name || ' ' || address`)}
			order by archived, name, id`,
		sql`select 'unit', id, name, property || archived, property_id, null, null, null
			from places where ${matches(sql`location || ' ' || address`)}
			order by archived, property, name, id`,
		sql`select 'tenant', t.id, t.name,
				ltrim(coalesce((select p.location from lease_tenants lt
					join leases l on l.id = lt.lease_id and l.account_id = ${accountId}
					join places p on p.id = l.unit_id
					where lt.tenant_id = t.id order by l.start_date desc, l.id limit 1), '') || t.archived, ' ·'),
				null, null, null, null
			from people t where ${matches(sql`t.name`)}
			order by t.archived, t.name, t.id`,
		sql`select 'lease', id, coalesce(names, unit), location, null, start_date, end_date, null
			from rentals where ${matches(sql`coalesce(names, '') || ' ' || location || ' ' || address`, sql`start_date || ' ' || coalesce(end_date, '')`)}
			order by start_date desc, id`,
		sql`select 'bank', b.id, coalesce(nullif(b.counterpart_name, ''), b.purpose),
				a.name || case when b.counterpart_name <> '' and b.purpose <> '' then ' · ' || b.purpose else '' end,
				null, b.booking_date, null, b.amount
			from bank_transactions b join bank_accounts a on a.id = b.bank_account_id and a.account_id = b.account_id
			where b.account_id = ${accountId} and ${matches(sql`b.counterpart_name || ' ' || b.purpose`, sql`b.booking_date`, sql`b.amount`)}
			order by b.booking_date desc, b.id`,
		sql`select 'payment', m.id, coalesce(nullif(m.note, ''), 'Zahlung'), p.location,
				l.id, m.date, null, m.amount
			from payments m join leases l on l.id = m.lease_id and l.account_id = m.account_id
			join places p on p.id = l.unit_id
			where m.account_id = ${accountId} and ${matches(sql`coalesce(m.note, '')`, sql`m.date`, sql`m.amount`)}
			order by m.date desc, m.id`,
		sql`select 'receipt', c.id, c.description, h.name || coalesce(' · ' || c.supplier, ''),
				null, coalesce(c.invoice_date, c.period_start),
				case when c.invoice_date is null then c.period_end end, c.amount
			from cost_items c join homes h on h.id = c.property_id
			join cost_categories k on k.id = c.category_id and k.account_id = c.account_id
			where c.account_id = ${accountId} and ${matches(
				sql`c.description || ' ' || coalesce(c.supplier, '') ||
				' ' || k.name || ' ' || h.name || ' ' || h.address`,
				sql`coalesce(c.invoice_date, c.period_start)`,
				sql`c.amount`
			)}
			order by coalesce(c.invoice_date, c.period_start) desc, c.id`,
		sql`select 'document', d.id, d.name, coalesce(p.location, h.name), null, d.created_at, null, null
			from documents d left join homes h on h.id = d.property_id
			left join places p on p.id = d.unit_id
			where d.account_id = ${accountId} and ${matches(sql`d.name`)}
			order by d.created_at desc, d.id`
	];
	// One round trip. Each source gets its own limit so a common name or a
	// recurring payment cannot crowd out other destinations. Even six numeric
	// terms keep this statement below D1's 100 bound parameters. D1 also caps
	// each compound SELECT at five terms, so combine two groups of four.
	const group = (queries: SQL[]) =>
		sql.join(
			queries.map((source) => sql`select * from (${source} limit ${hitsPerKind + 1})`),
			sql` union all `
		);
	const rows = await db.all<Row>(sql`
		with homes as (
			select id, name, street || ', ' || postal_code || ' ' || city as address,
				case when archived_at is null then '' else ' · Archiviert' end as archived
			from properties where account_id = ${accountId}
		), places as (
			select u.id, u.name, u.property_id, h.name as property, h.address, h.archived,
				h.name || ' · ' || u.name as location
			from units u join homes h on h.id = u.property_id where u.account_id = ${accountId}
		), people as (
			select id, coalesce(company_name || ' · ', '') || trim(first_name || ' ' || last_name) as name,
				case when archived_at is null then '' else ' · Archiviert' end as archived
			from tenants where account_id = ${accountId}
		), rentals as (
			select l.id, l.start_date, l.end_date, p.name as unit, p.location, p.address,
				(select group_concat(t.name, ', ') from lease_tenants lt join people t on t.id = lt.tenant_id
					where lt.lease_id = l.id) as names
			from leases l join places p on p.id = l.unit_id where l.account_id = ${accountId}
		)
		select * from (${group(sources.slice(0, 4))}) union all select * from (${group(sources.slice(4))})
	`);
	const counts = new Map<string, number>();
	const hits: SearchHit[] = [];
	for (const row of rows) {
		const count = counts.get(row.kind) ?? 0;
		if (count < hitsPerKind) hits.push(hit(row));
		counts.set(row.kind, count + 1);
	}
	return { query, hits, more: rows.length > hits.length };
}
