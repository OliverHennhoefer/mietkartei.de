import { describe, expect, it } from 'vitest';
import type { ApiCaller } from '../api-keys';
import { ownerA, testDatabase } from '../testing';
import { failureMessage, hasPageAction, routePath, runPageAction } from './page-actions';
import { centsText, idOfLocation } from './page-operation';

describe('page actions', () => {
	it('collect the messages of a refused form, whatever the page names them', () => {
		expect(
			failureMessage({
				errors: { amount: 'Bitte gib einen Betrag an.', note: undefined },
				values: { amount: 'nicht übernehmen' },
				refusal: 'Die Miete darf so nicht steigen.',
				nested: [{ deleteError: 'Das geht nicht mehr.' }],
				which: 'end'
			})
		).toBe(
			'amount: Bitte gib einen Betrag an. Die Miete darf so nicht steigen. Das geht nicht mehr.'
		);
		expect(failureMessage({ which: 'end' })).toBe('The input was refused.');
		expect(failureMessage(undefined)).toBe('The input was refused.');
	});

	it('fill route parameters and refuse unknown actions', async () => {
		expect(routePath('/objekte/[id]/einheiten/[unitId]', { id: 'a b', unitId: 'u' })).toBe(
			'/objekte/a%20b/einheiten/u'
		);
		expect(() => routePath('/objekte/[id]', {})).toThrow('Missing route parameter "id".');
		expect(await hasPageAction('/mieter/[id]', 'archive')).toBe(true);
		expect(await hasPageAction('/mieter/[id]', 'fly')).toBe(false);
		expect(await hasPageAction('/gibt-es-nicht', 'default')).toBe(false);
		const caller: ApiCaller = { user: ownerA, scope: 'write', keyId: 'k' };
		await expect(
			runPageAction(await testDatabase(), caller, 'http://localhost', {
				route: '/mieter/[id]',
				action: 'fly',
				params: { id: 'x' },
				form: {}
			})
		).rejects.toThrow('No action "fly" on /mieter/[id].');
	});

	it('read ids from where a page goes next and write cents as the forms take them', () => {
		const id = '0b5d1e9c-7f3a-4c2e-9d8b-1a2b3c4d5e6f';
		expect(idOfLocation(`/vertraege/${id}?tab=1`)).toBe(id);
		expect(idOfLocation('/vertraege')).toBeUndefined();
		expect(idOfLocation(undefined)).toBeUndefined();
		expect(centsText(123456)).toBe('1234,56');
		expect(centsText(-5)).toBe('-0,05');
	});
});
