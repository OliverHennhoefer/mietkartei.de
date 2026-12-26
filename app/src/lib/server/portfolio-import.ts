import { asc, eq } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import { firstOfMonth, formatDate, monthOf, today } from '../dates';
import { nameKey, sameAddress } from '../domain/portfolio-import';
import { personName } from '../format';
import { formDataOf } from '../forms/fields';
import { parseLease, parseNewTenants } from '../forms/leases';
import { newTenantOf } from '../new-tenant';
import { parseProperty, parseUnit } from '../validation';
import { auditEntry, type AuditContext } from './audit';
import type { Database } from './db';
import { insertInChunks, runBatch } from './db/batch';
import { properties, tenants, units } from './db/schema';
import { newChargeLeases, newLeaseStatements, runOverlapGuarded } from './leases';
import { chargeSyncStatements } from './ledger';
import { assertQuota } from './quotas';

/** Re-read on submit. No account, object links or personal data from a PDF are trusted. */
export async function portfolioOptions(db: Database, accountId: string) {
	const [houses, flats, people] = await Promise.all([
		db
			.select({
				id: properties.id,
				name: properties.name,
				kind: properties.kind,
				street: properties.street,
				postalCode: properties.postalCode,
				city: properties.city,
				state: properties.state,
				archivedAt: properties.archivedAt
			})
			.from(properties)
			.where(eq(properties.accountId, accountId))
			.orderBy(asc(properties.name)),
		db
			.select({
				id: units.id,
				name: units.name,
				propertyId: units.propertyId,
				kind: units.kind,
				floorArea: units.floorArea
			})
			.from(units)
			.where(eq(units.accountId, accountId))
			.orderBy(asc(units.name)),
		db
			.select({
				id: tenants.id,
				firstName: tenants.firstName,
				lastName: tenants.lastName,
				companyName: tenants.companyName,
				email: tenants.email,
				archivedAt: tenants.archivedAt
			})
			.from(tenants)
			.where(eq(tenants.accountId, accountId))
			.orderBy(asc(tenants.lastName))
	]);
	return { houses, flats, people };
}

type Result = { href: string } | { errors: Record<string, string> };

export async function importPortfolio(
	db: Database,
	context: AuditContext,
	form: FormData
): Promise<Result> {
	if (form.get('confirmed') !== 'on')
		return { errors: { confirmed: 'Bitte prüfe und bestätige die Angaben.' } };
	const mode = form.get('mode');
	if (mode !== 'unit' && mode !== 'lease')
		return { errors: { mode: 'Bitte wähle, welche Daten du übernehmen möchtest.' } };

	const { accountId } = context;
	const { houses, flats, people } = await portfolioOptions(db, accountId);
	const text = (key: string) => {
		const value = form.get(key);
		return typeof value === 'string' ? value.trim() : '';
	};
	const existingProperty = text('propertyId');
	const existingUnit = text('unitId');
	const propertyId = existingProperty || crypto.randomUUID();
	const unitId = existingUnit || crypto.randomUUID();
	const statements: BatchItem<'sqlite'>[] = [];
	const property = houses.find((house) => house.id === existingProperty && !house.archivedAt);
	if (existingProperty) {
		if (!property) return { errors: { propertyId: 'Dieses Objekt ist nicht verfügbar.' } };
	} else {
		const parsed = parseProperty(
			formDataOf({
				name: text('propertyName'),
				street: text('street'),
				city: text('city'),
				postalCode: text('postalCode'),
				kind: text('propertyKind')
			})
		);
		if (!parsed.ok) {
			const { name, kind, ...errors } = parsed.errors;
			return {
				errors: {
					...errors,
					...(name && { propertyName: name }),
					...(kind && { propertyKind: kind })
				}
			};
		}
		// Each separately billed condominium needs its own property, even within one WEG.
		const separate = parsed.data.kind === 'condominium' && form.get('separateCondominium') === 'on';
		const match = houses.find(
			(house) =>
				sameAddress(house, parsed.data) &&
				(!separate ||
					house.kind !== 'condominium' ||
					nameKey(house.name) === nameKey(parsed.data.name))
		);
		if (match)
			return {
				errors: {
					propertyId: match.archivedAt
						? 'Ein Objekt mit dieser Adresse ist archiviert. Hole es zuerst aus dem Archiv.'
						: 'Diese Adresse gibt es schon. Wähle das vorhandene Objekt aus.'
				}
			};
		await assertQuota(db, accountId, 'properties');
		statements.push(db.insert(properties).values({ ...parsed.data, accountId, id: propertyId }));
	}

	if (existingUnit) {
		const flat = flats.find((row) => row.id === unitId && row.propertyId === propertyId);
		if (!flat || flat.kind !== 'apartment' || mode === 'unit')
			return { errors: { unitId: 'Wähle für den Mietvertrag eine Wohnung dieses Objekts aus.' } };
	} else {
		const parsed = parseUnit(
			formDataOf({
				name: text('unitName'),
				kind: 'apartment',
				floorArea: text('floorArea'),
				notes: mode === 'unit' ? text('notes') : ''
			})
		);
		if (!parsed.ok) {
			const { name, ...errors } = parsed.errors;
			return { errors: { ...errors, ...(name && { unitName: name }) } };
		}
		if (
			flats.some(
				(flat) => flat.propertyId === propertyId && nameKey(flat.name) === nameKey(parsed.data.name)
			)
		)
			return { errors: { unitName: 'Diese Einheit gibt es im Objekt bereits.' } };
		await assertQuota(db, accountId, 'units');
		statements.push(db.insert(units).values({ ...parsed.data, id: unitId, accountId, propertyId }));
	}

	if (mode === 'unit') {
		await runBatch(db, [
			...statements,
			auditEntry(db, context, 'unit', unitId, 'import', 'Wohnung aus Dokumenten übernommen')
		]);
		return { href: '/objekte/' + propertyId + '/einheiten/' + unitId };
	}

	// Restrict the lease to the fields actually shown in the review. In particular there
	// are no extra unit IDs, opening balance, payments or prior-year charges to import.
	const tenantIds = form.getAll('tenantIds').map(String);
	const fields = formDataOf({
		unitId,
		tenantIds,
		kind: 'residential',
		rentModel: 'fixed',
		operatingCostModel: text('operatingCostModel'),
		heatingCostModel: text('heatingCostModel'),
		startDate: text('startDate'),
		endDate: text('endDate'),
		persons: text('persons'),
		baseRent: text('baseRent'),
		securityDeposit: text('securityDeposit'),
		operatingCostPrepayment: text('operatingCostPrepayment'),
		heatingCostPrepayment: text('heatingCostPrepayment'),
		notes: text('notes'),
		amountInput: text('amountInput')
	});
	const lease = parseLease(fields, { newTenants: true });
	const created = parseNewTenants(fields);
	if (!lease.ok || !created.ok)
		return { errors: { ...(lease.ok ? {} : lease.errors), ...(created.ok ? {} : created.errors) } };
	const { newTenants } = created.data;
	const { data: input } = lease;
	const existingIds = new Set(
		people.filter((tenant) => !tenant.archivedAt).map((tenant) => tenant.id)
	);
	if (
		tenantIds.length !== input.tenantIds.length + newTenants.length ||
		input.tenantIds.some((id) => !existingIds.has(id)) ||
		new Set(tenantIds).size !== tenantIds.length
	)
		return {
			errors: {
				tenantIds:
					'Prüfe die Mieterauswahl. Jeder Mieter muss verfügbar und einmal ausgewählt sein.'
			}
		};
	const names = new Set(people.map((tenant) => nameKey(personName(tenant))));
	for (const person of newTenants) {
		const key = nameKey(personName(person));
		if (names.has(key))
			return {
				errors: { tenantIds: 'Diesen Namen gibt es schon. Prüfe die Mieterauswahl und das Archiv.' }
			};
		names.add(key);
	}
	const rows = newTenants.map((tenant) => ({ ...tenant, id: crypto.randomUUID(), accountId }));
	let next = 0;
	input.tenantIds = tenantIds.map((value) => (newTenantOf(value) ? rows[next++].id : value));
	const monthStart = firstOfMonth(monthOf(today()));
	input.ledgerStart = input.startDate > monthStart ? input.startDate : monthStart;
	await assertQuota(db, accountId, 'leases');
	if (rows.length) await assertQuota(db, accountId, 'tenants', rows.length);
	const id = crypto.randomUUID();
	const entries = [{ id, input }];
	const charges = await chargeSyncStatements(
		db,
		accountId,
		await newChargeLeases(
			db,
			accountId,
			entries,
			existingUnit ? undefined : { id: unitId, state: property?.state ?? null }
		)
	);
	const overlap = await runOverlapGuarded(
		db,
		accountId,
		{
			id,
			unitIds: [unitId],
			startDate: input.startDate,
			endDate: input.endDate
		},
		[
			...statements,
			...insertInChunks(db, tenants, rows),
			...newLeaseStatements(db, context, entries),
			...charges.statements,
			auditEntry(db, context, 'lease', id, 'import', 'Mietvertrag aus Dokumenten übernommen')
		]
	);
	if (overlap)
		return {
			errors: {
				startDate:
					'Für diese Wohnung gibt es im Zeitraum schon einen Mietvertrag ab ' +
					formatDate(overlap) +
					'.'
			}
		};
	return { href: '/vertraege/' + id };
}
