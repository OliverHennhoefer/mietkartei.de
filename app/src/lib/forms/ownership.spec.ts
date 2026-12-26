import { describe, expect, it } from 'vitest';
import { formDataOf } from './fields';
import { parseCoOwner, parseShares } from './ownership';

describe('ownership forms', () => {
	const fields = {
		coOwnerId: ['', ''],
		name: [' Anna   Beispiel ', 'Jan'],
		percent: ['66,67', '33.33']
	};
	it('requires exactly one new name or existing profile per row and exactly 100 percent', () => {
		expect(parseShares(formDataOf(fields))).toEqual({
			ok: true,
			shares: [
				{ coOwnerId: '', name: 'Anna Beispiel', basisPoints: 6667 },
				{ coOwnerId: '', name: 'Jan', basisPoints: 3333 }
			]
		});
		for (const patch of [
			{ percent: ['60', '35'] },
			{ percent: ['60', '45'] },
			{ percent: ['60', '40,001'] },
			{ name: ['', 'Jan'] },
			{ name: ['Jan', ' JAN '] },
			{ coOwnerId: ['id', 'id'], name: ['', ''] },
			{ coOwnerId: ['id', ''] },
			{ percent: ['100'] },
			{ name: ['a'.repeat(121), 'Jan'] },
			{ name: new File([], 'x'), coOwnerId: [''], percent: ['100'] }
		])
			expect(parseShares(formDataOf({ ...fields, ...patch }))).toMatchObject({ ok: false });
	});
	it('normalises the optional details and checks the IBAN and both DATEV numbers', () => {
		expect(parseCoOwner(formDataOf({ name: 'Anna' }))).toMatchObject({
			ok: true,
			data: { iban: null, taxNumber: null, clientNumber: null }
		});
		expect(
			parseCoOwner(
				formDataOf({
					name: 'Anna',
					iban: 'de89 3704 0044 0532 0130 00',
					taxNumber: '12/345/67890',
					advisorNumber: '1001',
					clientNumber: '00008'
				})
			)
		).toMatchObject({ ok: true, data: { iban: 'DE89370400440532013000', clientNumber: '8' } });
		expect(
			parseCoOwner(formDataOf({ name: ' ', iban: 'DE12', taxNumber: 'Name', advisorNumber: '999' }))
		).toMatchObject({
			ok: false,
			errors: {
				name: expect.any(String),
				iban: expect.any(String),
				taxNumber: expect.any(String),
				advisorNumber: expect.any(String),
				clientNumber: expect.any(String)
			}
		});
	});
});
