import { describe, expect, it } from 'vitest';
import {
	draftError,
	examples,
	MAX_BODY,
	MAX_SUBJECT,
	mergeLetter,
	type Recipient
} from './correspondence';

const recipient: Recipient = {
	leaseId: 'l',
	address: ['Familie Winter', 'Gartenweg 1', '10115 Berlin'],
	fields: {
		Anrede: 'Guten Tag Familie Winter,',
		Mieter: 'Familie Winter',
		Einheit: 'EG rechts',
		Objekt: 'Haus {{Datum}}',
		Adresse: 'Gartenweg 1, 10115 Berlin',
		Mietbeginn: '01.01.2020',
		Datum: '24.12.2026',
		Vermieter: 'Erika Muster'
	}
};
const sender = ['Erika Muster', 'Parkweg 1', '10115 Berlin'];

describe('mergeLetter', () => {
	it('fills both fields exactly once, preserving paragraphs, line breaks and literal data', () => {
		expect(
			mergeLetter(
				{
					subject: '{{Objekt}} · {{Einheit}}',
					body: '{{Anrede}}\r\n\r\n{{Mieter}} seit {{Mietbeginn}}\n{{Adresse}}\n  \n{{Datum}} · {{Vermieter}}'
				},
				sender,
				recipient
			)
		).toEqual({
			ok: true,
			letter: {
				subject: 'Haus {{Datum}} · EG rechts',
				sender,
				recipient: recipient.address,
				date: '24.12.2026',
				paragraphs: [
					'Guten Tag Familie Winter,',
					'Familie Winter seit 01.01.2020\nGartenweg 1, 10115 Berlin',
					'24.12.2026 · Erika Muster'
				],
				closing: ['Mit freundlichen Grüßen', '', 'Erika Muster']
			}
		});
		for (const example of examples) expect(mergeLetter(example, sender, recipient).ok).toBe(true);
	});
	it('previews the PDF spellings and refuses unreadable text or postal addresses', () => {
		const draft = { subject: 'CO₂ für Yılmaz?', body: 'Bitte prüfen.' };
		expect(mergeLetter(draft, sender, recipient)).toMatchObject({
			ok: true,
			letter: { subject: 'CO2 für Yilmaz?' }
		});
		expect(mergeLetter({ ...draft, body: '☐ ja' }, sender, recipient)).toMatchObject({
			ok: false,
			message: expect.stringContaining('☐')
		});
		expect(mergeLetter(draft, sender, { ...recipient, address: ['Олена Петренко'] })).toMatchObject(
			{
				ok: false,
				message: expect.stringContaining('EG rechts')
			}
		);
	});

	it('rejects unknown and incomplete placeholders, empty fields and excessively long drafts', () => {
		for (const body of [
			'',
			'   ',
			'{{Anrede}}\n\n',
			'{{unknown}}',
			'{{constructor}}',
			'{{Anrede}',
			'{Anrede}',
			'x'.repeat(MAX_BODY + 1)
		]) {
			expect(draftError({ subject: 'Hallo', body })).toBeTruthy();
		}
		for (const subject of ['', 'Hallo\nHallo', 'x'.repeat(MAX_SUBJECT + 1), '{{Test}}']) {
			expect(draftError({ subject, body: 'Text' })).toBeTruthy();
		}
	});
	it('also applies the limits after merging', () => {
		for (const body of [
			'{{Test}}',
			'{{Adresse}}'.repeat(1000),
			'a'.repeat(4001),
			'a\n\n'.repeat(31)
		]) {
			expect(mergeLetter({ subject: 'Test', body }, sender, recipient).ok).toBe(false);
		}
	});
});
