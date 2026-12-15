import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '#lib/server/db/index.ts';
import { users } from '#lib/server/db/schema.ts';
import { outcome, ownerA, routeEvent, seedUnit, testDatabase } from '#lib/server/testing.ts';
import { load as loadProperties } from '../../objekte/+page.server';
import { optionalNavSections } from '#lib/navigation.ts';
import { load as loadLayout } from '../../+layout.server';
import { actions, load } from './+page.server';

const env = vi.hoisted(() => ({
	DEMO: false,
	HOSTED: false,
	ASSISTANT_PROVIDER: '',
	ASSISTANT_API_KEY: '',
	ASSISTANT_KEY_SECRET: '',
	FEEDBACK_URL: 'off'
}));
// The other variables keep their defaults; these follow what a test sets.
vi.mock('$app/env/private', async (importOriginal) => {
	const actual = await importOriginal<Record<string, unknown>>();
	return new Proxy(actual, {
		get: (target, name: string) => (name in env ? env[name as keyof typeof env] : target[name])
	});
});

const shownSections = optionalNavSections.map((section) => section.href);

let db: Database;

beforeEach(async () => {
	db = await testDatabase();
});

function run(handler: (event: never) => unknown, options: Parameters<typeof routeEvent>[1] = {}) {
	return outcome(() => handler(routeEvent(db, options)));
}

describe('einstellungen/darstellung', () => {
	it('hides and shows the maps of the property list', async () => {
		await seedUnit(db, 'a');
		expect(await run(load)).toEqual({
			data: {
				theme: 'system',
				amountInput: 'comma',
				showPropertyMaps: true,
				hiddenNavSections: [],
				assistant: false,
				showAssistant: true
			}
		});
		expect(await run(loadProperties)).toMatchObject({
			data: { showMaps: true, properties: [{ position: [expect.any(Number), expect.any(Number)] }] }
		});

		expect(await run(actions.default, { form: { navSection: shownSections } })).toEqual({
			data: { saved: true }
		});
		expect(await run(load)).toEqual({
			data: {
				theme: 'system',
				amountInput: 'comma',
				showPropertyMaps: false,
				hiddenNavSections: [],
				assistant: false,
				showAssistant: true
			}
		});
		expect(await run(loadProperties)).toMatchObject({
			data: { showMaps: false, properties: [{ position: null }] }
		});

		await run(actions.default, { form: { showPropertyMaps: 'on', navSection: shownSections } });
		expect(await run(load)).toEqual({
			data: {
				theme: 'system',
				amountInput: 'comma',
				showPropertyMaps: true,
				hiddenNavSections: [],
				assistant: false,
				showAssistant: true
			}
		});
	});

	it('hides the chat assistant for the user, where the instance has one', async () => {
		Object.assign(env, { ASSISTANT_PROVIDER: 'anthropic', ASSISTANT_API_KEY: 'key' });
		try {
			expect(await run(loadLayout)).toMatchObject({ data: { assistant: true } });
			await run(actions.default, { form: { navSection: shownSections } });
			expect(await run(load)).toMatchObject({ data: { assistant: true, showAssistant: false } });
			expect(await run(loadLayout)).toMatchObject({ data: { assistant: false } });
			await run(actions.default, { form: { showAssistant: 'on', navSection: shownSections } });
			expect(await run(loadLayout)).toMatchObject({ data: { assistant: true } });
		} finally {
			Object.assign(env, { ASSISTANT_PROVIDER: '', ASSISTANT_API_KEY: '' });
		}
		// Without one (even if own keys are enabled on the instance), saving the page leaves the choice as it was.
		Object.assign(env, { ASSISTANT_KEY_SECRET: 'ein langes geheimnis' });
		try {
			await run(actions.default, { form: { navSection: shownSections } });
			expect(await run(load)).toMatchObject({ data: { assistant: false, showAssistant: true } });
		} finally {
			Object.assign(env, { ASSISTANT_KEY_SECRET: '' });
		}
	});

	it('hides the unticked optional sections of the sidebar and keeps the essential ones', async () => {
		await seedUnit(db, 'a');
		expect(await run(loadLayout)).toMatchObject({ data: { hiddenNavSections: [] } });

		// Ticked: Fristen and Dokumente; essential paths and unknown ones change nothing.
		await run(actions.default, {
			form: { navSection: ['/dokumente', '/fristen', '/objekte', '/nirgends'] }
		});
		const hidden = ['/auswertung', '/vermietung', '/dienstleister', '/bank', '/betriebskosten'];
		expect(await run(load)).toMatchObject({ data: { hiddenNavSections: hidden } });
		expect(await run(loadLayout)).toMatchObject({ data: { hiddenNavSections: hidden } });

		// Only this user's sidebar changes.
		const stored = await db.select({ id: users.id, hidden: users.hiddenNavSections }).from(users);
		expect(
			stored.filter((row) => row.id !== ownerA.id).every((row) => row.hidden.length === 0)
		).toBe(true);

		// A path stored by hand that names no optional section is not hidden.
		await db
			.update(users)
			.set({ hiddenNavSections: ['/aufgaben', '/bank'] })
			.where(eq(users.id, ownerA.id));
		expect(await run(load)).toMatchObject({ data: { hiddenNavSections: ['/bank'] } });

		await run(actions.default, { form: { navSection: shownSections } });
		expect(await run(loadLayout)).toMatchObject({ data: { hiddenNavSections: [] } });
	});

	it('saves the colour scheme and ignores unknown ones', async () => {
		await seedUnit(db, 'a');
		const theme = async () =>
			(await db.select({ theme: users.theme }).from(users).where(eq(users.id, ownerA.id)))[0]
				?.theme;
		expect(await theme()).toBe('system');

		const event = routeEvent(db, { form: { theme: 'dark' } }) as { locals: App.Locals };
		await outcome(() => actions.default(event as never));
		expect(await theme()).toBe('dark');
		expect(event.locals.theme).toBe('dark');
		expect(await run(load, { theme: 'dark' })).toMatchObject({
			data: { theme: 'dark' }
		});

		await run(actions.default, { form: { theme: 'neon' } });
		expect(await theme()).toBe('dark');
		await run(actions.default, { form: { theme: 'light' } });
		expect(await theme()).toBe('light');
	});

	it('saves how the user types amounts and ignores unknown ways', async () => {
		const stored = async () =>
			(
				await db
					.select({ amountInput: users.amountInput })
					.from(users)
					.where(eq(users.id, ownerA.id))
			)[0]?.amountInput;
		await seedUnit(db, 'a');
		expect(await stored()).toBe('comma');

		const event = routeEvent(db, { form: { amounts: 'datev' } }) as { locals: App.Locals };
		await outcome(() => actions.default(event as never));
		expect(await stored()).toBe('datev');
		expect(event.locals.user?.amountInput).toBe('datev');
		expect(ownerA.amountInput).toBe('comma');

		await run(actions.default, { form: { amounts: 'roman' } });
		expect(await stored()).toBe('datev');
		await run(actions.default, { form: { amounts: 'comma' } });
		expect(await stored()).toBe('comma');
	});
});
