import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '#lib/server/db/index.ts';
import { tenants, units } from '#lib/server/db/schema.ts';
import { getLease, listLeasePersons } from '#lib/server/leases.ts';
import { createPayment, listLedger } from '#lib/server/ledger.ts';
import {
	contextA,
	outcome,
	ownerA,
	routeEvent,
	seedLease,
	seedTenant,
	seedUnit,
	testDatabase
} from '#lib/server/testing.ts';
import { load as loadLease } from './[id]/+layout.server';
import { actions as leaseActions, load as loadOverview } from './[id]/+page.server';
import { actions as editActions, load as loadEdit } from './[id]/bearbeiten/+page.server';
import { actions as newActions, load as loadNew } from './neu/+page.server';
import { load } from './+page.server';

// The lease list, the new lease form, the overview tab with persons and the end of the lease, and
// the edit form.

let db: Database;
let unitId: string;
let tenantId: string;

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date('2026-03-02T10:00:00Z'));
	db = await testDatabase();
	({ unitId } = await seedUnit(db, 'a'));
	tenantId = await seedTenant(db, 'a');
});

afterEach(() => {
	vi.useRealTimers();
});

function run(handler: (event: never) => unknown, options: Parameters<typeof routeEvent>[1] = {}) {
	return outcome(() => handler(routeEvent(db, options)));
}

const lease = () => ({
	unitId,
	tenantIds: [tenantId],
	startDate: '2026-01-01',
	kind: 'residential',
	rentModel: 'fixed',
	operatingCostModel: 'prepayment',
	heatingCostModel: 'prepayment',
	baseRent: '650,00',
	operatingCostPrepayment: '150,00',
	securityDeposit: '1950,00'
});

/** The id from a redirect to a lease page. */
function idOf(result: Awaited<ReturnType<typeof outcome>>): string {
	if (!('redirect' in result)) throw new Error(JSON.stringify(result));
	return result.redirect.split('/').at(-1)!;
}

async function overview(id: string) {
	return run(loadOverview, { params: { id }, parent: { lease: await getLease(db, 'a', id) } });
}

describe('vertraege', () => {
	it('prefills the saved reminder threshold and accepts an empty edit to clear it', async () => {
		const form = {
			...lease(),
			rentModel: 'indexed',
			indexBaseMonth: '2026-01',
			indexBaseValue: '120',
			indexThresholdPercent: '2,55'
		};
		const id = idOf(await run(newActions.create, { form }));
		const params = { id };
		const parent = { lease: await getLease(db, 'a', id) };
		expect(await run(loadEdit, { params, parent })).toMatchObject({
			data: { defaults: { indexThresholdPercent: '2,55' } }
		});
		expect(
			await run(editActions.update, { params, form: { ...form, indexThresholdPercent: '' } })
		).toMatchObject({ redirect: `/vertraege/${id}` });
		expect((await getLease(db, 'a', id))?.indexThresholdPercent).toBeNull();
	});

	it('prefills the first vacant day for a follow-up lease', async () => {
		expect(
			await run(loadNew, { url: `/vertraege/neu?unitId=${unitId}&beginn=2026-06-17` })
		).toMatchObject({ data: { defaults: { unitId, startDate: '2026-06-17', tenantIds: '' } } });
	});

	it('names what is missing before the first lease', async () => {
		expect(await run(load)).toMatchObject({
			data: { leases: [], ended: [], prerequisites: { units: true } }
		});
		const empty = await testDatabase();
		expect(await outcome(() => load(routeEvent(empty)))).toMatchObject({
			data: { prerequisites: { units: false } }
		});
	});

	it('lists active leases before upcoming ones, the ended ones apart, latest end first', async () => {
		const ended = await seedLease(db, 'a', unitId, {
			startDate: '2024-01-01',
			endDate: '2025-06-30'
		});
		// Started long before the other ended lease, but ended after it.
		const { unitId: otherUnitId } = await seedUnit(db, 'a');
		const longEnded = await seedLease(db, 'a', otherUnitId, {
			startDate: '2010-01-01',
			endDate: '2025-12-31'
		});
		const upcoming = await seedLease(db, 'a', unitId, { startDate: '2026-06-01' });
		const active = await seedLease(db, 'a', unitId, {
			startDate: '2025-07-01',
			endDate: '2026-05-31'
		});
		expect(await run(load)).toMatchObject({
			data: {
				leases: [
					{ id: active, status: 'active', total: 80000 },
					{ id: upcoming, status: 'upcoming' }
				],
				ended: [
					{ id: longEnded, status: 'ended' },
					{ id: ended, status: 'ended' }
				]
			}
		});
	});

	it('names the parking space let with the flat', async () => {
		const [flat] = await db.select().from(units).where(eq(units.id, unitId));
		const [parking] = await db
			.insert(units)
			.values({
				accountId: 'a',
				propertyId: flat.propertyId,
				name: 'Stellplatz 3',
				kind: 'parking'
			})
			.returning({ id: units.id });
		const leaseId = await seedLease(db, 'a', unitId, { extraUnitIds: [parking.id] });
		expect(await run(load)).toMatchObject({
			data: { leases: [{ id: leaseId, extraUnits: ['Stellplatz 3'] }] }
		});
	});
});

describe('vertraege/neu', () => {
	it('preselects unit and tenant from the query', async () => {
		expect(await run(loadNew, { url: `/x?unitId=${unitId}&tenantId=${tenantId}` })).toMatchObject({
			data: { defaults: { unitId, tenantIds: tenantId }, units: [expect.anything()], created: [] }
		});
	});

	it('names the tenants just created', async () => {
		const partner = await seedTenant(db, 'a', { firstName: 'Max' });
		const url = `/vertraege/neu?tenantId=${tenantId}&created=1&tenantId=${partner}`;
		expect(await run(loadNew, { url })).toMatchObject({
			data: {
				defaults: { tenantIds: `${tenantId},${partner}` },
				created: [{ id: tenantId }, { id: partner }]
			}
		});
	});

	it('saves a lease and starts the next one, naming the lease just saved', async () => {
		const saved = await run(newActions.create, { form: { ...lease(), next: '1' } });
		expect(saved).toEqual({
			redirect: expect.stringMatching(/^\/vertraege\/neu\?angelegt=[\w-]+$/)
		});
		const url = (saved as { redirect: string }).redirect;
		const id = new URL(url, 'http://localhost').searchParams.get('angelegt')!;
		expect(await run(loadNew, { url })).toMatchObject({
			data: {
				saved: { id, label: expect.any(String), tenants: ['Erika Mustermann'] },
				defaults: { unitId: '', tenantIds: '' }
			}
		});
		// Another account's lease, or none, names nothing.
		const otherAccount = { ...ownerA, id: 'user-b', accountId: 'b' };
		expect(await run(loadNew, { url, user: otherAccount })).toMatchObject({
			data: { saved: null }
		});
		expect(await run(loadNew)).toMatchObject({ data: { saved: null } });
	});

	it('maps the inline contact separately and preserves all explicit roles through edits', async () => {
		const mainTenantIds = ['new:Anna|Mustermann', tenantId];
		const contactTenantId = 'new:Max|Muster';
		const id = idOf(
			await run(newActions.create, {
				form: {
					...lease(),
					tenantIds: [contactTenantId, ...mainTenantIds],
					named: 'on',
					mainTenantIds,
					contactTenantId
				}
			})
		);
		const saved = (await getLease(db, 'a', id))!;
		const contact = saved.tenants.find((t) => t.isContact)!;
		expect(contact.firstName).toBe('Max');
		expect(contact.isMainTenant).toBe(false);
		const mains = saved.tenants.filter((t) => t.isMainTenant).map((t) => t.id);
		expect(mains).toHaveLength(2);
		expect(await run(loadEdit, { params: { id }, parent: { lease: saved } })).toMatchObject({
			data: {
				defaults: { named: 'on', mainTenantIds: mains.join(','), contactTenantId: contact.id }
			}
		});
		const params = { id };
		const leave = (tenantId: string) =>
			run(leaseActions.updateParty, { params, form: { tenantId, leftOn: '2026-02-28' } });
		expect(await leave(mains[0])).toEqual({ redirect: `/vertraege/${id}` });
		expect(await leave(mains[1])).toMatchObject({
			fail: 400,
			data: { errors: { leftOn: expect.stringContaining('Hauptmieter') } }
		});
		const form = {
			...lease(),
			tenantIds: [...mains, contact.id],
			named: 'on',
			mainTenantIds: [mains[0]],
			contactTenantId: contact.id
		};
		expect(await run(editActions.update, { params, form })).toMatchObject({
			fail: 400,
			data: {
				errors: { mainTenantIds: expect.stringContaining('jeden Tag') },
				values: { mainTenantIds: mains[0], contactTenantId: contact.id }
			}
		});
	});

	it('creates the tenants typed into the lease form with the lease', async () => {
		const id = idOf(
			await run(newActions.create, {
				form: {
					...lease(),
					tenantIds: [tenantId, 'new:Anna Maria|von Berg', 'new:Max|Mustermann']
				}
			})
		);
		const created = await getLease(db, 'a', id);
		expect(
			created?.tenants.map((tenant) => `${tenant.firstName}|${tenant.lastName}`).sort()
		).toEqual(['Anna Maria|von Berg', 'Erika|Mustermann', 'Max|Mustermann']);
		expect(
			created?.tenants.every((tenant) => tenant.street === null && tenant.archivedAt === null)
		).toBe(true);
	});

	it('makes a tenant typed first into the form the main tenant', async () => {
		const id = idOf(
			await run(newActions.create, {
				form: { ...lease(), tenantIds: ['new:Lena|Berger', tenantId] }
			})
		);
		const created = await getLease(db, 'a', id);
		expect(created?.tenants.map((tenant) => tenant.lastName)).toEqual(['Berger', 'Mustermann']);
	});

	it('creates a lease for typed tenants only and leaves none behind on a refusal', async () => {
		const only = { ...lease(), tenantIds: 'new:Max|Mustermann' };
		const first = await getLease(db, 'a', idOf(await run(newActions.create, { form: only })));
		expect(first?.tenants.map((tenant) => tenant.firstName)).toEqual(['Max']);

		// The unit is let from 2026-01-01 now: a second lease overlaps and creates no tenant.
		const count = async () => (await db.select().from(tenants)).length;
		const before = await count();
		const refused = { ...lease(), tenantIds: 'new:Lena|Berger' };
		expect(await run(newActions.create, { form: refused })).toMatchObject({
			fail: 400,
			data: { errors: { startDate: expect.any(String) }, values: { tenantIds: 'new:Lena|Berger' } }
		});
		expect(await count()).toBe(before);

		// A value that is neither an id nor a new tenant counts for nothing.
		const bogus = { ...lease(), tenantIds: 'x'.repeat(100) };
		expect(await run(newActions.create, { form: bogus })).toMatchObject({
			fail: 400,
			data: { errors: { tenantIds: expect.any(String) } }
		});

		const nameless = { ...lease(), tenantIds: 'new:|Berger' };
		expect(await run(newActions.create, { form: nameless })).toMatchObject({
			fail: 400,
			data: { errors: { tenantIds: expect.any(String) } }
		});
	});

	it('creates a lease and starts the ledger with the current month', async () => {
		const id = idOf(await run(newActions.create, { form: lease() }));
		expect(await getLease(db, 'a', id)).toMatchObject({
			startDate: '2026-01-01',
			ledgerStart: '2026-03-01'
		});
		// Only March is charged; the rent stands on the first of the month (due on the third working day).
		expect((await listLedger(db, 'a', id)).lines.map((line) => line.date)).toEqual(['2026-03-01']);
	});

	it('keeps the start of a lease that begins this month and books an opening balance', async () => {
		const id = idOf(
			await run(newActions.create, {
				form: { ...lease(), startDate: '2026-03-01', openingBalance: '-100,00' }
			})
		);
		expect(await getLease(db, 'a', id)).toMatchObject({ ledgerStart: null });
		expect((await listLedger(db, 'a', id)).lines).toContainEqual(
			expect.objectContaining({
				date: '2026-03-01',
				amount: -10000,
				label: expect.stringMatching(/Anfangssaldo$/)
			})
		);
	});

	it('refuses form errors with the whole form and the deposit hint', async () => {
		const result = await run(newActions.create, {
			form: { ...lease(), securityDeposit: '5000,00', startDate: '', openingBalance: 'viel' }
		});
		expect(result).toMatchObject({
			fail: 400,
			data: {
				errors: { startDate: expect.any(String), openingBalance: expect.any(String) },
				values: { tenantIds: tenantId, securityDeposit: '5000,00' },
				depositWarning: expect.stringContaining('551')
			}
		});
	});

	it('charges a lease that ended before this month from its start', async () => {
		const id = idOf(
			await run(newActions.create, {
				form: { ...lease(), startDate: '2025-11-01', endDate: '2026-01-31' }
			})
		);
		expect(await getLease(db, 'a', id)).toMatchObject({ ledgerStart: null });
		expect((await listLedger(db, 'a', id)).lines).toHaveLength(3);
	});

	it('keeps every tenant and gives no deposit hint without amounts or for a commercial lease', async () => {
		const second = await seedTenant(db, 'a', { lastName: 'Zweite' });
		const failed = (form: Record<string, string | string[]>) =>
			run(newActions.create, { form: { ...lease(), startDate: '', ...form } });
		expect(await failed({ tenantIds: [tenantId, second], baseRent: '' })).toMatchObject({
			fail: 400,
			data: { values: { tenantIds: `${tenantId},${second}` }, depositWarning: undefined }
		});
		expect(await failed({ kind: 'commercial', securityDeposit: '5000,00' })).toMatchObject({
			fail: 400,
			data: { depositWarning: undefined }
		});
		// The garage counts towards the Kaltmiete of the lease: 3 × (650 + 100) covers 2.200.
		expect(await failed({ securityDeposit: '2200', parkingRent: '100' })).toMatchObject({
			fail: 400,
			data: { depositWarning: undefined }
		});
		expect(await failed({ securityDeposit: '2200' })).toMatchObject({
			fail: 400,
			data: { depositWarning: expect.stringContaining('551') }
		});
	});

	it('refuses a unit or tenant of another account', async () => {
		const other = await seedUnit(db, 'b');
		expect(
			await run(newActions.create, { form: { ...lease(), unitId: other.unitId } })
		).toMatchObject({
			fail: 400,
			data: { errors: { unitId: 'Diese Einheit gibt es nicht.' } }
		});
		const foreignTenant = await seedTenant(db, 'b');
		expect(
			await run(newActions.create, { form: { ...lease(), tenantIds: [foreignTenant] } })
		).toMatchObject({ fail: 400, data: { errors: { tenantIds: expect.any(String) } } });
	});
});

describe('vertraege/[id]', () => {
	let id: string;

	beforeEach(async () => {
		id = await seedLease(db, 'a', unitId, { startDate: '2025-01-01', tenantIds: [tenantId] });
	});

	it('answers 404 for a lease of another account', async () => {
		const other = await seedUnit(db, 'b');
		const foreign = await seedLease(db, 'b', other.unitId);
		const params = { id: foreign };
		expect(await run(loadLease, { params })).toMatchObject({ error: 404 });
		expect(
			await run(leaseActions.addPersons, {
				params,
				form: { validFrom: '2026-01-01', persons: '3' }
			})
		).toMatchObject({ error: 404 });
		expect(
			await run(leaseActions.addParty, { params, form: { tenantId, joinedOn: '' } })
		).toMatchObject({ error: 404 });
		expect(
			await run(leaseActions.updateParty, { params, form: { tenantId, joinedOn: '', leftOn: '' } })
		).toMatchObject({ error: 404 });
		for (const action of [leaseActions.updatePersons, leaseActions.deletePersons]) {
			expect(
				await run(action, { params, form: { rowId: 'x', validFrom: '2026-01-01', persons: '3' } })
			).toMatchObject({ error: 404 });
		}
		expect(
			await run(leaseActions.end, {
				params,
				form: { terminatedAt: '2026-03-02', terminatedBy: 'tenant', endDate: '2026-05-31' }
			})
		).toMatchObject({ error: 404 });
		expect(await run(leaseActions.delete, { params, form: {} })).toMatchObject({ error: 404 });
		expect(await run(editActions.update, { params, form: lease() })).toMatchObject({ error: 404 });
	});

	it('sums up rent, balance and deposit and proposes the tenant’s notice period', async () => {
		expect(await run(loadLease, { params: { id } })).toMatchObject({
			data: { lease: { id }, leaseLabel: expect.any(String) }
		});
		expect(await overview(id)).toMatchObject({
			data: {
				currentRent: { total: 80000 },
				deposit: expect.anything(),
				endProposal: { terminatedAt: '2026-03-02', terminatedBy: 'tenant', endDate: '2026-05-31' },
				deadlines: null
			}
		});
	});

	it('redirects successful dialog posts to the overview and keeps rejected input', async () => {
		const path = `/vertraege/${id}`;
		const joining = await seedTenant(db, 'a', { firstName: 'Neu' });
		const add = (joinedOn: string) =>
			run(leaseActions.addParty, {
				params: { id },
				url: `${path}?neu=eintritt&/addParty`,
				form: { tenantId: joining, joinedOn }
			});
		expect(await add('2024-12-01')).toMatchObject({
			fail: 400,
			data: {
				which: 'addParty',
				errors: { joinedOn: expect.any(String) },
				values: { tenantId: joining, joinedOn: '2024-12-01' }
			}
		});
		expect(await add('2025-07-01')).toEqual({ redirect: path });
		expect(
			await run(leaseActions.addPersons, {
				params: { id },
				url: `${path}?neu=personen&/addPersons`,
				form: { validFrom: '2025-07-01', persons: '3' }
			})
		).toEqual({ redirect: path });
		expect(
			await run(leaseActions.end, {
				params: { id },
				url: `${path}?neu=kuendigung&/end`,
				form: { terminatedAt: '2026-03-02', terminatedBy: 'tenant', endDate: '2026-05-31' }
			})
		).toEqual({ redirect: path });
	});

	it('lets a tenant join and another leave the lease, with the dates in the dialog', async () => {
		const joining = await seedTenant(db, 'a', { firstName: 'Neu' });
		const before = (await overview(id)) as { data: { joinable: { id: string }[] } };
		expect(before.data.joinable.map((tenant) => tenant.id)).toEqual([joining]);
		const add = (form: Record<string, string>) =>
			run(leaseActions.addParty, { params: { id }, form });
		expect(await add({ tenantId: joining, joinedOn: '2024-06-01' })).toMatchObject({
			fail: 400,
			data: { which: 'addParty', errors: { joinedOn: expect.any(String) } }
		});
		expect(await add({ tenantId: joining, joinedOn: '2025-07-01' })).toEqual({
			data: { which: 'addParty' }
		});
		const update = (form: Record<string, string>) =>
			run(leaseActions.updateParty, { params: { id }, form });
		expect(await update({ tenantId, joinedOn: '', leftOn: '2025-06-29' })).toMatchObject({
			fail: 400,
			data: { which: 'editParty', errors: { leftOn: expect.any(String) } }
		});
		expect(await update({ tenantId, joinedOn: '', leftOn: '2025-06-30' })).toEqual({
			redirect: `/vertraege/${id}`
		});
		expect(await update({ tenantId: 'x', joinedOn: '', leftOn: '' })).toMatchObject({
			error: 404
		});
		// Every refusal names its field.
		const archived = await seedTenant(db, 'a', { firstName: 'Archiv' });
		await db.update(tenants).set({ archivedAt: '2025-01-01' }).where(eq(tenants.id, archived));
		for (const [form, field] of [
			[{ tenantId: joining, joinedOn: '' }, 'tenantId'],
			[{ tenantId: 'unbekannt', joinedOn: '' }, 'tenantId'],
			[{ tenantId: archived, joinedOn: '' }, 'tenantId'],
			[{ tenantId: '', joinedOn: '' }, 'tenantId'],
			[{ tenantId: archived, joinedOn: 'kein Datum' }, 'joinedOn']
		] as const) {
			expect(await add(form), JSON.stringify(form)).toMatchObject({
				fail: 400,
				data: { which: 'addParty', errors: { [field]: expect.any(String) } }
			});
		}
		for (const [form, field] of [
			[{ tenantId: joining, joinedOn: '2025-07-01', leftOn: '2024-01-01' }, 'leftOn'],
			[{ tenantId: joining, joinedOn: '2025-08-01', leftOn: '2025-07-15' }, 'leftOn'],
			[{ tenantId: joining, joinedOn: '2024-06-01', leftOn: '' }, 'joinedOn']
		] as const) {
			expect(await update(form), JSON.stringify(form)).toMatchObject({
				fail: 400,
				data: { which: 'editParty', errors: { [field]: expect.any(String) } }
			});
		}
		const lease = (await getLease(db, 'a', id))!;
		expect(lease.tenants.map((tenant) => tenant.id)).toEqual([joining]);
		const dialog = (await run(loadOverview, {
			params: { id },
			url: `/vertraege/${id}?mieter=${tenantId}`,
			parent: { lease }
		})) as { data: { editingParty: { leftOn: string } } };
		expect(dialog.data.editingParty.leftOn).toBe('2025-06-30');

		// Nor can the lease end before the new tenant joins.
		expect(
			await run(leaseActions.end, {
				params: { id },
				form: {
					terminatedAt: '2025-03-01',
					terminatedBy: 'tenant',
					endDate: '2025-06-30',
					earlyEndAgreed: 'on'
				}
			})
		).toMatchObject({ fail: 400, data: { which: 'end', errors: { endDate: expect.any(String) } } });

		// The lease form cannot take the joining tenant off again: nobody would be left.
		const edit = (await run(loadEdit, { params: { id }, parent: { lease } })) as {
			data: { defaults: Record<string, string> };
		};
		expect(
			await run(editActions.update, {
				params: { id },
				form: { ...edit.data.defaults, tenantIds: [tenantId] }
			})
		).toMatchObject({ fail: 400, data: { errors: { tenantIds: expect.any(String) } } });
	});

	it('records persons from a date, edits and deletes them, but not the first entry', async () => {
		const add = (form: Record<string, string>) =>
			run(leaseActions.addPersons, { params: { id }, form });
		expect(await add({ validFrom: '2026-01-01', persons: '3' })).toEqual({
			data: { which: 'persons' }
		});
		expect(await add({ validFrom: '2026-01-01', persons: '4' })).toMatchObject({
			fail: 400,
			data: { errors: { validFrom: 'Für dieses Datum gibt es schon einen Eintrag.' } }
		});
		expect(await add({ validFrom: '2024-01-01', persons: '4' })).toMatchObject({
			fail: 400,
			data: { errors: { validFrom: 'Das Datum liegt vor dem Vertragsbeginn.' } }
		});
		expect(await add({ persons: '99' })).toMatchObject({ fail: 400, data: { which: 'persons' } });

		const [first, later] = await listLeasePersons(db, 'a', id);
		const remove = (rowId: string) =>
			run(leaseActions.deletePersons, { params: { id }, form: { rowId } });
		expect(await remove(first.id)).toMatchObject({ fail: 400 });
		expect(await run(leaseActions.deletePersons, { params: { id }, form: {} })).toMatchObject({
			fail: 400
		});
		const update = (form: Record<string, string>) =>
			run(leaseActions.updatePersons, { params: { id }, form });
		expect(await update({ rowId: first.id, validFrom: '2025-01-01', persons: '2' })).toMatchObject({
			fail: 400
		});
		expect(await update({ rowId: later.id, validFrom: '2025-01-01', persons: '2' })).toMatchObject({
			fail: 400,
			data: { which: 'editPersons', errors: { validFrom: expect.any(String) } }
		});
		expect(await update({ rowId: later.id, validFrom: '2024-12-01', persons: '2' })).toMatchObject({
			fail: 400,
			data: { which: 'editPersons', errors: { validFrom: expect.any(String) } }
		});
		expect(await update({ rowId: later.id, persons: '99' })).toMatchObject({
			fail: 400,
			data: { which: 'editPersons' }
		});
		expect(
			await update({ rowId: 'gibt-es-nicht', validFrom: '2026-02-01', persons: '2' })
		).toMatchObject({ error: 404 });
		await add({ validFrom: '2026-06-01', persons: '4' });
		expect(await update({ rowId: later.id, validFrom: '2026-06-01', persons: '2' })).toMatchObject({
			fail: 400,
			data: { which: 'editPersons', errors: { validFrom: expect.any(String) } }
		});
		expect(await update({ rowId: later.id, validFrom: '2026-02-01', persons: '2' })).toEqual({
			redirect: `/vertraege/${id}`
		});
		expect((await listLeasePersons(db, 'a', id))[1]).toMatchObject({
			validFrom: '2026-02-01',
			persons: 2
		});
		expect(await remove(later.id)).toEqual({ redirect: `/vertraege/${id}` });
	});

	it('ends the lease with the notice period unless an earlier end was agreed', async () => {
		const end = (form: Record<string, string>) => run(leaseActions.end, { params: { id }, form });
		const notice = { terminatedAt: '2026-03-02', terminatedBy: 'tenant' };
		expect(await end({ ...notice, endDate: '2026-03-31' })).toMatchObject({
			fail: 400,
			data: { which: 'end', errors: { endDate: expect.stringContaining('§ 573c BGB') } }
		});
		expect(
			await end({
				terminatedAt: '2024-11-02',
				terminatedBy: 'tenant',
				endDate: '2024-12-31',
				earlyEndAgreed: 'on'
			})
		).toMatchObject({
			fail: 400,
			data: { errors: { endDate: 'Das Vertragsende liegt vor dem Vertragsbeginn.' } }
		});
		expect(await end({ terminatedBy: 'niemand' })).toMatchObject({ fail: 400 });
		expect(await end({ ...notice, endDate: '2026-03-31', earlyEndAgreed: 'on' })).toEqual({
			data: { which: 'end' }
		});
		expect(await getLease(db, 'a', id)).toMatchObject({ endDate: '2026-03-31' });
		expect(await overview(id)).toMatchObject({ data: { deadlines: expect.anything() } });
	});

	it('refuses a second lease of the unit at the same time, on create, edit and end', async () => {
		const overlap = expect.stringContaining('schon an einen anderen Vertrag vermietet');
		// The lease from 2025 runs open-ended; a new one from 2026 would share the unit.
		expect(await run(newActions.create, { form: lease() })).toMatchObject({
			fail: 400,
			data: { errors: { startDate: overlap } }
		});
		await run(leaseActions.end, {
			params: { id },
			form: {
				terminatedAt: '2026-03-02',
				terminatedBy: 'tenant',
				endDate: '2026-05-31',
				earlyEndAgreed: 'on'
			}
		});
		const next = idOf(
			await run(newActions.create, { form: { ...lease(), startDate: '2026-06-01' } })
		);
		expect(
			await run(leaseActions.end, {
				params: { id },
				form: { terminatedAt: '2026-03-02', terminatedBy: 'tenant', endDate: '2026-06-30' }
			})
		).toMatchObject({
			fail: 400,
			data: { which: 'end', errors: { endDate: expect.stringContaining('01.06.2026') } }
		});
		const parent = { lease: await getLease(db, 'a', next) };
		const loaded = (await run(loadEdit, { params: { id: next }, parent })) as {
			data: { defaults: Record<string, string> };
		};
		expect(
			await run(editActions.update, {
				params: { id: next },
				form: { ...loaded.data.defaults, tenantIds: [tenantId], startDate: '2026-05-01' }
			})
		).toMatchObject({ fail: 400, data: { errors: { startDate: overlap } } });
	});

	it('names § 580a BGB for the notice period of a commercial lease', async () => {
		const shop = await seedUnit(db, 'a', { name: 'Laden' });
		const commercial = await seedLease(db, 'a', shop.unitId, {
			startDate: '2025-01-01',
			kind: 'commercial'
		});
		expect(
			await run(leaseActions.end, {
				params: { id: commercial },
				form: { terminatedAt: '2026-03-02', terminatedBy: 'landlord', endDate: '2026-03-31' }
			})
		).toMatchObject({
			fail: 400,
			data: { errors: { endDate: expect.stringContaining('§ 580a Abs. 2 BGB') } }
		});
	});

	it('deletes a lease without bookings and keeps one with a payment', async () => {
		const paid = await seedLease(db, 'a', (await seedUnit(db, 'a', { name: 'OG' })).unitId, {
			startDate: '2025-01-01'
		});
		await createPayment(db, contextA, {
			leaseId: paid,
			date: '2026-01-05',
			amount: 80000,
			source: 'manual',
			note: null
		});
		expect(await overview(paid)).toMatchObject({
			data: { deletion: { blockers: [{ text: expect.stringContaining('1\u00a0Zahlung') }] } }
		});
		expect(await run(leaseActions.delete, { params: { id: paid }, form: {} })).toMatchObject({
			fail: 400,
			data: { deleteError: expect.any(String) }
		});
		expect(await run(leaseActions.delete, { params: { id }, form: {} })).toEqual({
			redirect: '/vertraege'
		});
		expect(await getLease(db, 'a', id)).toBeUndefined();
	});

	it('edits the lease and moves the ledger with it', async () => {
		const parent = { lease: await getLease(db, 'a', id) };
		const loaded = (await run(loadEdit, { params: { id }, parent })) as {
			data: { defaults: Record<string, string> };
		};
		expect(loaded.data.defaults).toMatchObject({ baseRent: '600,00', tenantIds: tenantId });
		const form = { ...loaded.data.defaults, tenantIds: [tenantId], baseRent: '620,00' };
		expect(await run(editActions.update, { params: { id }, form })).toEqual({
			redirect: `/vertraege/${id}`
		});
		expect((await getLease(db, 'a', id))?.baseRent).toBe(62000);
		expect(
			await run(editActions.update, { params: { id }, form: { ...form, baseRent: 'viel' } })
		).toMatchObject({ fail: 400, data: { errors: { baseRent: expect.any(String) } } });
		const foreignTenant = await seedTenant(db, 'b');
		expect(
			await run(editActions.update, {
				params: { id },
				form: { ...form, tenantIds: [foreignTenant] }
			})
		).toMatchObject({ fail: 400, data: { errors: { tenantIds: expect.any(String) } } });
		// A later persons entry pins the start.
		await run(leaseActions.addPersons, {
			params: { id },
			form: { validFrom: '2025-06-01', persons: '3' }
		});
		expect(
			await run(editActions.update, {
				params: { id },
				form: { ...form, startDate: '2025-07-01' }
			})
		).toMatchObject({
			fail: 400,
			data: { errors: { startDate: expect.stringContaining('01.06.2025') } }
		});
		// A form error keeps the kind as typed for the deposit hint, the lease's kind otherwise.
		expect(
			await run(editActions.update, {
				params: { id },
				form: { ...form, persons: 'viele', securityDeposit: '5000,00', kind: 'quatsch' }
			})
		).toMatchObject({ fail: 400, data: { depositWarning: expect.stringContaining('551') } });
		expect(
			await run(editActions.update, {
				params: { id },
				form: { ...form, persons: 'viele', baseRent: '' }
			})
		).toMatchObject({ fail: 400, data: { depositWarning: undefined } });
		// The garage typed apart counts towards the Kaltmiete of the lease.
		expect(
			await run(editActions.update, {
				params: { id },
				form: {
					...form,
					persons: 'viele',
					baseRent: '650',
					parkingRent: '100',
					securityDeposit: '2200'
				}
			})
		).toMatchObject({ fail: 400, data: { depositWarning: undefined } });
		expect(
			await run(editActions.update, {
				params: { id },
				form: {
					...form,
					persons: 'viele',
					baseRent: '650',
					parkingRent: '',
					securityDeposit: '2200'
				}
			})
		).toMatchObject({ fail: 400, data: { depositWarning: expect.stringContaining('551') } });
	});

	it('shows room-specific errors when creating, editing or ending a room lease', async () => {
		const { saveRoom } = await import('#lib/server/rooms.ts');
		const { unitId: wgUnitId } = await seedUnit(db, 'a', { floorArea: 60 });
		const room = await saveRoom(db, contextA, wgUnitId, {
			name: 'Nord',
			floorArea: 20,
			startDate: '2026-01-01',
			endDate: '2026-12-31'
		});
		if (!room.ok) throw new Error(room.message);
		const wgLease = () => ({ ...lease(), unitId: wgUnitId });
		// Outside room availability on create.
		expect(
			await run(newActions.create, {
				form: { ...wgLease(), roomId: room.id, startDate: '2025-12-01', endDate: '2026-06-30' }
			})
		).toMatchObject({
			fail: 400,
			data: { errors: { unitId: expect.stringContaining('Zimmer') } }
		});
		// Valid room lease creation.
		const created = await run(newActions.create, {
			form: { ...wgLease(), roomId: room.id, startDate: '2026-01-01', endDate: '2026-06-30' }
		});
		const id = idOf(created);
		// Overlapping room lease on create.
		expect(
			await run(newActions.create, {
				form: { ...wgLease(), roomId: room.id, startDate: '2026-05-01', endDate: '2026-08-31' }
			})
		).toMatchObject({
			fail: 400,
			data: { errors: { startDate: expect.stringContaining('Zimmer') } }
		});
		// Create a second non-overlapping room lease to trigger overlap on edit.
		const second = await run(newActions.create, {
			form: { ...wgLease(), roomId: room.id, startDate: '2026-07-01', endDate: '2026-12-31' }
		});
		const secondId = idOf(second);
		expect(
			await run(editActions.update, {
				params: { id: secondId },
				form: { ...wgLease(), startDate: '2026-06-01', endDate: '2026-12-31' }
			})
		).toMatchObject({
			fail: 400,
			data: { errors: { startDate: expect.stringContaining('Zimmer') } }
		});
		// Move dates outside room availability on edit.
		expect(
			await run(editActions.update, {
				params: { id },
				form: { ...wgLease(), startDate: '2025-12-01', endDate: '2026-06-30' }
			})
		).toMatchObject({
			fail: 400,
			data: { errors: { unitId: expect.stringContaining('Zimmer') } }
		});
		// End date beyond room availability on end action.
		expect(
			await run(leaseActions.end, {
				params: { id },
				form: { terminatedAt: '2026-03-01', terminatedBy: 'tenant', endDate: '2027-01-31' }
			})
		).toMatchObject({
			fail: 400,
			data: { errors: { endDate: expect.stringContaining('Zimmervermietung') } }
		});
	});
});
