import { beforeEach, describe, expect, it } from 'vitest';
import { auditEntry } from '#lib/server/audit.ts';
import type { Database } from '#lib/server/db/index.ts';
import { runBatch } from '#lib/server/db/batch.ts';
import { contextA, managerA, ownerA, testDatabase } from '#lib/server/testing.ts';
import { load } from './+page.server';

let db: Database;

beforeEach(async () => {
	db = await testDatabase();
	await runBatch(db, [
		auditEntry(db, contextA, 'property', 'p1', 'create', 'Objekt angelegt'),
		auditEntry(db, contextA, 'bankAccount', 'b1', 'create', 'Mietkonto DE89 angelegt'),
		auditEntry(db, contextA, 'bankImport', 'i1', 'create', 'Auszug.csv importiert'),
		auditEntry(db, contextA, 'api_key', 'k1', 'create', 'API-Schlüssel angelegt'),
		auditEntry(db, contextA, 'invitation', 'inv1', 'create', 'Einladung gesendet'),
		auditEntry(db, contextA, 'co_owner', 'co1', 'update', 'Eigentümerprofil geändert')
	]);
});

const runLoad = async (user: typeof ownerA, query = '') =>
	(await load({
		locals: { db, user },
		url: new URL(`http://localhost/einstellungen/protokoll${query}`)
	} as never)) as { entries: { entity: string }[]; entities: string[] };

describe('/einstellungen/protokoll', () => {
	it('shows owner-only audit entries to the owner and hides them from non-owners', async () => {
		const ownerData = await runLoad(ownerA);
		expect(ownerData.entities).toEqual([
			'api_key',
			'bankAccount',
			'bankImport',
			'co_owner',
			'invitation',
			'property'
		]);
		expect(ownerData.entries).toHaveLength(6);

		const managerData = await runLoad(managerA);
		expect(managerData.entities).toEqual(['property']);
		expect(managerData.entries.map((entry) => entry.entity)).toEqual(['property']);

		for (const entity of ['bankAccount', 'bankImport', 'api_key', 'invitation', 'co_owner']) {
			const filtered = await runLoad(managerA, `?entity=${entity}`);
			expect(filtered.entries).toEqual([]);
			expect(filtered.entities).toEqual(['property']);
		}
	});
});
