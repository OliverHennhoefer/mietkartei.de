import { describe, expect, it } from 'vitest';
import {
	addressee,
	addresseeLines,
	contactOrder,
	greeting,
	leaseTenantName,
	mainFirst
} from './addressee';

const erika = { salutation: 'Frau', firstName: 'Erika', lastName: 'Muster' };
const max = { salutation: 'Herr', firstName: 'Max', lastName: 'Muster' };
const kim = { salutation: null, firstName: 'Kim', lastName: 'Test' };

describe('addressee', () => {
	it('names each selected person even with the same surname, independently of the contact', () => {
		const group = [
			{ ...kim, isMainTenant: false, isContact: true },
			{ ...erika, isMainTenant: true },
			{ ...max, isMainTenant: true }
		];
		expect(contactOrder([group[1], group[0], group[2]])).toEqual(group);
		expect(contactOrder([{ ...kim, isMainTenant: false }, ...group.slice(1)])).toEqual(
			group.slice(1)
		);
		expect(leaseTenantName(group)).toBe('Erika Muster, Max Muster');
		expect(addresseeLines(group)).toEqual(['Frau Erika Muster', 'Herr Max Muster']);
		expect(greeting(group)).toBe('Guten Tag Frau Erika Muster, Herr Max Muster,');
		expect(addresseeLines(group.slice(1))).toEqual(['Frau Erika Muster', 'Herr Max Muster']);
		expect(greeting(group.slice(0, 2))).toBe('Guten Tag Frau Muster,');
	});

	it('names the family when every tenant has the same last name', () => {
		expect(addressee([erika, { ...max, lastName: ' muster ' }])).toEqual({
			family: 'Muster',
			tenants: [erika]
		});
		expect(leaseTenantName([erika, max])).toBe('Familie Muster');
		expect(addresseeLines([erika, max])[0]).toBe('Familie Muster');
		expect(greeting([erika, max])).toBe('Guten Tag Familie Muster,');
	});

	it('names only the main tenant, who comes first, when the last names differ', () => {
		expect(addressee([kim, erika])).toEqual({ family: null, tenants: [kim] });
		expect(leaseTenantName([kim, erika])).toBe('Kim Test');
		expect(addresseeLines([erika, kim])[0]).toBe('Frau Erika Muster');
		expect(addresseeLines([kim, erika])[0]).toBe('Kim Test');
		expect(greeting([max, kim])).toBe('Guten Tag Herr Muster,');
		expect(greeting([kim, max])).toBe('Guten Tag Kim Test,');
	});

	it('names a single tenant without "Familie", and nobody for none', () => {
		expect(leaseTenantName([erika])).toBe('Erika Muster');
		expect(greeting([erika])).toBe('Guten Tag Frau Muster,');
		expect(addressee([])).toBeUndefined();
		expect(leaseTenantName([])).toBe('');
		expect(addresseeLines([])[0]).toBeUndefined();
		expect(greeting([])).toBe('Guten Tag,');
	});

	it('does not make a family of tenants without a last name', () => {
		const first = { salutation: null, firstName: 'Anna', lastName: '' };
		expect(addressee([first, { ...first, firstName: 'Ben' }])?.family).toBeNull();
	});

	it('names a company and greets its contact person', () => {
		const company = { ...max, companyName: 'Muster GmbH' };
		expect(addressee([company, erika])?.family).toBeNull();
		expect(leaseTenantName([company, erika])).toBe('Muster GmbH');
		expect(addresseeLines([company])[0]).toBe('Muster GmbH');
		expect(addresseeLines([company, erika])).toEqual(['Muster GmbH', 'z. Hd. Herr Max Muster']);
		expect(greeting([company])).toBe('Guten Tag Herr Muster,');
		const unnamed = { ...kim, companyName: 'Test AG' };
		expect(addresseeLines([unnamed])).toEqual(['Test AG', 'z. Hd. Kim Test']);
		expect(greeting([unnamed])).toBe('Guten Tag Kim Test,');
		const nobody = { salutation: null, firstName: '', lastName: '', companyName: 'Leer KG' };
		expect(addresseeLines([nobody])).toEqual(['Leer KG']);
		expect(addresseeLines([erika, max])).toEqual(['Familie Muster']);
		expect(addresseeLines([])).toEqual([]);
	});
});

describe('mainFirst', () => {
	const rows = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];

	it('puts the main tenant first and keeps the order of the others', () => {
		expect(mainFirst(rows, 'c', (row) => row.id).map((row) => row.id)).toEqual(['c', 'a', 'b']);
	});

	it('keeps the order when there is no main tenant or it is not among them', () => {
		expect(mainFirst(rows, null, (row) => row.id).map((row) => row.id)).toEqual(['a', 'b', 'c']);
		expect(mainFirst(rows, 'x', (row) => row.id).map((row) => row.id)).toEqual(['a', 'b', 'c']);
	});
});
