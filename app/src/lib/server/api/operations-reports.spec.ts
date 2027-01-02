import { beforeEach, expect, it } from 'vitest';
import type { ApiCaller } from '../api-keys';
import type { Database } from '../db';
import { coOwners } from '../db/schema';
import { saveShares } from '../ownership';
import { contextA, ownerA, managerA, seedUnit, testDatabase } from '../testing';
import { listTools } from './mcp';
import { operationByName } from './operations';
import { runOperation } from './request';

let db: Database;
const owner: ApiCaller = { user: ownerA, scope: 'read', keyId: 'reader' };
const manager: ApiCaller = { ...owner, user: managerA };
const admin: ApiCaller = { ...owner, scope: 'manage' };
const exporter: ApiCaller = { ...owner, scope: 'export' };
const period = { from: '2025-01-01', to: '2025-12-31' };
const run = (name: string, input: Record<string, unknown>, caller = owner) =>
	runOperation(db, caller, operationByName.get(name)!, input);
beforeEach(async () => {
	db = await testDatabase();
});

it('previews the journal and exports DATEV for the identical period after validating account settings', async () => {
	const numbers = { advisorNumber: '1001', clientNumber: '235' };
	await expect(
		run('set_datev_numbers', numbers, { ...owner, scope: 'write' })
	).rejects.toMatchObject({ status: 403 });
	await expect(
		run('set_datev_numbers', { ...numbers, advisorNumber: '123' }, admin)
	).rejects.toMatchObject({ status: 400 });
	await expect(run('download_datev_export', period)).rejects.toMatchObject({ status: 400 });
	await expect(run('get_datev_export', { ...period, to: '2026-01-01' })).rejects.toMatchObject({
		status: 400
	});
	expect(await run('set_datev_numbers', numbers, admin)).toEqual(numbers);
	expect(await run('get_datev_export', period)).toMatchObject({
		...period,
		numbers,
		bookings: [],
		skipped: []
	});
	const file = (await run('download_datev_export', period)) as Response;
	expect(file.headers.get('content-type')).toContain('windows-1252');
	expect(file.headers.get('content-disposition')).toContain(
		'EXTF_Buchungsstapel_20250101_20251231.csv'
	);
	expect(await file.text()).toContain('EXTF');
	expect(await run('list_consumer_price_index', {})).toBeInstanceOf(Array);
});
it('applies the same owner check to JSON, CSV and PDF and refuses foreign properties', async () => {
	const { propertyId: id } = await seedUnit(db, 'a');
	const input = { id, year: 2025 };
	expect(await run('get_tax_overview', input)).toHaveProperty('owners');
	expect(await run('get_tax_overview', input, manager)).not.toHaveProperty('owners');
	const csv = (await run('download_tax_csv', input, manager)) as Response;
	expect(csv.headers.get('content-type')).toContain('csv');
	expect(await csv.text()).toContain('2025');
	const pdf = (await run('download_tax_pdf', input)) as Response;
	expect(pdf.headers.get('content-type')).toContain('pdf');
	expect((await pdf.arrayBuffer()).byteLength).toBeGreaterThan(100);
	await expect(
		run('download_tax_pdf', { ...input, coOwnerId: 'other' }, admin)
	).rejects.toMatchObject({ status: 404 });
	await expect(
		run('download_tax_csv', { ...input, id: (await seedUnit(db, 'b')).propertyId })
	).rejects.toMatchObject({ status: 404 });
	await expect(run('download_statement_receipts', { id: 'missing' })).rejects.toMatchObject({
		status: 404
	});
});
it('limits individual tax sheets with private tax and DATEV numbers to owner management access', async () => {
	const { propertyId: id } = await seedUnit(db, 'a');
	const [{ id: coOwnerId }] = await db
		.insert(coOwners)
		.values({
			accountId: 'a',
			name: 'Anna',
			taxNumber: '12/345/67890',
			datevAdvisorNumber: '1001',
			datevClientNumber: '8'
		})
		.returning({ id: coOwners.id });
	await saveShares(db, contextA, id, 2024, [{ coOwnerId, name: '', basisPoints: 10000 }]);
	const input = { id, year: 2025, coOwnerId };
	for (const caller of [
		owner,
		manager,
		exporter,
		{ ...owner, scope: 'capture' as const },
		{ ...owner, scope: 'finance' as const },
		{ ...owner, scope: 'write' as const },
		{ ...manager, scope: 'manage' as const }
	]) {
		await expect(run('download_tax_pdf', input, caller)).rejects.toMatchObject({ status: 403 });
	}
	const pdf = (await run('download_tax_pdf', input, admin)) as Response;
	expect(pdf.headers.get('content-type')).toContain('pdf');
	expect(pdf.headers.get('content-disposition')).toContain('Anna');
});
it('requires a separate export grant to stream the ZIP and validates the year', async () => {
	const input = { year: 2025 };
	expect(listTools(owner).map((t) => t.name)).toContain('get_tax_package_review');
	expect(listTools(manager).map((t) => t.name)).not.toContain('get_tax_package_review');
	expect(listTools(exporter).map((t) => t.name)).not.toContain('download_tax_package');
	await expect(run('get_tax_package_review', { year: 9999 })).rejects.toMatchObject({
		status: 400
	});
	await expect(run('download_tax_package', input, admin)).rejects.toMatchObject({ status: 403 });
	expect(await run('get_tax_package_review', input)).toMatchObject({ year: 2025, properties: 0 });
	const zip = (await run(
		'download_tax_package',
		{ ...input, includeOriginals: false },
		exporter
	)) as Response;
	expect(zip.headers.get('content-type')).toEqual('application/zip');
	expect(new Uint8Array(await zip.arrayBuffer()).slice(0, 2)).toEqual(new Uint8Array([80, 75]));
});

it('streams the Bankmappe PDF for the portfolio or a single property', async () => {
	const { propertyId } = await seedUnit(db, 'a');
	const full = (await run('download_bank_dossier', {}, owner)) as Response;
	expect(full.headers.get('content-type')).toBe('application/pdf');
	expect(new Uint8Array(await full.arrayBuffer()).slice(0, 4)).toEqual(
		new Uint8Array([0x25, 0x50, 0x44, 0x46])
	);
	const single = (await run('download_bank_dossier', { propertyId }, manager)) as Response;
	expect(single.headers.get('content-type')).toBe('application/pdf');
});
