<script lang="ts">
	import { tick, type Snippet } from 'svelte';
	import Icon from '#lib/components/Icon.svelte';
	import {
		asWindow,
		clock,
		dayMinutes,
		interval,
		readClock,
		step,
		type TimeWindow
	} from '#lib/domain/appointment-plan.ts';

	let {
		ranges,
		minutes,
		change,
		children
	}: {
		ranges: TimeWindow[];
		minutes: number;
		change: (ranges: TimeWindow[], group?: object) => void;
		children: Snippet;
	} = $props();

	type Side = 'from' | 'to';
	let picker = $state<{ index: number; side: Side; unit: 'hour' | 'minute' }>();
	let container: HTMLDivElement;
	let editGroup = {};
	const field = (index: number, side: Side) =>
		container.querySelector<HTMLInputElement>(`#time-${index}-${side}`)!;
	const selected = $derived(
		picker ? readClock(ranges[picker.index]?.[picker.side] ?? '', picker.side === 'to') : undefined
	);
	function open(index: number, side: Side, focus = false) {
		editGroup = {};
		picker = { index, side, unit: 'hour' };
		if (focus) focusNumber();
	}
	async function focusNumber() {
		await tick();
		const panel = container.querySelector('.numbers');
		(
			panel?.querySelector<HTMLButtonElement>('[aria-pressed=true]') ??
			panel?.querySelector('button')
		)?.focus({ preventScroll: true });
	}
	function close() {
		if (!picker) return;
		const { index, side } = picker;
		picker = undefined;
		field(index, side)?.parentElement?.querySelector('button')?.focus({ preventScroll: true });
	}
	function write(index: number, side: Side, value: string) {
		if (ranges[index][side] === value) return;
		change(ranges.with(index, { ...ranges[index], [side]: value }), editGroup);
	}
	function choose(number: number) {
		if (!picker) return;
		const { index, side, unit } = picker;
		const current = selected ?? 0;
		const next =
			unit === 'hour'
				? number === 24
					? dayMinutes
					: number * 60 + (current % 60)
				: Math.floor(current / 60) * 60 + number;
		write(index, side, clock(next));
		if (unit === 'hour' && next !== dayMinutes) {
			picker.unit = 'minute';
			focusNumber();
		} else close();
	}
	function navigate(event: KeyboardEvent) {
		if (!picker) return;
		const keys = Array.from(container.querySelectorAll<HTMLButtonElement>('.numbers button'));
		const current = keys.indexOf(event.target as HTMLButtonElement);
		if (current === -1) return;
		const columns = picker.unit === 'hour' ? 6 : 3;
		const offsets: Record<string, number> = {
			ArrowLeft: -1,
			ArrowRight: 1,
			ArrowUp: -columns,
			ArrowDown: columns
		};
		if (offsets[event.key]) {
			event.preventDefault();
			keys[Math.max(0, Math.min(keys.length - 1, current + offsets[event.key]))].focus();
		}
	}
	function typeTime(event: KeyboardEvent, index: number, side: Side) {
		if (event.key === 'Enter') {
			event.preventDefault();
			field(index, side).blur();
			picker = undefined;
		} else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			event.preventDefault();
			if (event.altKey) {
				open(index, side, true);
				return;
			}
			const n = readClock(ranges[index][side], side === 'to') ?? 0;
			const next =
				event.key === 'ArrowUp'
					? (Math.floor(n / step) + 1) * step
					: (Math.ceil(n / step) - 1) * step;
			write(
				index,
				side,
				clock(Math.max(0, Math.min(side === 'to' ? dayMinutes : dayMinutes - step, next)))
			);
		}
	}
	async function add() {
		picker = undefined;
		const sorted = ranges.map(interval).sort((a, b) => a.start - b.start);
		const duration = Math.max(minutes || step, 60);
		const after = (sorted.at(-1)?.end ?? 0) + 60;
		const before = sorted[0].start - 60;
		const extra =
			after + duration <= dayMinutes
				? asWindow({ start: after, end: after + duration })
				: before >= duration
					? asWindow({ start: before - duration, end: before })
					: { from: '', to: '' };
		change([...ranges, extra]);
		await tick();
		field(ranges.length - 1, 'from').focus();
	}
</script>

<svelte:window
	onclick={(e) => {
		// Collapsing on blur would move the button under the pointer before the click.
		if (picker && !e.composedPath().includes(container)) picker = undefined;
	}}
	onkeydown={(e) => {
		if (picker && !e.composedPath().includes(container)) picker = undefined;
		if (picker && e.key === 'Escape') {
			e.preventDefault();
			close();
		}
	}}
/>

<div bind:this={container}>
	{#each ranges as range, i (i)}
		<div class="pair">
			{#each ['from', 'to'] as key (key)}
				{const side = $derived(key as Side)}
				{const label = $derived(side === 'from' ? 'Von' : 'Bis')}
				{const expanded = $derived(picker?.index === i && picker.side === side)}
				{const n = $derived(readClock(range[side], side === 'to') ?? 0)}
				{#if side === 'to'}<span class="arrow"><Icon name="arrow-right" size={16} /></span>{/if}
				<div class="time">
					{#if !i}<label for="time-{i}-{side}">{label}</label>{/if}
					<div class={['clock', { expanded }]}>
						<input
							type="text"
							inputmode="numeric"
							id="time-{i}-{side}"
							maxlength="5"
							autocomplete="off"
							placeholder="hh:mm"
							aria-label={i ? label + ' · Zeitraum ' + (i + 1) : label}
							value={range[side]}
							onfocus={(e) => {
								editGroup = {};
								e.currentTarget.select();
							}}
							onclick={() => open(i, side)}
							oninput={(e) => write(i, side, e.currentTarget.value)}
							onblur={(e) => {
								const value = readClock(e.currentTarget.value, side === 'to');
								if (value !== undefined) write(i, side, clock(value));
							}}
							onkeydown={(e) => typeTime(e, i, side)}
						/>
						<button
							type="button"
							aria-expanded={expanded}
							aria-label="{label} · Uhrzeit auswählen, Zeitraum {i + 1}"
							onclick={() => (expanded ? close() : open(i, side, true))}
						>
							<svg
								width="18"
								height="18"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								stroke-width="1.7"
								stroke-linecap="round"
								aria-hidden="true"
							>
								<circle cx="12" cy="12" r="9.5" />
								<path d="M12 12V8" transform="rotate({(n % 720) / 2} 12 12)" />
								<path d="M12 12V5.5" transform="rotate({(n % 60) * 6} 12 12)" />
							</svg>
							<span class="caret"><Icon name="chevron-right" size={15} /></span>
						</button>
					</div>
				</div>
			{/each}
			{#if ranges.length > 1}
				<button
					type="button"
					aria-label="Zeitraum {i + 1} entfernen"
					class="remove"
					onclick={() => {
						picker = undefined;
						change(ranges.filter((_, j) => i !== j));
					}}><Icon name="close" /></button
				>
			{/if}
		</div>
		{#if picker?.index === i}
			{const hours = $derived(picker.unit === 'hour')}
			{const end = $derived(picker.side === 'to')}
			<div class="picker">
				<div class="units">
					<button
						type="button"
						aria-pressed={hours}
						onclick={() => {
							if (picker) picker.unit = 'hour';
							focusNumber();
						}}>Stunde</button
					>
					<button
						type="button"
						aria-pressed={!hours}
						disabled={selected === dayMinutes}
						onclick={() => {
							if (picker) picker.unit = 'minute';
							focusNumber();
						}}>Minute</button
					>
					<button type="button" onclick={close}><Icon name="check" size={16} />Fertig</button>
				</div>
				<div
					class={['numbers', { hours }]}
					role="group"
					aria-label="{end ? 'Endzeit' : 'Startzeit'}, {hours ? 'Stunde' : 'Minute'}"
				>
					{#each Array.from({ length: hours ? 24 : 12 }, (_, j) => j) as j (j)}
						{const value = $derived(hours ? j : j * step)}
						<button
							type="button"
							aria-pressed={selected !== undefined &&
								value === (hours ? Math.floor(selected / 60) : selected % 60)}
							onkeydown={navigate}
							onclick={() => choose(value)}>{String(value).padStart(2, '0')}</button
						>
					{/each}
					{#if end && hours}
						<button
							type="button"
							class="day-end"
							aria-pressed={selected === dayMinutes}
							onkeydown={navigate}
							onclick={() => choose(24)}>24:00 Uhr · Tagesende</button
						>
					{/if}
				</div>
			</div>
		{/if}
	{/each}
	<div class="actions">
		{#if minutes !== dayMinutes}
			<button class="add" type="button" onclick={add}
				><Icon name="plus" size={17} />Zeitraum hinzufügen</button
			>
		{:else if ranges.length !== 1 || ranges[0].from !== '00:00' || ranges[0].to !== '24:00'}
			<button
				type="button"
				class="add"
				onclick={() => {
					picker = undefined;
					change([{ from: '00:00', to: '24:00' }]);
				}}>00:00–24:00 Uhr verwenden</button
			>
		{/if}
		{@render children()}
	</div>
</div>

<style>
	.pair,
	.clock,
	.units,
	.arrow,
	.caret {
		display: flex;
		align-items: center;
	}
	.pair {
		align-items: end;
		gap: 0.45rem;
	}
	.pair:not(:first-child) {
		margin-top: 0.7rem;
	}
	.time {
		min-width: 0;
		flex: 1;
	}
	label {
		display: block;
		margin-bottom: 0.45rem;
		font-weight: 500;
	}
	.clock {
		background: var(--color-field);
		border: 1px solid var(--line);
		border-radius: 8px;
		box-shadow: var(--shadow-field);
	}
	.clock:focus-within,
	.expanded {
		border-color: var(--color-text);
		box-shadow: 0 0 0 0.5px var(--color-text);
	}
	.clock input {
		box-shadow: none;
		padding: 0.55rem 0 0.55rem 0.85rem;
		font-size: var(--text-base);
		font-weight: 470;
		border: 0;
		min-height: var(--touch-target, 3rem);
	}
	.clock button {
		flex: none;
		gap: 0.3rem;
		width: 4rem;
		color: var(--color-muted);
		min-height: var(--touch-target, 3rem);
	}
	.expanded button {
		color: var(--color-text);
	}
	.arrow,
	.remove {
		height: calc(3rem + 2px);
		color: var(--color-muted);
	}
	.pair .remove {
		align-self: flex-end;
		flex: none;
		width: var(--touch-target, 2.4rem);
	}
	.caret {
		transform: rotate(90deg);
	}
	.expanded .caret {
		transform: rotate(-90deg);
	}
	.picker {
		background: var(--panel);
		margin-top: 0.6rem;
		padding: 0.35rem 0.65rem 0.65rem;
		border-radius: 10px;
	}
	.units {
		gap: 0.25rem;
		border-bottom: 1px solid var(--line);
		margin-bottom: 0.5rem;
	}
	.units button {
		padding: 0 0.6rem;
		color: var(--color-muted);
		font-size: var(--text-xs);
	}
	.units button[aria-pressed='true'] {
		color: inherit;
		font-weight: 600;
		box-shadow: 0 2px var(--color-accent);
		border-radius: 0;
	}
	.units button:last-child {
		color: inherit;
		margin-left: auto;
	}
	.numbers {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 2px 1px;
	}
	.numbers.hours {
		grid-template-columns: repeat(6, minmax(0, 1fr));
	}
	.numbers button {
		font-variant-numeric: tabular-nums;
		font-weight: 450;
	}
	.numbers button:hover {
		background: var(--color-surface);
		box-shadow: var(--shadow);
	}
	.numbers button[aria-pressed='true'] {
		background: var(--color-accent);
		color: var(--color-accent-text);
		font-weight: 560;
	}
	.day-end {
		grid-column: 1/-1;
		background: var(--color-surface);
		margin-top: 0.25rem;
	}
	.actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		column-gap: 0.5rem;
		margin-top: 0.5rem;
	}
	.add {
		gap: 0.35rem;
		font-size: var(--text-xs);
	}
	.add:hover {
		text-decoration: underline;
	}
	@container editor (max-width:24rem) {
		.clock button {
			width: var(--touch-target, 2.8rem);
		}
		.caret {
			display: none;
		}
		.pair {
			gap: 0.2rem;
		}
		.clock input {
			padding-left: 0.5rem;
		}
		.picker {
			padding-inline: 0.4rem;
		}
	}
</style>
