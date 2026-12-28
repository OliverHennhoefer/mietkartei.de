import Sqlite from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TestProject } from 'vitest/node';

const migrationsFolder = fileURLToPath(new URL('../../../drizzle', import.meta.url));

/**
 * Runs all Drizzle migrations once per Vitest invocation and writes the serialized empty SQLite
 * database to a temporary file so test files deserialize it instead of re-applying every migration.
 */
export default function setup(project?: TestProject) {
	// Skip cross-run snapshot caching in watch mode so newly generated migrations take effect immediately.
	if (project?.config.watch || process.env.MIETKARTEI_TEST_MIGRATED_DB) return;
	const dir = mkdtempSync(join(tmpdir(), 'mietkartei-vitest-'));
	const snapshotPath = join(dir, 'migrated.sqlite');
	const client = new Sqlite(':memory:');
	try {
		client.pragma('foreign_keys = ON');
		migrate(drizzle(client), { migrationsFolder });
		writeFileSync(snapshotPath, client.serialize());
	} catch (error) {
		rmSync(dir, { recursive: true, force: true });
		throw error;
	} finally {
		client.close();
	}
	process.env.MIETKARTEI_TEST_MIGRATED_DB = snapshotPath;
	return () => {
		delete process.env.MIETKARTEI_TEST_MIGRATED_DB;
		rmSync(dir, { recursive: true, force: true });
	};
}
