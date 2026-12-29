import { beforeEach, describe, expect, it } from 'vitest';
import type { Database } from './db';
import { dismissedHints } from './db/schema';
import {
	dismissHints,
	hintKey,
	isHintKey,
	restoreHints,
	statementHintScope,
	withDismissals
} from './hints';
import { contextB, ownerA, testDatabase, seedMember } from './testing';

let db: Database;

beforeEach(async () => {
	db = await testDatabase();
});

const hints = [
	{ code: 'above_benchmark', message: 'Versicherungen: 0,66 € je m² und Monat', blocking: false },
	{ code: 'no_weight', message: 'Der Beleg lässt sich nicht verteilen', blocking: true }
];

describe('hintKey', () => {
	it('depends on the place and the text', async () => {
		const key = await hintKey('steuer:p:2025', 'Text');
		expect(key).toBe('4d01930956f57687c4cf928ad1b7e6132bb1133371492028b7e08df76800e1ca');
		expect(isHintKey(key)).toBe(true);
		expect(await hintKey('steuer:p:2025', 'Text')).toBe(key);
		expect(await hintKey('steuer:p:2024', 'Text')).not.toBe(key);
		expect(await hintKey('steuer:p:2025', 'Anderer Text')).not.toBe(key);
	});

	it('takes nothing but a hex SHA-256 as a key', () => {
		expect(isHintKey('a'.repeat(64))).toBe(true);
		expect(isHintKey('A'.repeat(64))).toBe(false);
		expect(isHintKey('a'.repeat(63))).toBe(false);
		expect(isHintKey(undefined)).toBe(false);
	});
});

describe('withDismissals', () => {
	it('keeps the same fact closed across wording and link changes, only for this period and user', async () => {
		const scope = statementHintScope('p', '2025-01-01');
		const hint = { message: 'Betrag prüfen', identity: ['difference', 'item', 12345] } as const;
		const [original] = await withDismissals(db, ownerA.id, scope, [hint]);
		expect(isHintKey(original.key)).toBe(true);
		await dismissHints(db, ownerA, [original.key]);
		const revised = { ...hint, message: 'Betrag prüfen.', href: '/neu' };
		const current = await withDismissals(db, ownerA.id, scope, [
			revised,
			hint,
			{ ...revised, identity: ['difference', 'item', 12346] },
			{ ...revised, identity: ['difference', 'other', 12345] },
			{ ...revised, identity: ['another_rule', 'item', 12345] }
		]);
		expect(current.map((h) => h.dismissed)).toEqual([true, false, false, false]);
		expect(current[0]).toMatchObject({ ...revised, key: original.key });
		expect(await hintKey(statementHintScope('q', '2025-01-01'), hint)).not.toBe(original.key);
		expect(await hintKey(statementHintScope('p', '2024-01-01'), hint)).not.toBe(original.key);
		await restoreHints(db, contextB.userId, [original.key]);
		expect(await withDismissals(db, contextB.userId, scope, [hint])).toMatchObject([
			{ dismissed: false }
		]);
		expect(await withDismissals(db, ownerA.id, scope, [hint])).toMatchObject([{ dismissed: true }]);
		await restoreHints(db, ownerA.id, [original.key]);
		expect(await withDismissals(db, ownerA.id, scope, [revised])).toMatchObject([
			{ dismissed: false }
		]);
	});

	it('retains the blocker even when a duplicate was closed before', async () => {
		const hint = { ...hints[0], identity: ['rule', 'u1'] } as const;
		const blocking = { ...hint, blocking: true, message: 'Freigabe gesperrt' };
		await dismissHints(db, ownerA, [await hintKey('x', hint)]);
		for (const same of [
			[hint, blocking],
			[blocking, hint]
		]) {
			expect(await withDismissals(db, ownerA.id, 'x', same)).toMatchObject([
				{ ...blocking, dismissed: false }
			]);
		}
	});

	it('restores a frozen warning by its original key without silencing a new draft', async () => {
		const scope = statementHintScope('p', '2025-01-01');
		const frozen = { code: 'no_lease', unitId: 'old', message: 'Einheit EG ohne Mieter' };
		const key = await hintKey(scope, frozen.message);
		await dismissHints(db, ownerA, [key]);
		expect(await withDismissals(db, ownerA.id, scope, [frozen])).toMatchObject([
			{ key, dismissed: true }
		]);
		const draft = { ...frozen, unitId: 'new', identity: ['no_lease', 'new'] as const };
		const [current] = await withDismissals(db, ownerA.id, scope, [draft]);
		expect(current.dismissed).toBe(false);
		await dismissHints(db, ownerA, [current.key]);
		await restoreHints(db, ownerA.id, [key]);
		expect(await withDismissals(db, ownerA.id, scope, [frozen])).toMatchObject([
			{ key, dismissed: false }
		]);
		expect(await withDismissals(db, ownerA.id, scope, [draft])).toMatchObject([
			{ dismissed: true }
		]);
	});

	it('marks what the user closed, for that user only', async () => {
		const before = await withDismissals(db, ownerA.id, 'abrechnung:p:2024-01-01', hints);
		expect(before.map((hint) => hint.dismissed)).toEqual([false, false]);

		await dismissHints(db, ownerA, [before[0].key]);
		const after = await withDismissals(db, ownerA.id, 'abrechnung:p:2024-01-01', hints);
		expect(after.map((hint) => hint.dismissed)).toEqual([true, false]);
		expect(after[0]).toMatchObject({ code: 'above_benchmark', key: before[0].key });

		await seedMember(db, {
			id: 'user-a2',
			accountId: 'a',
			email: 'a2@example.org',
			passwordHash: 'x',
			role: 'manager'
		});
		const other = await withDismissals(db, 'user-a2', 'abrechnung:p:2024-01-01', hints);
		expect(other.map((hint) => hint.dismissed)).toEqual([false, false]);
	});

	it('shows a closed Hinweis again once its text changes', async () => {
		const [first] = await withDismissals(db, ownerA.id, 'steuer:p:2025', hints);
		await dismissHints(db, ownerA, [first.key]);
		const changed = [{ ...hints[0], message: 'Versicherungen: 0,70 € je m² und Monat' }];
		const [again] = await withDismissals(db, ownerA.id, 'steuer:p:2025', changed);
		expect(again.dismissed).toBe(false);
	});

	it('never hides a Hinweis that blocks the approval', async () => {
		const keyed = await withDismissals(db, ownerA.id, 'x', hints);
		await dismissHints(db, ownerA, [keyed[1].key]);
		const after = await withDismissals(db, ownerA.id, 'x', hints);
		expect(after[1].dismissed).toBe(false);
	});

	it('shows a text that comes twice once', async () => {
		const twice = await withDismissals(db, ownerA.id, 'x', [hints[0], { ...hints[0] }]);
		expect(twice).toHaveLength(1);
	});
});

describe('dismissHints and restoreHints', () => {
	it('closes a Hinweis once and shows it again', async () => {
		const key = await hintKey('x', 'Text');
		await dismissHints(db, ownerA, [key]);
		await dismissHints(db, ownerA, [key]);
		expect(await db.select().from(dismissedHints)).toMatchObject([
			{ accountId: 'a', userId: ownerA.id, key }
		]);
		await restoreHints(db, ownerA.id, [key]);
		expect(await db.select().from(dismissedHints)).toEqual([]);
	});

	it('takes more keys than one statement may bind', async () => {
		const keys = await Promise.all(
			Array.from({ length: 250 }, (_, index) => hintKey('x', String(index)))
		);
		await dismissHints(db, ownerA, keys);
		expect(await db.select().from(dismissedHints)).toHaveLength(250);
		await restoreHints(db, ownerA.id, keys);
		expect(await db.select().from(dismissedHints)).toHaveLength(0);
	});
});
