<script lang="ts">
	import Money from './Money.svelte';

	// Shares of a whole as a ring, with the largest share in its middle and every slice listed
	// with its amount beside it. Up to four slices get their own shade; the rest fold into
	// "Sonstige", so a shade never has to be told apart from a fifth. Negative amounts (a refund
	// larger than the costs of its category) have no place in a ring and count as zero there;
	// the list still shows them.

	type Slice = { key: string; label: string; amount: number };
	/** `plotted`: the part of the ring, each category clamped at zero before "Sonstige" sums. */
	type Shown = Slice & { plotted: number };
	let { slices, label }: { slices: Slice[]; label: string } = $props();

	const shades = 4;

	const shown = $derived.by((): Shown[] => {
		const sorted = [...slices]
			.sort((a, b) => b.amount - a.amount)
			.map((slice) => ({ ...slice, plotted: Math.max(0, slice.amount) }));
		if (sorted.length <= shades) return sorted;
		const rest = sorted.slice(shades - 1);
		return [
			...sorted.slice(0, shades - 1),
			{
				key: 'rest',
				label: `Sonstige (${rest.length})`,
				amount: rest.reduce((sum, slice) => sum + slice.amount, 0),
				plotted: rest.reduce((sum, slice) => sum + slice.plotted, 0)
			}
		];
	});

	const total = $derived(shown.reduce((sum, slice) => sum + slice.plotted, 0));

	const size = 160;
	const radius = 62;
	const stroke = 22;
	const circumference = 2 * Math.PI * radius;
	/** A gap of the surface colour between two slices, in px along the ring. */
	const gap = 3;

	const arcs = $derived.by(() => {
		let offset = 0;
		return shown.map((slice, index) => {
			const length = total > 0 ? (slice.plotted / total) * circumference : 0;
			const arc = {
				index,
				dash: `${Math.max(0, length - (shown.length > 1 ? gap : 0))} ${circumference}`,
				offset: -offset
			};
			offset += length;
			return arc;
		});
	});

	const lead = $derived(shown[0]);
	const leadShare = $derived(lead && total > 0 ? Math.round((lead.plotted / total) * 100) : null);
</script>

<div class="donut">
	<svg viewBox="0 0 {size} {size}" aria-hidden="true">
		<circle class="track" cx={size / 2} cy={size / 2} r={radius} />
		<g transform="rotate(-90 {size / 2} {size / 2})">
			{#each arcs as arc (arc.index)}
				<circle
					class="slice shade-{arc.index + 1}"
					cx={size / 2}
					cy={size / 2}
					r={radius}
					stroke-width={stroke}
					stroke-dasharray={arc.dash}
					stroke-dashoffset={arc.offset}
				/>
			{/each}
		</g>
		{#if leadShare !== null}
			<!-- Use SVG units so the text scales once with the ring, even with larger browser fonts. -->
			<text class="lead" x={size / 2} y={size / 2} font-size="28" text-anchor="middle">
				{leadShare} %
			</text>
			<text class="lead-label" x={size / 2} y={size / 2 + 18} font-size="13" text-anchor="middle">
				größter Posten
			</text>
		{/if}
	</svg>
	<ul aria-label={label}>
		{#each shown as slice, index (slice.key)}
			<li>
				<span class="category"><i class="swatch shade-{index + 1}"></i>{slice.label}</span>
				<span class="amount"><Money cents={slice.amount} /></span>
			</li>
		{/each}
	</ul>
</div>

<style>
	.donut {
		display: flex;
		flex-wrap: wrap;
		height: 100%;
		gap: 1rem;
		justify-content: center;
		align-items: center;
	}
	svg {
		/* Let the cards set the height. The square viewBox keeps the ring round as it grows. */
		flex: 2 1 10rem;
		max-width: 16rem;
		min-height: 10rem;
		align-self: stretch;
		contain: size;
	}
	.track {
		fill: none;
		stroke: var(--color-hover);
		stroke-width: 22;
	}
	.slice {
		fill: none;
	}
	.slice.shade-1 {
		stroke: var(--color-chart-1);
	}
	.slice.shade-2 {
		stroke: var(--color-chart-2);
	}
	.slice.shade-3 {
		stroke: var(--color-chart-3);
	}
	.slice.shade-4 {
		stroke: var(--color-chart-4);
	}
	.lead {
		fill: var(--color-text);
		font-weight: 600;
		font-variant-numeric: tabular-nums;
	}
	.lead-label {
		fill: var(--color-muted);
	}
	ul {
		flex: 1 1 18rem;
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: 0.6rem;
	}
	li {
		display: flex;
		flex-wrap: wrap;
		column-gap: 0.75rem;
		font-size: var(--text-base);
	}
	.category {
		display: flex;
		flex: 1 1 min-content;
		text-wrap: balance;
	}
	.amount {
		margin-left: auto;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}
	.swatch {
		flex-shrink: 0;
		width: 0.7rem;
		height: 0.7rem;
		border-radius: 3px;
		margin-top: 0.5rem;
		margin-right: 0.5rem;
	}
	.swatch.shade-1 {
		background: var(--color-chart-1);
	}
	.swatch.shade-2 {
		background: var(--color-chart-2);
	}
	.swatch.shade-3 {
		background: var(--color-chart-3);
	}
	.swatch.shade-4 {
		background: var(--color-chart-4);
	}
</style>
