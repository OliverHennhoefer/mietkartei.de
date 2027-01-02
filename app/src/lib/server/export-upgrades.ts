import journal from '../../../drizzle/meta/_journal.json';

// Upgrades of export.json: an export records the schema it was written with (`schema`, the tag of
// the last migration of that instance). Before a restore, every migration the export does not
// have yet gets the chance to change its rows the way it changed the databases, so an export of
// an older instance restores without losing what that migration would have kept. The spec checks
// that every migration that moves, renames or drops data has an entry here.

/** The rows of export.json per SQL table name; keys of a row are the schema's property names. */
export type ExportTables = Record<string, Record<string, unknown>[]>;

/** Changes the rows of an older export like the migration changed the database. */
export type ExportUpgrade = (tables: ExportTables) => void;

/** The migrations of this version, oldest first. */
export const migrationTags: readonly string[] = journal.entries.map((entry) => entry.tag);

/** The schema an export of this version records. */
export const currentSchema = migrationTags[migrationTags.length - 1];

/**
 * The first migration after the oldest export a restore has to read: exports exist since the
 * internal go-live on 2 November 2026, which ran 0055_notifications.
 */
export const firstUpgradedMigration = '0056_parking_rent';

/**
 * Exports written before they recorded their schema (until November 2026) are from somewhere
 * between 0055 and 0066. They get every upgrade, so each upgrade only changes rows that still
 * have the old shape.
 */
export const unrecordedSchema = '0055_notifications';

/**
 * One entry per migration since firstUpgradedMigration that moves, renames or drops data: the
 * upgrade, or null when the rows of an export need no change (say why next to it).
 */
export const exportUpgrades: Record<string, ExportUpgrade | null> = {
	// Deleted the ntfy channels; notification channels are not in an export.
	'0057_push_channels': null,
	// Rebuilt matching_rules with a name, which the migration set to "Miete <unit>" for the rules
	// of a lease; the new columns elsewhere start empty, as the migration left them.
	'0064_contra_accounts': (tables) => {
		const units = new Map((tables.units ?? []).map((unit) => [unit.id, unit]));
		const leases = new Map((tables.leases ?? []).map((lease) => [lease.id, lease]));
		for (const rule of tables.matching_rules ?? []) {
			if ('name' in rule) continue;
			const unit = units.get(leases.get(rule.leaseId)?.unitId);
			rule.name = unit ? `Miete ${String(unit.name)}` : null;
		}
	},
	// Gave every log entry the name of its user, from the users of the export as the migration
	// took them from the database.
	'0068_audit_actor_name': (tables) => {
		const users = new Map((tables.users ?? []).map((user) => [user.id, user]));
		for (const entry of tables.audit_log ?? []) {
			if ('actorName' in entry) continue;
			const user = users.get(entry.userId);
			const name = typeof user?.name === 'string' ? user.name.trim() : '';
			entry.actorName = user ? name || user.email : null;
		}
	},
	// Rebuilt every table with a foreign key to drop its delete action; no row or value changed.
	'0069_foreign_keys_without_actions': null,
	// Moved the account and role of each user into memberships.
	'0070_memberships': (tables) => {
		for (const user of tables.users ?? []) {
			if (!('accountId' in user)) continue;
			(tables.memberships ??= []).push({
				userId: user.id,
				accountId: user.accountId,
				role: user.role,
				createdAt: user.createdAt
			});
			delete user.accountId;
			delete user.role;
		}
	},
	// Made the main tenant, the corrected statement and a task's follow-up foreign keys; links to
	// rows that no longer existed became null.
	'0071_soft_references_as_foreign_keys': (tables) => {
		const unlink = (table: string, column: string, target: string) => {
			const ids = new Set((tables[target] ?? []).map((row) => row.id));
			for (const row of tables[table] ?? []) {
				if (row[column] != null && !ids.has(row[column])) row[column] = null;
			}
		};
		unlink('leases', 'mainTenantId', 'tenants');
		unlink('operating_cost_statements', 'correctsId', 'operating_cost_statements');
		unlink('tasks', 'followUpId', 'tasks');
	},
	// Gave every rule a direction: incoming for the rules of a lease, which only ever took
	// incoming money, both for the rules of a Gegenkonto.
	'0080_rule_direction': (tables) => {
		for (const rule of tables.matching_rules ?? []) {
			if ('direction' in rule) continue;
			rule.direction = rule.leaseId ? 'incoming' : 'both';
		}
	},
	// The profile IBAN becomes a bank account exactly once, including on an older JSON restore.
	'0100_rent_accounts': (tables) => {
		const [profile] = tables.accounts ?? [];
		const normalize = (value: unknown) =>
			typeof value === 'string' ? value.replaceAll(' ', '').toUpperCase() : '';
		const iban = normalize(profile?.iban);
		if (!iban) return;
		const banks = (tables.bank_accounts ??= []);
		if (banks.some((bank) => normalize(bank?.iban) === iban)) return;
		const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
		banks.push({
			id: crypto.randomUUID(),
			accountId: profile.id,
			iban,
			name: text(profile.bankName) || 'Mietkonto',
			holder: text(profile.landlordName),
			fromProfile: true
		});
	},
	// Existing account-level sender details become the default sender profile once, including on older JSON restores.
	'0120_sender_profiles': (tables) => {
		const [profile] = tables.accounts ?? [];
		if (!profile) return;
		const trimmed = (value: unknown) => (typeof value === 'string' ? value.trim() || null : null);
		const landlordName = trimmed(profile.landlordName);
		const street = trimmed(profile.street);
		const postalCode = trimmed(profile.postalCode);
		const city = trimmed(profile.city);
		if (!landlordName && !street && !postalCode && !city) return;
		const senders = (tables.sender_profiles ??= []);
		if (senders.some((sender) => sender?.accountId === profile.id && sender?.isDefault === true))
			return;
		senders.push({
			id: crypto.randomUUID(),
			accountId: profile.id,
			landlordName,
			street,
			postalCode,
			city,
			isDefault: true
		});
	}
};

export type SchemaCheck = { ok: true; upgrades: ExportUpgrade[] } | { ok: false };

/**
 * The upgrades an export of `schema` needs here, oldest first; not ok for a schema this version
 * does not know, such as one of a newer version.
 */
export function upgradesFor(schema: unknown): SchemaCheck {
	const from = schema === undefined ? unrecordedSchema : schema;
	const index = migrationTags.indexOf(from as string);
	if (typeof from !== 'string' || index < 0) return { ok: false };
	const upgrades = migrationTags
		.slice(index + 1)
		.map((tag) => exportUpgrades[tag])
		.filter((upgrade): upgrade is ExportUpgrade => typeof upgrade === 'function');
	return { ok: true, upgrades };
}
