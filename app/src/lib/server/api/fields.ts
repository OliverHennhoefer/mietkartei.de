import type { ActionField } from './page-operation';

// Short builders for the fields of the operations that run page actions.

/** The largest amount the forms accept: 100 million euros, in cents. */
export const MAX_CENTS = 100_000_000_00;

export const text = (description: string, maxLength = 200): ActionField => ({
	type: 'string',
	description,
	maxLength
});

export const id = (what: string): ActionField => ({
	type: 'string',
	description: `The id of the ${what}.`,
	maxLength: 64
});

export const date = (description: string): ActionField => ({
	type: 'string',
	format: 'date',
	description
});

export const month = (description: string): ActionField => ({
	type: 'string',
	description: `${description} As YYYY-MM.`,
	maxLength: 7
});

export const cents = (description: string, minimum = 0): ActionField => ({
	type: 'integer',
	minimum,
	maximum: MAX_CENTS,
	description: `${description} In euro cents.`,
	money: true
});

export const integer = (description: string, minimum?: number, maximum?: number): ActionField => ({
	type: 'integer',
	description,
	...(minimum === undefined ? {} : { minimum }),
	...(maximum === undefined ? {} : { maximum })
});

export const number = (description: string, minimum?: number, maximum?: number): ActionField => ({
	type: 'number',
	description,
	...(minimum === undefined ? {} : { minimum }),
	...(maximum === undefined ? {} : { maximum })
});

export const flag = (description: string): ActionField => ({ type: 'boolean', description });

/** A yes/no select of the forms: true, false, or left out for not answered. */
export const yesNo = (description: string): ActionField => ({
	type: 'boolean',
	description,
	on: 'ja',
	off: 'nein'
});

export const oneOf = (values: readonly string[], description: string): ActionField => ({
	type: 'string',
	enum: values,
	description: `${description} One of ${values.join(', ')}.`
});

export const ids = (description: string): ActionField => ({
	type: 'string',
	description: `${description} Comma-separated ids.`,
	maxLength: 4000,
	list: true
});
