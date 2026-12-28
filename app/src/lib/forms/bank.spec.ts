import { describe, expect, it } from 'vitest';
import { formatCents } from '../money';
import {
	datevPeriodOf,
	mappingError,
	parseAssignment,
	parseBankAccount,
	parseDatevNumbers,
	parseImport,
	parseRule,
	toColumnMapping
} from './bank';
import { formDataOf } from './fields';

describe('parseBankAccount', () => {
	it('stores the IBAN without spaces and the BIC in upper case', () => {
		const result = parseBankAccount(
			formDataOf({
				name: 'Mietkonto',
				iban: 'de02 1203 0000 0000 2020 51',
				bic: 'byladem1001',
				holder: 'Oliver Beispiel'
			})
		);
		expect(result).toEqual({
			ok: true,
			data: {
				name: 'Mietkonto',
				iban: 'DE02120300000000202051',
				bic: 'BYLADEM1001',
				holder: 'Oliver Beispiel',
				ledgerNumber: null
			}
		});
	});

	it('rejects a wrong IBAN checksum and a malformed BIC', () => {
		const result = parseBankAccount(
			formDataOf({ name: 'Konto', iban: 'DE02120300000000202052', bic: 'abc', holder: 'X' })
		);
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.errors.iban).toBe('Bitte gib eine gültige IBAN an.');
		expect(result.errors.bic).toBe('Bitte gib eine gültige BIC an (8 oder 11 Zeichen).');
		expect(result.values.iban).toBe('DE02120300000000202052');
	});

	it('needs name, IBAN and holder; the BIC is optional', () => {
		const result = parseBankAccount(formDataOf({ name: '', iban: '', bic: '', holder: '' }));
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(Object.keys(result.errors).sort()).toEqual(['holder', 'iban', 'name']);
	});
});

describe('parseImport', () => {
	const csv = new File(['Datum;Betrag\n01.10.2026;1,00'], 'export.csv', { type: 'text/csv' });

	it('takes the uploaded file in step one', () => {
		const result = parseImport(formDataOf({ bankAccountId: 'k1', file: csv }));
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.data).toMatchObject({
			bankAccountId: 'k1',
			content: null,
			fileName: 'export.csv',
			preset: '',
			mapping: {
				bookingDate: '',
				valueDate: '',
				amount: '',
				counterpartName: '',
				counterpartIban: '',
				purpose: ''
			}
		});
		expect(result.data.file).toBe(csv);
	});

	it('takes the base64 content and the mapping in step two', () => {
		const result = parseImport(
			formDataOf({
				bankAccountId: 'k1',
				content: 'RGF0dW07QmV0cmFn',
				fileName: 'export.csv',
				preset: 'generic',
				bookingDate: 'Datum',
				amount: 'Betrag'
			})
		);
		expect(result).toEqual({
			ok: true,
			data: {
				bankAccountId: 'k1',
				file: null,
				content: 'RGF0dW07QmV0cmFn',
				fileName: 'export.csv',
				preset: 'generic',
				mapping: {
					bookingDate: 'Datum',
					valueDate: '',
					amount: 'Betrag',
					counterpartName: '',
					counterpartIban: '',
					purpose: ''
				}
			}
		});
	});

	it('needs a file or content, and a bank account', () => {
		const result = parseImport(formDataOf({}));
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.errors.bankAccountId).toBe('Bitte wähle einen Eintrag aus.');
		expect(result.errors.file).toBe('Bitte wähle eine Datei aus.');
	});

	it('names the missing date or amount column of a generic mapping', () => {
		const empty = {
			bookingDate: '',
			valueDate: '',
			amount: '',
			counterpartName: '',
			counterpartIban: '',
			purpose: ''
		};
		expect(mappingError(empty)).toBe('Bitte wähle die Spalte mit dem Buchungstag.');
		expect(mappingError({ ...empty, bookingDate: 'Datum' })).toBe(
			'Bitte wähle die Spalte mit dem Betrag.'
		);
		expect(mappingError({ ...empty, bookingDate: 'Datum', amount: 'Betrag' })).toBeUndefined();
	});

	it('turns the selects into a column mapping, empty selects into null', () => {
		expect(
			toColumnMapping({
				bookingDate: 'Datum',
				valueDate: '',
				amount: 'Betrag',
				counterpartName: 'Name',
				counterpartIban: '',
				purpose: 'Text'
			})
		).toEqual({
			bookingDate: 'Datum',
			valueDate: null,
			amount: 'Betrag',
			counterpartName: 'Name',
			counterpartIban: null,
			purpose: 'Text'
		});
	});
});

describe('parseAssignment', () => {
	it('allows correcting or clearing the suggested rent month', () => {
		const form = (rentPeriod: string) =>
			parseAssignment(formDataOf({ leaseId: 'l1', target: 'rent', rentPeriod }), 80000);
		expect(form('2027-01')).toMatchObject({ ok: true, data: { rentPeriod: '2027-01' } });
		expect(form('')).toMatchObject({ ok: true, data: { rentPeriod: null } });
		expect(form('2027-13')).toMatchObject({ ok: false });
	});
	it('assigns the whole amount to one lease, signed like the transaction', () => {
		expect(parseAssignment(formDataOf({ leaseId: 'l1', target: 'rent' }), 85000)).toEqual({
			ok: true,
			data: { target: 'rent', parts: [{ leaseId: 'l1', amount: 85000 }] }
		});
		expect(parseAssignment(formDataOf({ leaseId: 'l1', target: 'deposit' }), -180000)).toEqual({
			ok: true,
			data: { target: 'deposit', parts: [{ leaseId: 'l1', amount: -180000 }] }
		});
	});

	it('splits over two leases when the amounts add up: 850 = 800 + 50', () => {
		const result = parseAssignment(
			formDataOf({
				leaseId: 'l1',
				target: 'rent',
				splitLeaseId: 'l2',
				amount: '800,00',
				splitAmount: '50'
			}),
			85000
		);
		expect(result).toEqual({
			ok: true,
			data: {
				target: 'rent',
				parts: [
					{ leaseId: 'l1', amount: 80000 },
					{ leaseId: 'l2', amount: 5000 }
				]
			}
		});
	});

	it('refuses a split whose amounts do not sum to the transaction', () => {
		const result = parseAssignment(
			formDataOf({
				leaseId: 'l1',
				target: 'rent',
				splitLeaseId: 'l2',
				amount: '800,00',
				splitAmount: '40,00'
			}),
			85000
		);
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.errors.splitAmount).toBe(
			`Die beiden Beträge müssen zusammen ${formatCents(85000)} ergeben.`
		);
		expect(result.values.amount).toBe('800,00');
	});

	it('refuses to split a deposit or over the same lease twice', () => {
		const result = parseAssignment(
			formDataOf({
				leaseId: 'l1',
				target: 'deposit',
				splitLeaseId: 'l1',
				amount: '1',
				splitAmount: '1'
			}),
			200
		);
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.errors.splitLeaseId).toBe(
			'Bitte wähle einen anderen Mietvertrag für den zweiten Teil.'
		);
	});

	it('needs a lease and a target', () => {
		const result = parseAssignment(formDataOf({}), 100);
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.errors.leaseId).toBe('Bitte wähle einen Eintrag aus.');
		expect(result.errors.target).toBe('Bitte wähle einen Eintrag aus.');
	});
});

describe('parseRule', () => {
	it('accepts a lease, a field and a pattern', () => {
		expect(
			parseRule(
				formDataOf({
					name: 'Miete Müller',
					target: 'lease:l1',
					field: 'purpose',
					pattern: ' Wohnung 2 ',
					// Rent comes in, whatever the form says.
					direction: 'outgoing',
					confirmed: 'on'
				})
			)
		).toEqual({
			ok: true,
			data: {
				name: 'Miete Müller',
				leaseId: 'l1',
				contraAccountId: null,
				field: 'purpose',
				pattern: 'Wohnung 2',
				direction: 'incoming',
				confirmed: true
			}
		});
		const unconfirmed = parseRule(
			formDataOf({ name: 'x', target: 'lease:l1', field: 'purpose', pattern: 'ab' })
		);
		expect(unconfirmed.ok && unconfirmed.data.confirmed).toBe(false);
	});

	it('accepts a Gegenkonto', () => {
		const result = parseRule(
			formDataOf({ name: 'Wasser', target: 'contra:c1', field: 'counterpartIban', pattern: 'DE12' })
		);
		expect(result.ok && result.data).toMatchObject({
			leaseId: null,
			contraAccountId: 'c1',
			direction: 'both'
		});
		const paidOut = parseRule(
			formDataOf({
				name: 'Hausordnung',
				target: 'contra:c1',
				field: 'counterpartIban',
				pattern: 'DE12',
				direction: 'outgoing'
			})
		);
		expect(paidOut.ok && paidOut.data.direction).toBe('outgoing');
		expect(
			parseRule(
				formDataOf({
					name: 'x',
					target: 'contra:c1',
					field: 'purpose',
					pattern: 'ab',
					direction: 'sideways'
				})
			).ok
		).toBe(false);
	});

	it('rejects a rule without a name, an unknown target or field and a one-character pattern', () => {
		const unnamed = parseRule(formDataOf({ target: 'lease:l1', field: 'purpose', pattern: 'ab' }));
		expect(!unnamed.ok && unnamed.errors.name).toBe('Bitte fülle dieses Feld aus.');
		expect(
			parseRule(formDataOf({ name: 'x', target: 'x:1', field: 'purpose', pattern: 'ab' })).ok
		).toBe(false);
		const result = parseRule(
			formDataOf({ name: 'x', target: 'lease:l1', field: 'colour', pattern: 'x' })
		);
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.errors.field).toBe('Bitte wähle einen gültigen Eintrag aus.');
		expect(result.errors.pattern).toBe('Mindestens zwei Zeichen.');
	});
});

describe('parseDatevNumbers', () => {
	it('takes numbers within the DATEV ranges without leading zeros', () => {
		expect(
			parseDatevNumbers(formDataOf({ advisorNumber: '29098', clientNumber: '00042' }))
		).toEqual({ ok: true, data: { advisorNumber: '29098', clientNumber: '42' } });
		const refused = parseDatevNumbers(formDataOf({ advisorNumber: '999', clientNumber: '0' }));
		expect(refused.ok).toBe(false);
		if (!refused.ok)
			expect(Object.keys(refused.errors).sort()).toEqual(['advisorNumber', 'clientNumber']);
	});
});

describe('datevPeriodOf', () => {
	it('defaults to the last calendar year and refuses a period over two years', () => {
		expect(datevPeriodOf(null, null, '2026-11-23')).toEqual({
			from: '2025-01-01',
			to: '2025-12-31',
			error: null
		});
		expect(datevPeriodOf('2026-01-01', 'x', '2026-11-23').to).toBe('2026-12-31');
		expect(datevPeriodOf('2025-12-01', '2026-01-31', '2026-11-23').error).toMatch(
			/Wirtschaftsjahr/
		);
		expect(datevPeriodOf('2025-12-01', '2025-11-30', '2026-11-23').error).toMatch(/vor dem Anfang/);
	});
});
