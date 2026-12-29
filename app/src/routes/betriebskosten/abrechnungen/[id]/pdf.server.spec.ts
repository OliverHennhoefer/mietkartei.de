import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LeaseStatement } from '#lib/domain/statement.ts';
import { sha256Hex } from '#lib/encoding.ts';
import type { Database } from '#lib/server/db/index.ts';
import {
	accounts,
	bankAccounts,
	properties,
	statementResults,
	tenants,
	units
} from '#lib/server/db/schema.ts';
import { getLease } from '#lib/server/leases.ts';
import { createReferenceData, referenceCase } from '#lib/server/reference-demo.ts';
import { approveStatement, createCorrection, setDelivered } from '#lib/server/statements.ts';
import { createPortalLink } from '#lib/server/tenant-portal.ts';
import { contextA, outcome, routeEvent, testDatabase } from '#lib/server/testing.ts';
import { GET as portal } from '../../../mieterportal/[token]/abrechnungen/[id]/+server';
import { GET } from './pdf/[leaseId]/+server';

type Result = typeof statementResults.$inferSelect;
const approval = { lateApprovalJustified: false, note: null };
const today = '2026-03-01';
let db: Database;
let previous: Result;
let current: Result;

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date(`${today}T10:00:00Z`));
	db = await testDatabase();
	const id = await createReferenceData(db, contextA, referenceCase('mieterwechsel')!);

	await db
		.update(tenants)
		.set({ street: 'Parkweg 3', postalCode: '04109', city: 'Leipzig' })
		.where(eq(tenants.lastName, 'Schulz'));
	await db
		.update(accounts)
		.set({
			landlordName: 'Eva Beispiel',
			street: 'Wiesenweg 5',
			postalCode: '04109',
			city: 'Leipzig'
		})
		.where(eq(accounts.id, 'a'));
	await db.insert(bankAccounts).values({
		accountId: 'a',
		name: 'Mieten',
		holder: 'Eva Beispiel',
		iban: 'DE02120300000000202051'
	});
	expect((await approveStatement(db, contextA, id!, approval)).ok).toBe(true);
	const results = await db.select().from(statementResults);
	previous = results.find((row) => row.balance === 7327)!;
	current = results.find((row) => row.balance === 5299)!;
});

afterEach(() => vi.useRealTimers());

function names(response: Response) {
	const header = response.headers.get('Content-Disposition')!;
	const parts = /^inline; filename="([A-Za-z0-9 ._-]+)"; filename\*=UTF-8''(\S+)$/.exec(header);
	expect(parts, header).not.toBeNull();
	return { ascii: parts![1], utf8: decodeURIComponent(parts![2]) };
}

async function download({ statementId: id, leaseId }: Result) {
	return names(await GET(routeEvent(db, { params: { id, leaseId } })));
}

describe('statement PDF filenames', () => {
	it('identifies each Obergeschoss lease by its own dates, without tenant names or raw IDs', async () => {
		for (const [result, dates] of [
			[previous, '01.01.2025 bis 15.07.2025'],
			[current, '16.07.2025 bis 31.12.2025']
		] as const) {
			const reference = (await sha256Hex(result.id)).slice(0, 12);
			const utf8 = `Betriebskostenabrechnung 2025 - Gartenstraße 12 - Obergeschoss - Nutzung ${dates} - V1 ${reference}.pdf`;
			expect(await download(result)).toEqual({ ascii: utf8.replace('ß', 'ss'), utf8 });
		}
	});

	it('serves the same name on both routes and keeps delivered versions stable after a rename', async () => {
		const { leaseId, statementId } = current;
		const { token } = await createPortalLink(db, contextA, (await getLease(db, 'a', leaseId))!);
		const tenant = (id: string) => portal(routeEvent(db, { user: null, params: { token, id } }));
		const original = await download(current);
		expect(await outcome(() => tenant(current.id))).toMatchObject({ error: 404 });
		await setDelivered(db, contextA, statementId, previous.leaseId, today);
		expect(await outcome(() => tenant(previous.id))).toMatchObject({ error: 404 });
		await setDelivered(db, contextA, statementId, leaseId, today);
		const correction = await createCorrection(db, contextA, statementId);
		if (!correction.ok) throw new Error(correction.message);
		expect((await approveStatement(db, contextA, correction.id, approval)).ok).toBe(true);
		await setDelivered(db, contextA, correction.id, leaseId, today);
		const corrected = (
			await db
				.select()
				.from(statementResults)
				.where(eq(statementResults.statementId, correction.id))
		).find((row) => row.leaseId === leaseId)!;

		await db.update(properties).set({ name: 'Neuer Name' });
		const {
			units: [unit]
		} = JSON.parse(current.result) as LeaseStatement;
		await db.update(units).set({ name: 'Umbenannt' }).where(eq(units.id, unit.id));
		expect(await download(current)).toEqual(original);
		expect(names(await tenant(current.id))).toEqual(original);
		const next = await download(corrected);
		expect(next.utf8).toMatch(/Gartenstraße 12 - Obergeschoss .* - V2 [a-f0-9]{12}\.pdf$/);
		expect(next.ascii).toContain(' - V2 ');
		expect(names(await tenant(corrected.id))).toEqual(next);
	});

	it('keeps duplicate, unsafe or truncated labels distinct on legacy results', async () => {
		// Two separate units with the same labels and dates. Old JSON carries no download metadata.
		const rows = (await db.select().from(statementResults)).filter(
			(row) => row.id !== previous.id && row.id !== current.id
		);
		const files = [];
		for (const row of rows) {
			const frozen = JSON.parse(row.result) as LeaseStatement;
			delete frozen.namesOneTenant;
			frozen.property.name = '../Mu\u0308hle\\\r\n"<>:*?|\u202e ' + '東'.repeat(100);
			frozen.units[0].name = '1. OG / ' + 'ä'.repeat(100);
			await db
				.update(statementResults)
				.set({ result: JSON.stringify(frozen) })
				.where(eq(statementResults.id, row.id));
			const file = await download(row);
			expect(file.utf8).toMatch(
				/^Betriebskostenabrechnung 2025 - Mühle 東+ - 1\. OG ä+ - V1 [a-f0-9]{12}\.pdf$/
			);
			expect(file.ascii).toMatch(/Muehle _+ - 1\. OG (ae)+ - V1 [a-f0-9]{12}\.pdf$/);
			for (const name of [file.utf8, file.ascii]) {
				expect(new TextEncoder().encode(name).length).toBeLessThanOrEqual(255);
			}
			files.push(file);
		}
		expect(files[0].utf8).not.toBe(files[1].utf8);
		expect(files[0].ascii).not.toBe(files[1].ascii);
	});
});
