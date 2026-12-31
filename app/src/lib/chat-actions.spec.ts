import { describe, expect, it } from 'vitest';
import { actionResult, conversation, fields, type Pending } from './chat-actions';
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
