import { describe, expect, it } from 'vitest';
import { referenceCases, referenceInput } from './reference-cases';
import { computeStatement, type StatementTenant } from './statement';
import { statementLetter } from './statement-letter';
import { printedRecipient, statementRecipient } from './statement-recipient';

const input = referenceInput(referenceCases.find((c) => c.slug === 'mieterwechsel')!);
const former = computeStatement(input, { today: '2026-03-02' }).leases.find(
	(lease) => lease.leaseId === 'schulz'
)!;
const petra: StatementTenant = { ...former.tenants[0], id: 'petra' };
const elsewhere = { street: 'Am See 2', postalCode: '01067', city: 'Dresden' };

describe('statement recipient', () => {
	it('shows the PDF spelling of the incoming tenant without triggering an address review', () => {
		const incoming = computeStatement(input, { today: '2026-03-02' }).leases.find(
			(lease) => lease.leaseId === 'yilmaz'
		)!;
		const recipient = statementRecipient(incoming);
		expect(printedRecipient(recipient.lines)).toEqual({
			lines: ['Herr Deniz Yilmaz', 'Gartenstraße 12', '04107 Leipzig'],
			originals: ['Herr Deniz Yılmaz'],
			missing: []
		});
		expect(recipient.reviewReason).toBeNull();
		expect(recipient.lines[0]).toBe('Herr Deniz Yılmaz');
		expect(statementLetter(incoming).recipient).toEqual(recipient.lines);
	});

	it('distinguishes missing glyphs from literal question marks across names and addresses', () => {
		expect(printedRecipient(['Frau Doğa 王', 'Weg 王 李 4?', 'Łódź'])).toEqual({
			lines: ['Frau Doga ?', 'Weg ? ? 4?', 'Lódz'],
			originals: ['Frau Doğa 王', 'Weg 王 李 4?', 'Łódź'],
			missing: ['王', '李']
		});
		const lines = ['Frau Müller', 'Straße 4?', '04107 Leipzig'];
		expect(printedRecipient(lines)).toEqual({ lines, originals: [], missing: [] });
	});

	it('checks the actual lease end, including move-out after the period and the last day of the lease', () => {
		const leases = input.leases.map((lease) =>
			lease.id === 'krueger' ? { ...lease, endDate: '2026-02-01' } : lease
		);
		const forDay = (today: string) => {
			const statement = computeStatement({ ...input, leases }, { today });
			return statementRecipient(statement.leases.find((lease) => lease.leaseId === 'krueger')!);
		};
		expect(forDay('2026-01-31').reviewReason).toBeNull();
		expect(forDay('2026-02-01').reviewReason).toBeNull();
		expect(forDay('2026-02-02')).toMatchObject({ endedOn: '2026-02-01', reviewReason: 'property' });
	});

	it('checks the selected address, respecting role exclusions and contact precedence', () => {
		const contact = { ...petra, firstName: 'Kai', id: 'kai', isMainTenant: false, isContact: true };
		const other = { ...petra, ...elsewhere, id: 'kim', firstName: 'Kim', isMainTenant: false };
		const main = { ...petra, isMainTenant: true };
		const recipient = (...tenants: StatementTenant[]) => statementRecipient({ ...former, tenants });
		expect(recipient(other, main, contact)).toMatchObject({
			tenantId: 'kai',
			reviewReason: 'property',
			lines: ['Frau Petra Schulz', 'Gartenstraße 12', '04107 Leipzig']
		});
		expect(recipient({ ...main, ...elsewhere }, contact)).toMatchObject({
			tenantId: 'petra',
			reviewReason: null
		});
		const tenants = [
			{ ...main, ...elsewhere },
			{ ...other, isMainTenant: true },
			{ ...contact, ...elsewhere, street: 'Neue Straße 4' }
		];
		const selected = recipient(...tenants);
		expect(selected).toMatchObject({
			tenantId: 'kai',
			reviewReason: null,
			lines: ['Frau Petra Schulz', 'Frau Kim Schulz', 'Neue Straße 4', '01067 Dresden']
		});
		expect(statementLetter({ ...former, tenants }).recipient).toEqual(selected.lines);
	});

	it('detects the same property across spelling variants without flagging another house number', () => {
		const address = {
			...petra,
			street: ' GARTENSTR.  12',
			postalCode: '04 107',
			city: ' leIPzig '
		};
		expect(statementRecipient({ ...former, tenants: [address] }).reviewReason).toBe('same');
		expect(
			statementRecipient({ ...former, tenants: [{ ...address, street: 'Gartenstr. 12a' }] })
				.reviewReason
		).toBeNull();
	});

	it('keeps the existing rendering of partial addresses and of pre-role frozen statements', () => {
		const tenants = [{ ...petra, postalCode: '04107', city: 'Leipzig' }];
		const partial = statementRecipient({ ...former, tenants });
		expect(partial).toMatchObject({
			reviewReason: 'incomplete',
			lines: ['Frau Petra Schulz', 'Gartenstraße 12', '04107 Leipzig']
		});
		const legacy = {
			...former,
			tenants: [...tenants, { ...petra, firstName: 'Doğa', lastName: '王' }],
			namesOneTenant: undefined,
			endedOn: undefined,
			approvedOn: '2026-01-01'
		};
		const recipient = statementRecipient(legacy);
		expect(recipient).toMatchObject({
			reviewReason: null,
			lines: ['Frau Petra Schulz', 'Frau Doğa 王', 'Gartenstraße 12', '04107 Leipzig']
		});
		expect(printedRecipient(recipient.lines)).toEqual({
			lines: ['Frau Petra Schulz', 'Frau Doga ?', 'Gartenstraße 12', '04107 Leipzig'],
			originals: ['Frau Doğa 王'],
			missing: ['王']
		});
		expect(statementLetter(legacy).recipient).toEqual(recipient.lines);
	});
});
