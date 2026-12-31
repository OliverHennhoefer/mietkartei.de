import { describe, expect, it } from 'vitest';
import { InputError } from '../api/input';
import { parsePage, RESULT_MAX, serializeResult } from './results';

/** Follow exactly the continuation the model gets, including its validated wire format. */
function read(result: unknown, next?: unknown) {
	const text = serializeResult(result, parsePage(next));
	expect(text.length).toBeLessThanOrEqual(RESULT_MAX);
	return JSON.parse(text);
}

function collectText(result: unknown, next?: unknown) {
	let text = '';
	do {
		const page = read(result, next);
		expect(page._truncated).toMatchObject({ offset: text.length, shown: page.text.length });
		expect(page.text).not.toMatch(/^[\udc00-\udfff]|[\ud800-\udbff]$/);
		expect(page.text.length).toBeGreaterThan(0);
		text += page.text;
		next = page._truncated.next;
		if (!next) expect(text).toHaveLength(page._truncated.total);
	} while (next);
	return text;
}

describe('chat result pages', () => {
	it('leaves even a value exactly at the limit intact', () => {
		const full = 'z'.repeat(RESULT_MAX - 2);
		expect(read(full)).toBe(full);
		expect(read({ rows: [1, null] })).toEqual({ rows: [1, null] });
	});

	it('reads all nested statement sections, even with several long lists and maps', () => {
		const leases = Array.from({ length: 60 }, (_, i) => ({
			leaseId: String(i),
			costs: 'x'.repeat(1600)
		}));
		const recipients = Object.fromEntries(
			leases.map((row) => [row.leaseId, { printed: 'y'.repeat(1000) }])
		);
		const statement = {
			statement: { id: 's1' },
			result: { property: { balance: 1200 }, leases },
			recipients,
			leaseResults: leases.map(({ leaseId }) => ({ leaseId, balance: 20 }))
		};
		const root = read(statement);
		expect(root.fields).toMatchObject({
			statement: { id: 's1' },
			result: { _truncated: { shown: 0, total: 2, unit: 'fields', next: { path: '/result' } } },
			recipients: { _truncated: { shown: 0, total: 60, next: { path: '/recipients' } } },
			leaseResults: statement.leaseResults
		});
		const first = read(statement, root.fields.result._truncated.next);
		expect(first).toMatchObject({
			property: { balance: 1200 },
			_truncated: { total: 60, unit: 'items', field: 'leases', next: { path: '/result/leases' } }
		});
		const all = first.leases;
		let next = first._truncated.next;
		while (next) {
			const page = read(statement, next);
			expect(page._truncated).toMatchObject({
				total: 60,
				offset: all.length,
				shown: page.items.length
			});
			all.push(...page.items);
			next = page._truncated.next;
		}
		expect(all).toEqual(leases);
		const addresses = {};
		next = root.fields.recipients._truncated.next;
		while (next) {
			const page = read(statement, next);
			expect(page._truncated).toMatchObject({ total: 60, offset: Object.keys(addresses).length });
			Object.assign(addresses, page.fields);
			next = page._truncated.next;
		}
		expect(addresses).toEqual(recipients);
	});

	it('can retrieve an oversized first item and later rows without a gap', () => {
		const note = '"\n\\\t🏠'.repeat(10000);
		const result = [{ id: 'a', 'note/~': note }, { id: 'b' }];
		const list = read(result);
		expect(list.items[1]).toEqual(result[1]);
		const first = read(result, list.items[0]._truncated.next);
		expect(first.fields.id).toBe('a');
		const notePage = first.fields['note/~']._truncated;
		expect(notePage).toMatchObject({
			total: note.length,
			unit: 'text',
			next: { path: '/0/note~1~0' }
		});
		expect(collectText(result, notePage.next)).toBe(note);
		expect(collectText(note)).toBe(note);
	});

	it('retains access to both oversized arrays and all small siblings', () => {
		const rows = Array.from({ length: 120 }, (_, n) => ({ n, name: 'Ä'.repeat(400) }));
		const data = { a: rows, b: rows, total: 240 };
		const page = read(data);
		expect(page.fields.total).toBe(240);
		for (const key of ['a', 'b']) {
			const child = page.fields[key]._truncated;
			expect(child).toMatchObject({ total: rows.length, unit: 'items', shown: 0 });
			const start = read(data, child.next);
			const end = read(data, start._truncated.next);
			expect([...start.items, ...end.items]).toEqual(rows);
			expect(end._truncated.next).toBeNull();
		}
	});

	it('can read exact JSON with keys too long for a continuation', () => {
		const result = { ['x'.repeat(RESULT_MAX)]: '\n' };
		expect(read(result)._truncated.unit).toBe('json');
		expect(JSON.parse(collectText(result))).toEqual(result);
	});

	it('pages an array at an unaddressable path as exact JSON across every page', () => {
		const key = 'p'.repeat(1022);
		const nested = [{ body: 'a'.repeat(RESULT_MAX + 500) }, { body: 'b'.repeat(200) }];
		const root = { [key]: nested };
		const first = read(root, { path: '/' + key });
		expect(first._truncated).toMatchObject({ unit: 'json', offset: 0 });
		expect(first._truncated.next).not.toBeNull();
		expect(JSON.parse(collectText(root, { path: '/' + key }))).toEqual(nested);
	});

	it('handles undefined array slots and single-page boundary fits without throwing', () => {
		expect(read([{ body: 'x'.repeat(RESULT_MAX) }, undefined])).toMatchObject({
			items: [{ _truncated: { unit: 'fields' } }, null]
		});
		expect(read([undefined], { path: '/0' })).toBeNull();
		// A remainder that fits only with the shorter final-page metadata completes in one page.
		const total = RESULT_MAX - 150;
		const page = read('a'.repeat(total), { offset: 1 });
		expect(page._truncated.next).toBeNull();
		expect(page.text).toHaveLength(total - 1);
	});

	it('rejects invalid offsets and pointers, including inherited properties', () => {
		for (const page of [
			{ path: 'x' },
			{ path: '/~2' },
			{ path: '/' + 'x'.repeat(1024) },
			{ offset: -1 },
			{ offset: 0.1 },
			{ offset: '1' },
			{ other: true },
			'a'
		]) {
			expect(() => parsePage(page)).toThrow(InputError);
		}
		for (const path of ['/constructor', '/__proto__', '/length', '/0/no', '/1/id', '/2']) {
			expect(() => read([{ id: 1 }, null], { path })).toThrow(InputError);
		}
		for (const result of [[], [1], { a: 1 }, 'a', '🏠', 12]) {
			expect(() => read(result, { offset: 1 })).toThrow(InputError);
		}
	});
});
