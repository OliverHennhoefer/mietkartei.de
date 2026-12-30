import { describe, expect, it } from 'vitest';
import { InputError, parseInput, schema } from './input';

const fields = schema(
	{
		id: { type: 'string', description: 'id', maxLength: 5 },
		from: { type: 'string', format: 'date', description: 'from' },
		status: { type: 'string', enum: ['open', 'done'], description: 'status' },
		year: { type: 'integer', minimum: 1900, maximum: 2100, description: 'year' },
		share: { type: 'number', minimum: 0, maximum: 1000, description: 'share' },
		all: { type: 'boolean', description: 'all' },
		requestId: { type: 'string', format: 'uuid', description: 'requestId' }
	},
	['id']
);

describe('parseInput', () => {
	it('accepts typed values and leaves out empty ones', () => {
		expect(
			parseInput({ id: ' abc ', from: '2026-01-31', year: 2026, all: false, status: null }, fields)
		).toEqual({ id: 'abc', from: '2026-01-31', year: 2026, all: false });
	});

	it('drops blank strings', () => {
		expect(parseInput({ id: 'a', status: ' ', from: '' }, fields)).toEqual({ id: 'a' });
	});

	it('converts the text of a query string', () => {
		expect(parseInput({ id: 'a', year: '2026', all: 'true', status: '' }, fields, true)).toEqual({
			id: 'a',
			year: 2026,
			all: true
		});
	});

	it('takes a UUID in lower case', () => {
		expect(
			parseInput({ id: 'a', requestId: '0D6F8E7A-3B1C-4E2A-9F5D-1A2B3C4D5E6F' }, fields)
		).toEqual({
			id: 'a',
			requestId: '0d6f8e7a-3b1c-4e2a-9f5d-1a2b3c4d5e6f'
		});
	});

	it('takes decimals for a number, as JSON or as text', () => {
		expect(parseInput({ id: 'a', share: 85.5 }, fields)).toEqual({ id: 'a', share: 85.5 });
		expect(parseInput({ id: 'a', share: '85.5' }, fields, true)).toEqual({ id: 'a', share: 85.5 });
	});

	it.each([
		[{}, 'Missing parameter "id".'],
		[{ id: '  ' }, 'Missing parameter "id".'],
		[{ id: 'a', other: 1 }, 'Unknown parameter "other".'],
		[{ id: 'abcdef' }, 'at most 5 characters'],
		[{ id: 'a', from: '31.01.2026' }, 'YYYY-MM-DD'],
		[{ id: 'a', status: 'late' }, 'one of open, done'],
		[{ id: 'a', year: '2026' }, 'must be an integer'],
		[{ id: 'a', year: 2026.5 }, 'must be an integer'],
		[{ id: 'a', year: 1800 }, 'at least 1900'],
		[{ id: 'a', year: 2101 }, 'at most 2100'],
		[{ id: 'a', share: '85,5' }, 'must be a number'],
		[{ id: 'a', share: 1000.5 }, 'at most 1000'],
		[{ id: 'a', all: 'yes' }, 'true or false'],
		[{ id: 'a', requestId: 'retry-1' }, 'must be a UUID'],
		[{ id: 1 }, 'must be a string']
	])('refuses %j', (input, message) => {
		expect(() => parseInput(input, fields)).toThrow(InputError);
		expect(() => parseInput(input, fields)).toThrow(message);
	});

	it('takes only true and false as text for a boolean', () => {
		expect(parseInput({ id: 'a', all: 'false' }, fields, true)).toEqual({ id: 'a', all: false });
		expect(() => parseInput({ id: 'a', all: 'ja' }, fields, true)).toThrow('true or false');
	});

	it('refuses input that is not an object', () => {
		expect(() => parseInput([], fields)).toThrow('must be an object');
		expect(() => parseInput('x', fields)).toThrow('must be an object');
		expect(parseInput(undefined, schema())).toEqual({});
	});

	it('validates arrays of objects with bounds and nested errors', () => {
		const withList = schema(
			{
				items: {
					type: 'array',
					description: 'items',
					minItems: 2,
					maxItems: 3,
					items: schema(
						{
							target: { type: 'string', description: 'target' },
							amount: { type: 'integer', minimum: 1, description: 'amount' }
						},
						['amount']
					)
				}
			},
			['items']
		);

		expect(
			parseInput(
				{
					items: [
						{ target: ' a ', amount: 100 },
						{ target: ' ', amount: 200 }
					]
				},
				withList
			)
		).toEqual({
			items: [{ target: 'a', amount: 100 }, { amount: 200 }]
		});

		for (const [input, message] of [
			[{ items: 'not-array' }, '"items" must be an array.'],
			[{ items: [{ amount: 1 }] }, '"items" must have at least 2 items.'],
			[
				{ items: [{ amount: 1 }, { amount: 2 }, { amount: 3 }, { amount: 4 }] },
				'"items" may have at most 3 items.'
			],
			[{ items: [null, { amount: 1 }] }, '"items[0]" must be an object.'],
			[{ items: [[], { amount: 1 }] }, '"items[0]" must be an object.'],
			[{ items: [{ amount: 1, extra: 2 }, { amount: 1 }] }, 'Unknown parameter "items[0].extra".'],
			[{ items: [{ amount: 1 }, { target: 'b' }] }, 'Missing parameter "items[1].amount".'],
			[{ items: [{ amount: 0 }, { amount: 1 }] }, '"items[0].amount" must be at least 1.']
		] as const) {
			expect(() => parseInput(input, withList)).toThrow(InputError);
			expect(() => parseInput(input, withList)).toThrow(message);
		}
	});
});
