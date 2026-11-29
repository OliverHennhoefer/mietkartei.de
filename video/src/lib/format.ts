// German number formats, written out so the film never depends on the renderer's locale data.

function group(integer: number) {
	return String(integer).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

/** 1234.5 → "1.234,50 €"; sign "always" puts a plus before positive amounts. */
export function euro(value: number, options: { sign?: 'always' | 'auto'; decimals?: number } = {}) {
	const decimals = options.decimals ?? 2;
	const cents = Math.round(Math.abs(value) * 10 ** decimals);
	const integer = Math.floor(cents / 10 ** decimals);
	const fraction = decimals ? ',' + String(cents % 10 ** decimals).padStart(decimals, '0') : '';
	const sign = value < 0 ? '−' : options.sign === 'always' && value > 0 ? '+' : '';
	return `${sign}${group(integer)}${fraction} €`;
}

/** 3.4 → "3,4 %". */
export function percent(value: number, decimals = 1) {
	return `${decimal(value, decimals)} %`;
}

/** 13.08 → "13,08". */
export function decimal(value: number, decimals = 2) {
	return value.toFixed(decimals).replace('.', ',');
}
