<script lang="ts">
	import Icon from '#lib/components/Icon.svelte';
	import {
		addDays,
		addMonthsToMonth,
		firstOfMonth,
		formatDate,
		formatMonth,
		isIsoDate,
		lastOfMonth,
		monthOf,
		today,
		weekday,
		MAX_YEAR
	} from '#lib/dates.ts';

	let {
		dates,
		active,
		individual,
		occupied,
		select,
		month = $bindable()
	}: {
		dates: string[];
		active: string;
		individual: string[];
		occupied: Map<string, unknown>;
		select: (day: string) => void;
		month: string;
	} = $props();
	const earliest = today();
	let collapsed = $state(false);
	const linked = $derived(dates.length - individual.length);
	const cells = $derived.by(() => {
		const first = firstOfMonth(month);
		const start = addDays(first, -((weekday(first) + 6) % 7));
		const last = lastOfMonth(month);
		const end = addDays(last, (7 - weekday(last)) % 7);
		const days: string[] = [];
		for (let d = start; d <= end; d = addDays(d, 1)) days.push(d);
		return days;
	});
</script>

<section aria-label="Tage auswählen" class={{ collapsed }}>
	<div class="month">
		<h3 aria-live="polite">
			<span>{formatMonth(month)}</span>
			<button
				type="button"
				class="fold"
				aria-expanded={!collapsed}
				onclick={() => (collapsed = !collapsed)}
			>
				{collapsed ? dates.length + ' ausgewählt' : formatMonth(month)}
				<Icon name="chevron-right" size={16} />
			</button>
		</h3>
		<nav aria-label="Monat wechseln">
			<button
				type="button"
				aria-label="Vorheriger Monat"
				disabled={month <= monthOf(earliest)}
				onclick={() => (month = addMonthsToMonth(month, -1))}><Icon name="chevron-right" /></button
			>
			<button
				type="button"
				aria-label="Nächster Monat"
				disabled={month === MAX_YEAR + '-12'}
				onclick={() => (month = addMonthsToMonth(month, 1))}><Icon name="chevron-right" /></button
			>
		</nav>
	</div>
	<div class="grid">
		{#each ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'] as label (label)}<span>{label}</span>{/each}
		{#each cells as day (day)}
			{const planned = $derived(dates.includes(day))}
			{const own = $derived(individual.includes(day))}
			<button
				type="button"
				class={{ own, other: monthOf(day) !== month, existing: occupied.has(day) }}
				aria-pressed={planned}
				aria-current={day === active ? 'date' : undefined}
				aria-label={formatDate(day) +
					(planned ? (own ? ', einzeln bearbeiten' : ', verknüpft bearbeiten') : ', hinzufügen') +
					(occupied.has(day) ? ', bestehende Termine' : '')}
				disabled={day < earliest || !isIsoDate(day)}
				onclick={() => select(day)}
			>
				<span>{Number(day.slice(-2))}</span>
			</button>
		{/each}
	</div>
	<div class="legend">
		{#if linked}<span>{linked} verknüpft</span>{/if}
		{#if individual.length}<span class="own">{individual.length} einzeln</span>{/if}
		{#if !dates.length}Wähle einen oder mehrere Tage aus.{/if}
	</div>
	<p><Icon name="link" size={15} /> Neue Tage werden automatisch verknüpft.</p>
</section>

<style>
	section {
		min-width: 0;
	}
	.month,
	nav,
	.legend,
	p,
	.legend span {
		display: flex;
		align-items: center;
	}
	h3 {
		margin: 0 auto 0 0;
		font-size: var(--text-lg);
		letter-spacing: -0.03em;
	}
	nav button {
		width: var(--touch-target, 2.5rem);
	}
	nav button:first-child {
		transform: rotate(180deg);
	}
	.month button:hover,
	.grid button:hover span {
		background: var(--color-hover);
	}
	.fold {
		display: none;
	}
	.grid {
		display: grid;
		grid-template-columns: repeat(7, minmax(0, 1fr));
		align-items: center;
		text-align: center;
		margin-top: 0.75rem;
	}
	.grid > span {
		line-height: 2.4;
		color: var(--color-muted);
		font-size: var(--text-xs);
	}
	.grid button {
		width: 100%;
		height: max(3rem, var(--touch-target, 0px));
		position: relative;
		font-size: calc(15 * var(--px));
		font-weight: 450;
	}
	.grid button.other {
		color: var(--color-muted);
	}
	.grid button span {
		display: grid;
		place-items: center;
		width: min(calc(100% - 6px), 2.72rem);
		aspect-ratio: 1;
		border-radius: 50%;
		position: relative;
	}
	.grid button[aria-pressed='true'] span,
	.legend span::before {
		background: var(--color-accent);
		color: var(--color-accent-text);
		font-weight: 550;
	}
	.grid button.own span,
	.legend .own::before {
		color: var(--color-text);
		background: var(--panel);
		box-shadow: inset 0 0 0 1.6px currentColor;
	}
	.grid button[aria-current] span {
		outline: 1.5px solid var(--color-text);
		outline-offset: 2px;
	}
	.existing span::after {
		content: '';
		position: absolute;
		bottom: 8%;
		width: 4px;
		height: 4px;
		border-radius: 50%;
		background: currentColor;
	}
	.legend,
	p {
		font-size: var(--text-xs);
		gap: 0.5rem 1rem;
		margin: 1.15rem 0 0;
		flex-wrap: wrap;
	}
	.legend span,
	p {
		gap: 0.45rem;
	}
	.legend span::before {
		content: '';
		width: 0.7rem;
		height: 0.7rem;
		border-radius: 50%;
	}
	p {
		color: var(--color-muted);
		margin-top: 0.75rem;
		flex-wrap: nowrap;
	}
	@container planner (max-width:44rem) {
		.fold {
			display: inline-flex;
			font: inherit;
		}
		.fold :global(svg) {
			transform: rotate(90deg);
		}
		.fold[aria-expanded='true'] :global(svg) {
			transform: rotate(-90deg);
		}
		h3 > span,
		.collapsed > :not(.month),
		.collapsed nav {
			display: none;
		}
		section {
			max-width: 32rem;
			margin: auto;
		}
	}
	@container planner (max-width:22rem) {
		.grid {
			margin-inline: max(-0.85rem, calc(50% - 11.1rem));
		}
	}
</style>
