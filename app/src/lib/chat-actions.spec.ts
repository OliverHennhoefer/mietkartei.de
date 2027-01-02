import { describe, expect, it } from 'vitest';
import { actionResult, conversation, fields, threadStorageKey, type Pending } from './chat-actions';
import { formatCents } from './money';
import { operations } from './server/api/operations';

const origin = 'https://app.example';
const token = 'A_0-'.repeat(10) + 'abc';

function proposal(tool: string, input: Pending['input'] = {}): Pending {
	return { tool, id: 'proposal', title: 'Vorschlag', actionLabel: 'Ändern', input, state: 'open' };
}

describe('assistant confirmation cards', () => {
	it.each([
		['create_tenant_portal_link', 'mieterportal', 'linkUrl'],
		['create_self_disclosure_link', 'selbstauskunft', 'linkUrl'],
		['create_booking_link', 'besichtigung', 'bookingUrl']
	])('keeps the result of %s out of every later request', (tool, path, key) => {
		const text = `${origin}/${path}/${token}`;
		const raw = JSON.stringify({ ok: true, [key]: text, linkExpires: '21.04.2027' });
		const result = actionResult(tool, raw, origin);
		expect(result).toMatchObject({ kind: 'link', text, expires: '21.04.2027' });
		const pending = { ...proposal(tool), result };
		const turns = conversation([
			{ role: 'user', content: 'fehlgeschlagen', failed: true },
			{ role: 'assistant', content: 'Fehler', error: true },
			{ role: 'user', content: 'Link erstellen' },
			{ role: 'assistant', content: 'Bitte bestätigen.', pending },
			{ role: 'user', content: 'Nächste Frage' }
		]);
		expect(turns).toEqual([
			{ role: 'user', content: 'Link erstellen' },
			{ role: 'assistant', content: 'Bitte bestätigen.' },
			{ role: 'user', content: 'Nächste Frage' }
		]);
		expect(JSON.stringify(turns)).not.toContain(token);
	});

	it('keeps only eight earlier turns and sends no other decision fields', () => {
		const data = JSON.stringify({ id: '<b>xxx</b>', note: '[Link](https://example.org)' });
		expect(actionResult('create_task', data, origin)).toEqual({ kind: 'data', text: data });
		expect(actionResult('delete_task', '{"ok":true}', origin)).toBeUndefined();
		const turns = conversation(
			Array.from({ length: 14 }, (_, i) => ({
				role: 'assistant',
				content: String(i),
				pending: { ...proposal('create_task'), result: actionResult('create_task', data, origin) }
			}))
		);
		expect(turns).toHaveLength(9);
		expect(turns[0]).toEqual({ role: 'assistant', content: '5' });
		expect(JSON.stringify(turns)).not.toContain('xxx');
	});

	it('does not present malformed or foreign links for copying', () => {
		for (const value of [
			undefined,
			'{',
			'{}',
			'null',
			...[
				'javascript:alert(1)',
				`${origin}.evil/mieterportal/${token}`,
				`${origin}/besichtigung/${token}`,
				`${origin}/mieterportal/${token}?x`
			].map((linkUrl) => JSON.stringify({ linkUrl }))
		]) {
			expect(actionResult('create_tenant_portal_link', value, origin)?.kind).toBe('error');
		}
	});

	it('shows rent and all other monetary inputs in euros and leaves counts and shares alone', () => {
		const card = proposal('record_rent_change', {
			baseRent: 100000,
			parkingRent: 3025,
			operatingCostPrepayment: 12345,
			heatingCostPrepayment: 0,
			validFrom: '2027-01-31',
			requestId: 'secret',
			rentDueDay: 3
		});
		expect(fields(card)).toEqual([
			['Kaltmiete', formatCents(100000)],
			['Stellplatzmiete', formatCents(3025)],
			['Betriebskosten', formatCents(12345)],
			['Heizkosten', formatCents(0)],
			['Gültig ab', '31.01.2027'],
			['rentDueDay', '3']
		]);
		for (const op of operations.filter((op) => !op.readOnly && !op.restOnly && !op.mcpOnly)) {
			for (const [key, field] of Object.entries(op.input.properties)) {
				if (field.type !== 'integer' && field.type !== 'number') continue;
				expect(fields(proposal(op.name, { [key]: 250 }))[0][1], `${op.name}.${key}`).toBe(
					/\bcents\b/i.test(field.description) ? formatCents(250) : '250'
				);
			}
		}
	});

	it('formats financing, instalments and room evidence without treating readings as money', () => {
		expect(fields(proposal('create_loan', { principal: 123400, payment: 9012 }))).toEqual([
			['Darlehensbetrag', formatCents(123400)],
			['Monatliche Rate', formatCents(9012)]
		]);
		expect(
			fields(
				proposal('record_instalment_agreement', {
					confirmed: true,
					terms: [{ amount: 5012, dueDate: '2027-01-03' }]
				})
			)
		).toEqual([
			['Vereinbarung bestätigt', 'ja'],
			['Vereinbarte Raten', '03.01.2027 · ' + formatCents(5012)]
		]);
		const evidence = (method: string) =>
			fields(
				proposal('set_statement_room_evidence', { method, values: [{ index: 0, value: 123 }] })
			)[1][1];
		expect(evidence('external')).toContain(formatCents(123));
		expect(evidence('readings')).toContain('"value":123');
		const stock = fields(
			proposal('set_statement_heating', { systems: [{ opening: [{ cost: 1200, co2Cost: 150 }] }] })
		)[0][1];
		expect(stock).toContain(formatCents(1200));
		expect(stock).toContain(formatCents(150));
	});

	it('preserves booking categories, per-unit splits, accounts and boolean flags', () => {
		const split = proposal('assign_bank_transaction_as_expense', {
			contraAccountId: 'a',
			note: 'Notiz',
			confirmed: true,
			category: 'maintenance',
			splits: [
				{ contraAccountId: 'a', amount: 25 },
				{ category: 'maintenance', amount: 100 }
			]
		});
		split.contraAccountLabels = { a: '4400 Heizung' };
		expect(Object.fromEntries(fields(split))).toMatchObject({
			Gegenkonto: '4400 Heizung',
			Notiz: 'Notiz',
			'Automatisch buchen': 'ja',
			Kategorie: 'Instandhaltung und Reparaturen',
			Aufteilung: `4400 Heizung: ${formatCents(25)}, Instandhaltung und Reparaturen: ${formatCents(100)}`
		});
		expect(fields(proposal('create_task', { category: 'maintenance' }))).toEqual([
			['Kategorie', 'Wartung']
		]);
		expect(fields(proposal('assign_document', { category: 'maintenance' }))).toEqual([
			['Kategorie', 'maintenance']
		]);
		expect(
			fields(
				proposal('create_cost_item', { unitAmounts: [{ unitId: 'A', leaseId: 'B', amount: -80 }] })
			)[0][1]
		).toBe(`A · B · ${formatCents(-80)}`);
		expect(fields(proposal('update_cost_item', { unitAmounts: [] }))[0][1]).toBe('Keine');
	});
});

describe('assistant v2 helpers', () => {
	it('normalizes single and batch actions and attaches files only on the latest user turn', async () => {
		const mod = await import('./chat-actions');
		const first = proposal('create_task', { title: 'A' });
		const second = { ...proposal('create_task', { title: 'B' }), id: 'p2' };
		expect(mod.messageActions({ role: 'assistant', content: 'ok' })).toEqual([]);
		expect(mod.messageActions({ role: 'assistant', content: 'ok', pending: first })).toEqual([
			first
		]);
		expect(
			mod.messageActions({
				role: 'assistant',
				content: 'ok',
				pending: first,
				pendingActions: [first, second]
			})
		).toEqual([first, second]);

		const att = [{ kind: 'pdf' as const, name: 'doc.pdf', text: 'Hallo' }];
		expect(
			mod.conversation(
				[
					{ role: 'user', content: 'Erste' },
					{ role: 'assistant', content: 'Antwort' },
					{ role: 'user', content: 'Zweite' }
				],
				att
			)
		).toEqual([
			{ role: 'user', content: 'Erste' },
			{ role: 'assistant', content: 'Antwort' },
			{ role: 'user', content: 'Zweite', attachments: att }
		]);
		expect(mod.conversation([{ role: 'assistant', content: 'Nur Assistent' }], att)).toEqual([
			{ role: 'assistant', content: 'Nur Assistent' }
		]);
	});

	it('parses complete SSE frames, handles CRLF and ignores comments, empty blocks, and invalid JSON', async () => {
		const { parseSseEvents } = await import('./chat-actions');
		const parsed = parseSseEvents(
			'   \n\n: keepalive\r\n\r\nevent: orphan\r\n\r\nevent: status\r\ndata: {"label":"Prüfe …"}\r\n\r\ndata: {"msg":"ok"}\n\nevent: delta\ndata: {bad}\n\nevent: done\ndata: {"ok":true}\n\nevent: delta\ndata: {"text":"off'
		);
		expect(parsed.events).toEqual([
			{ event: 'status', data: { label: 'Prüfe …' } },
			{ event: 'message', data: { msg: 'ok' } },
			{ event: 'done', data: { ok: true } }
		]);
		expect(parsed.rest).toBe('event: delta\ndata: {"text":"off');
	});

	it('persists sanitized threads scoped per account+user, strips secret links, and enforces limits', async () => {
		const mod = await import('./chat-actions');
		const map = new Map<string, string>();
		const storage = {
			getItem: (key: string) => map.get(key) ?? null,
			setItem: (key: string, value: string) => void map.set(key, value),
			removeItem: (key: string) => void map.delete(key)
		};
		const key = mod.threadStorageKey('acc-1', 'usr-1');
		expect(key).toBe('mietkartei:assistant:v1:acc-1:usr-1');
		expect(mod.deriveThreadTitle([])).toBe('Neuer Chat');
		expect(mod.deriveThreadTitle([{ role: 'user', content: 'x'.repeat(80) }])).toHaveLength(58);

		const secretUrl = `${origin}/mieterportal/${token}`;
		const linkPending: Pending = {
			...proposal('create_tenant_portal_link'),
			destructive: true,
			warning: 'Alter Link verfällt.',
			contraAccountLabels: { a: '1200 Bank' },
			note: 'Eigener Hinweis',
			state: 'done',
			result: { kind: 'link', text: secretUrl, label: 'Link' }
		};
		const leakedPending: Pending = {
			...proposal('create_task'),
			state: 'done',
			result: { kind: 'data', text: secretUrl }
		};
		const dataPending: Pending = {
			...proposal('create_task'),
			state: 'done',
			result: { kind: 'data', text: '{"ok":true,"id":"123"}' }
		};
		const runningPending: Pending = {
			...proposal('create_task'),
			state: 'running'
		};
		const thread = {
			id: 't1',
			title: '',
			updatedAt: 100,
			messages: [
				{
					role: 'user' as const,
					content: 'Portal-Link bitte',
					attachmentNames: ['foto.jpg'],
					failed: false
				},
				{
					role: 'assistant' as const,
					content: 'Hier prüfen',
					fixed: true,
					error: true,
					failed: true,
					pending: linkPending,
					pendingActions: [linkPending, leakedPending, dataPending, runningPending]
				}
			]
		};
		const olderThread = {
			id: 't0',
			title: 'Älter',
			updatedAt: 50,
			messages: [{ role: 'user' as const, content: 'Alte Frage' }]
		};
		const list = mod.upsertThread([olderThread], thread);
		expect(list.map((item) => item.id)).toEqual(['t1', 't0']);
		mod.saveThreads(storage, key, list);
		const rawStored = map.get(key)!;
		expect(rawStored).not.toContain(token);
		const loaded = mod.loadThreads(storage, key);
		expect(loaded.map((item) => item.id)).toEqual(['t1', 't0']);
		expect(loaded[0].title).toBe('Portal-Link bitte');
		expect(loaded[0].messages[0].attachmentNames).toEqual(['foto.jpg']);
		expect(loaded[0].messages[1]).toMatchObject({ fixed: true, error: true, failed: true });
		expect(loaded[0].messages[1].pending?.result).toBeUndefined();
		expect(loaded[0].messages[1].pending?.note).toBe('Eigener Hinweis');
		expect(loaded[0].messages[1].pendingActions?.[1].note).toContain('nicht gespeichert');
		expect(loaded[0].messages[1].pendingActions?.[2].result).toEqual({
			kind: 'data',
			text: '{"ok":true,"id":"123"}'
		});
		expect(loaded[0].messages[1].pendingActions?.[3]).toMatchObject({
			state: 'failed',
			note: expect.stringContaining('unterbrochen')
		});

		// Corrupt, non-array, empty, and mixed invalid entries degrade cleanly.
		map.set(key, '{broken');
		expect(mod.loadThreads(storage, key)).toEqual([]);
		map.set(key, JSON.stringify({ not: 'an array' }));
		expect(mod.loadThreads(storage, key)).toEqual([]);
		map.set(
			key,
			JSON.stringify([
				null,
				{
					id: 'bad-msg',
					title: 'Bad',
					updatedAt: 1,
					messages: [null, { role: 'system', content: 'x' }]
				},
				{ id: 'ok-1', title: 'Eins', updatedAt: 10, messages: [{ role: 'user', content: 'A' }] },
				{ id: 'ok-2', title: 'Zwei', updatedAt: 20, messages: [{ role: 'user', content: 'B' }] }
			])
		);
		expect(mod.loadThreads(storage, key).map((item) => item.id)).toEqual(['ok-2', 'ok-1']);
		expect(mod.loadThreads(storage, '')).toEqual([]);

		// Enforce thread count cap (MAX_STORED_THREADS) and empty-list cleanup.
		const many = Array.from({ length: mod.MAX_STORED_THREADS + 3 }, (_, i) => ({
			id: `t-${i}`,
			title: `Chat ${i}`,
			updatedAt: i + 1,
			messages: [{ role: 'user' as const, content: `Frage ${i}` }]
		}));
		const savedMany = mod.saveThreads(storage, key, many);
		expect(savedMany).toHaveLength(mod.MAX_STORED_THREADS);
		expect(savedMany[0].id).toBe(`t-${mod.MAX_STORED_THREADS + 2}`);

		// Enforce byte-size cap across threads and within a single huge thread.
		const hugeTwo = [
			{
				id: 'new',
				title: 'Neu',
				updatedAt: 20,
				messages: [{ role: 'user' as const, content: 'a'.repeat(100) }]
			},
			{
				id: 'old',
				title: 'Alt',
				updatedAt: 10,
				messages: [{ role: 'user' as const, content: 'b'.repeat(mod.MAX_STORAGE_BYTES) }]
			}
		];
		expect(mod.saveThreads(storage, key, hugeTwo).map((item) => item.id)).toEqual(['new']);

		const singleHuge = [
			{
				id: 'big',
				title: 'Big',
				updatedAt: 10,
				messages: [
					{ role: 'user' as const, content: 'x'.repeat(mod.MAX_STORAGE_BYTES) },
					{ role: 'assistant' as const, content: 'Kurz' }
				]
			}
		];
		expect(mod.saveThreads(storage, key, singleHuge)[0].messages).toEqual([
			{ role: 'assistant', content: 'Kurz' }
		]);

		const irreducible = [
			{
				id: 'too-big',
				title: 'Big',
				updatedAt: 10,
				messages: [{ role: 'user' as const, content: 'x'.repeat(mod.MAX_STORAGE_BYTES) }]
			}
		];
		expect(mod.saveThreads(storage, key, irreducible)).toEqual([]);

		expect(mod.upsertThread(list, { ...thread, messages: [] }).map((item) => item.id)).toEqual([
			't0'
		]);
		mod.saveThreads(storage, key, []);
		expect(map.has(key)).toBe(false);

		mod.saveThreads(storage, key, list);
		mod.deleteStoredThreads(storage, key);
		expect(map.has(key)).toBe(false);
		mod.deleteStoredThreads(storage, '');

		// Throwing storage does not crash.
		const broken = {
			getItem: () => {
				throw new Error('blocked');
			},
			setItem: () => {
				throw new Error('quota');
			},
			removeItem: () => {
				throw new Error('blocked');
			}
		};
		expect(mod.loadThreads(broken, key)).toEqual([]);
		expect(() => mod.saveThreads(broken, key, list)).not.toThrow();
		expect(() => mod.deleteStoredThreads(broken, key)).not.toThrow();
		expect(mod.loadThreads(undefined, key)).toEqual([]);
		expect(mod.saveThreads(undefined, '', list)).toEqual(list);
		expect(() => mod.deleteStoredThreads(undefined, key)).not.toThrow();

		// fieldEntries exposes stable input keys alongside German labels and formatted values.
		expect(
			mod.fieldEntries(proposal('create_task', { title: 'Prüfen', dueDate: '2027-01-31' }))
		).toEqual([
			['title', 'Titel', 'Prüfen'],
			['dueDate', 'Fällig am', '31.01.2027']
		]);

		// Expired open proposals transition to failed with an expiry note.
		const expiring: Pending = { ...proposal('create_task'), expiresAt: 1000 };
		expect(mod.sanitizePendingForStorage(expiring, 999)).toMatchObject({
			state: 'open',
			expiresAt: 1000
		});
		expect(mod.sanitizePendingForStorage(expiring, 1000)).toMatchObject({
			state: 'failed',
			expiresAt: 1000,
			note: expect.stringContaining('abgelaufen')
		});

		// QuotaExceededError evicts oldest thread, then oldest message, then removes key.
		let attempts = 0;
		const quotaOnce = {
			setItem: (_k: string, value: string) => {
				attempts++;
				if (attempts === 1) {
					throw Object.assign(new Error('quota'), { name: 'QuotaExceededError' });
				}
				map.set(_k, value);
			},
			removeItem: (k: string) => void map.delete(k)
		};
		const savedAfterEvict = mod.saveThreads(quotaOnce, key, [
			{ id: 'new', title: 'Neu', updatedAt: 20, messages: [{ role: 'user', content: 'A' }] },
			{ id: 'old', title: 'Alt', updatedAt: 10, messages: [{ role: 'user', content: 'B' }] }
		]);
		expect(savedAfterEvict.map((item) => item.id)).toEqual(['new']);

		let msgAttempts = 0;
		const quotaMsg = {
			setItem: (_k: string, value: string) => {
				msgAttempts++;
				if (msgAttempts === 1) {
					throw Object.assign(new Error('quota'), { code: 22 });
				}
				map.set(_k, value);
			},
			removeItem: (k: string) => void map.delete(k)
		};
		const trimmed = mod.saveThreads(quotaMsg, key, [
			{
				id: 'one',
				title: 'Eins',
				updatedAt: 20,
				messages: [
					{ role: 'user', content: 'Alt' },
					{ role: 'assistant', content: 'Neu' }
				]
			}
		]);
		expect(trimmed[0].messages).toEqual([{ role: 'assistant', content: 'Neu' }]);

		const alwaysQuota = {
			setItem: () => {
				throw Object.assign(new Error('quota'), { name: 'QuotaExceededError' });
			},
			removeItem: (k: string) => void map.delete(k)
		};
		expect(
			mod.saveThreads(alwaysQuota, key, [
				{ id: 'one', title: 'Eins', updatedAt: 10, messages: [{ role: 'user', content: 'A' }] }
			])
		).toEqual([]);

		// clearAllAssistantStorage removes only mietkartei:assistant: keys from both storages.
		const makeStore = (entries: Record<string, string>) => {
			const data = new Map(Object.entries(entries));
			return {
				data,
				get length() {
					return data.size;
				},
				key: (index: number) => [...data.keys()][index] ?? null,
				getItem: (k: string) => data.get(k) ?? null,
				setItem: (k: string, v: string) => void data.set(k, v),
				removeItem: (k: string) => void data.delete(k),
				clear: () => data.clear()
			};
		};
		const session = makeStore({
			'mietkartei:assistant:v1:a:1': '[]',
			'other:key': 'keep'
		});
		const local = makeStore({
			'mietkartei:assistant:v1:a:1': '[]',
			theme: 'dark'
		});
		mod.clearAllAssistantStorage(session, local);
		expect([...session.data.keys()]).toEqual(['other:key']);
		expect([...local.data.keys()]).toEqual(['theme']);
	});

	it('scopes threadStorageKey by provider/role and excludes failed abort messages from conversation', () => {
		expect(threadStorageKey('a', '1')).toBe('mietkartei:assistant:v1:a:1');
		expect(threadStorageKey('a', '1', 'OpenAI:data')).toBe(
			'mietkartei:assistant:v1:a:1:OpenAI:data'
		);
		expect(
			conversation([
				{ role: 'user', content: 'Erste Frage' },
				{ role: 'assistant', content: 'Anfrage abgebrochen.', error: false, failed: true },
				{ role: 'user', content: 'Zweite Frage' }
			])
		).toEqual([
			{ role: 'user', content: 'Erste Frage' },
			{ role: 'user', content: 'Zweite Frage' }
		]);
	});
});
