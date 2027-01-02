import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
	currentSchema,
	exportUpgrades,
	firstUpgradedMigration,
	migrationTags,
	unrecordedSchema,
	upgradesFor
} from './export-upgrades';

const folder = 'drizzle';

/** Whether a migration changes rows that exist, not only adds tables, columns or indexes. */
function movesData(sql: string): boolean {
	const statements = sql
		.split('--> statement-breakpoint')
		.map((statement) => statement.replace(/^\s*FOREIGN KEY .*$/gm, ''));
	return statements.some((statement) =>
		/^\s*(UPDATE\s|DELETE\s|INSERT\s+INTO\s)|\sRENAME\s|\sDROP\s+COLUMN\s|^\s*DROP\s+TABLE\s/im.test(
			statement
		)
	);
}

describe('export upgrades', () => {
	it('names the schema of this version and knows every migration', () => {
		const files = readdirSync(folder)
			.filter((file) => file.endsWith('.sql'))
			.map((file) => file.slice(0, -4))
			.sort();
		expect(migrationTags).toEqual(files);
		expect(currentSchema).toBe(files.at(-1));
		expect(migrationTags).toContain(firstUpgradedMigration);
		expect(migrationTags.indexOf(unrecordedSchema)).toBe(
			migrationTags.indexOf(firstUpgradedMigration) - 1
		);
	});

	it('has an entry for every migration that moves, renames or drops data', () => {
		const since = migrationTags.slice(migrationTags.indexOf(firstUpgradedMigration));
		const moving = since.filter((tag) => movesData(readFileSync(`${folder}/${tag}.sql`, 'utf8')));
		expect(moving).toContain('0064_contra_accounts');
		// A new migration that changes rows needs an upgrade in exportUpgrades, or null when an
		// older export needs none, so restoring an older export keeps what the migration kept.
		expect(Object.keys(exportUpgrades).sort()).toEqual(moving);
	});

	it('lists the upgrades after the schema of an export, and none for an unknown one', () => {
		expect(upgradesFor(currentSchema)).toEqual({ ok: true, upgrades: [] });
		expect(upgradesFor('0063_deleted_accounts')).toEqual({
			ok: true,
			upgrades: [
				exportUpgrades['0064_contra_accounts'],
				exportUpgrades['0068_audit_actor_name'],
				exportUpgrades['0070_memberships'],
				exportUpgrades['0071_soft_references_as_foreign_keys'],
				exportUpgrades['0080_rule_direction'],
				exportUpgrades['0100_rent_accounts'],
				exportUpgrades['0120_sender_profiles']
			]
		});
		expect(upgradesFor(undefined)).toEqual(upgradesFor(unrecordedSchema));
		expect(upgradesFor('0999_future')).toEqual({ ok: false });
		expect(upgradesFor(null)).toEqual({ ok: false });
	});
});

describe('0071_soft_references_as_foreign_keys', () => {
	it('unlinks the main tenant, correction and follow-up that the export does not hold', () => {
		const tables = {
			tenants: [{ id: 't' }],
			leases: [
				{ id: 'l1', mainTenantId: 't' },
				{ id: 'l2', mainTenantId: 'gone' },
				{ id: 'l3', mainTenantId: null }
			],
			operating_cost_statements: [
				{ id: 's1', correctsId: null },
				{ id: 's2', correctsId: 's1' },
				{ id: 's3', correctsId: 'gone' }
			],
			tasks: [
				{ id: 'a', followUpId: 'b' },
				{ id: 'b', followUpId: 'gone' }
			]
		};
		exportUpgrades['0071_soft_references_as_foreign_keys']!(tables);
		expect(tables.leases.map((row) => row.mainTenantId)).toEqual(['t', null, null]);
		expect(tables.operating_cost_statements.map((row) => row.correctsId)).toEqual([
			null,
			's1',
			null
		]);
		expect(tables.tasks.map((row) => row.followUpId)).toEqual(['b', null]);
	});
});

describe('0080_rule_direction', () => {
	it('gives the rules of a lease the direction incoming, the others both', () => {
		const tables = {
			matching_rules: [
				{ id: 'rent', leaseId: 'l', contraAccountId: null },
				{ id: 'cost', leaseId: null, contraAccountId: 'c' },
				{ id: 'new', leaseId: null, contraAccountId: 'c', direction: 'outgoing' }
			]
		};
		exportUpgrades['0080_rule_direction']!(tables);
		expect(tables.matching_rules.map((rule) => [rule.id, rule.direction])).toEqual([
			['rent', 'incoming'],
			['cost', 'both'],
			['new', 'outgoing']
		]);
	});
});

describe('0120_sender_profiles', () => {
	it('creates one trimmed default sender profile when account fields are present and none exists yet', () => {
		const nonEmpty: Record<string, Record<string, unknown>[]> = {
			accounts: [
				{
					id: 'a',
					landlordName: '  Erika Vermieter  ',
					street: 'Hauptstraße 1',
					postalCode: ' 10115 ',
					city: ''
				}
			]
		};
		exportUpgrades['0120_sender_profiles']!(nonEmpty);
		expect(nonEmpty.sender_profiles).toMatchObject([
			{
				accountId: 'a',
				landlordName: 'Erika Vermieter',
				street: 'Hauptstraße 1',
				postalCode: '10115',
				city: null,
				isDefault: true
			}
		]);
		// Idempotent when run again.
		exportUpgrades['0120_sender_profiles']!(nonEmpty);
		expect(nonEmpty.sender_profiles).toHaveLength(1);

		// Whitespace-only account creates no row.
		const empty: Record<string, Record<string, unknown>[]> = {
			accounts: [{ id: 'b', landlordName: '   ', street: null, postalCode: '', city: null }]
		};
		exportUpgrades['0120_sender_profiles']!(empty);
		expect(empty.sender_profiles).toBeUndefined();
	});
});
