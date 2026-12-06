// Axis helpers shared by the SVG charts (FlowChart, RentChart, CashflowChart).

/** A round step for about four grid lines: 1, 2 or 5 times a power of ten (in cents). */
export function niceStep(range: number): number {
	const rough = range / 4;
	const power = 10 ** Math.floor(Math.log10(rough));
	const factor = rough / power;
	return (factor <= 1 ? 1 : factor <= 2 ? 2 : factor <= 5 ? 5 : 10) * power;
}

/**
 * Grid lines from below the smallest to above the largest value (zero always included) and the
 * y position of a value in a plot of `height` starting at `top`.
 */
export function valueScale(
	values: number[],
	top: number,
	height: number
): { ticks: number[]; y: (value: number) => number } {
	const rawMax = Math.max(0, ...values);
	const rawMin = Math.min(0, ...values);
	const step = niceStep(Math.max(rawMax - rawMin, 100_00));
	const max = Math.ceil(rawMax / step) * step || step;
	const min = Math.floor(rawMin / step) * step;
	const ticks: number[] = [];
	for (let tick = min; tick <= max + step / 2; tick += step) ticks.push(tick);
	const y = (value: number) => top + ((max - value) / (max - min)) * height;
	return { ticks, y };
}

/** Short euro labels for the axis: "12 T€" above ten thousand. */
export function axisLabel(cents: number): string {
	const euros = cents / 100;
	if (Math.abs(euros) >= 10_000) return `${Math.round(euros / 1000)} T€`;
	return `${Math.round(euros).toLocaleString('de-DE')} €`;
}
