<script lang="ts">
	import {
		asWindow,
		clock,
		dayMinutes,
		dragWindow,
		interval,
		step,
		type Gesture,
		type TimeWindow
	} from '#lib/domain/appointment-plan.ts';

	let {
		date,
		ranges,
		minutes,
		scope,
		disabled,
		preview,
		commit,
		select
	}: {
		date: string;
		ranges: TimeWindow[];
		minutes: number;
		scope: string;
		disabled: boolean;
		preview: (ranges?: TimeWindow[]) => void;
		commit: (ranges: TimeWindow[]) => void;
		select: (index: number) => void;
	} = $props();

	let track: HTMLDivElement;
	type Drag = {
		pointer: number;
		x: number;
		width: number;
		anchor: number;
		index: number;
		mode: Gesture;
		original: TimeWindow[];
		moved: boolean;
	};
	let drag = $state.raw<Drag>();
	let hint = $state<TimeWindow>();
	const percent = (n: number) => (n * 100) / dayMinutes + '%';
	function start(event: PointerEvent) {
		if (disabled || drag || !event.isPrimary || event.button !== 0) return;
		const target = event.target as HTMLElement;
		const bar = target.closest('button');
		const box = track.getBoundingClientRect();
		const index = bar ? Number(bar.dataset.index) : ranges.length;
		const mode = bar
			? target.dataset.edge === 'start'
				? 'start'
				: target.dataset.edge === 'end'
					? 'end'
					: 'move'
			: 'draw';
		drag = {
			pointer: event.pointerId,
			x: event.clientX,
			width: box.width,
			anchor: ((event.clientX - box.left) * dayMinutes) / box.width,
			index,
			mode,
			original: ranges,
			moved: false
		};
		track.setPointerCapture(event.pointerId);
	}
	function move(event: PointerEvent) {
		if (!drag || drag.pointer !== event.pointerId) return;
		const dx = event.clientX - drag.x;
		if (!drag.moved && Math.abs(dx) < (event.pointerType === 'touch' ? 6 : 3)) return;
		drag.moved = true;
		const { index, original, mode, anchor, width } = drag;
		hint = dragWindow(original, index, mode, anchor, (dx * dayMinutes) / width, minutes);
		const next = [...original];
		if (hint) next[index] = hint;
		preview(next);
	}
	function finish(event?: PointerEvent) {
		if (!drag || (event && event.pointerId !== drag.pointer)) return;
		if (event) move(event);
		const { pointer, original, index, moved } = drag;
		drag = undefined;
		if (track.hasPointerCapture(pointer)) track.releasePointerCapture(pointer);
		preview();
		if (event && hint) {
			const next = [...original];
			next[index] = hint;
			commit(next.sort((a, b) => interval(a).start - interval(b).start));
		} else if (event && !moved) select(index < original.length ? index : 0);
		hint = undefined;
	}
	function key(event: KeyboardEvent, index: number) {
		if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
		event.preventDefault();
		const mode = event.altKey ? 'start' : event.shiftKey ? 'end' : 'move';
		const result = dragWindow(
			ranges,
			index,
			mode,
			0,
			event.key === 'ArrowRight' ? step : -step,
			minutes
		);
		if (result) commit(ranges.with(index, result));
	}
</script>

<svelte:window
	onkeydown={(e) => {
		if (drag && e.key === 'Escape') {
			e.preventDefault();
			finish();
		}
	}}
	onblur={() => finish()}
/>
<div
	class="lane"
	role="group"
	aria-label="Zeiträume am {date}"
	bind:this={track}
	onpointerdown={start}
	onpointermove={move}
	onpointerup={finish}
	onlostpointercapture={() => finish()}
	onpointercancel={() => finish()}
>
	<div class="track">
		{#each ranges as range, i (i)}
			{const span = $derived(interval(range))}
			{#if span.end > span.start}
				{const normalized = $derived(asWindow(span))}
				<button
					type="button"
					class="bar"
					data-index={i}
					{disabled}
					aria-label="{date}, {normalized.from}–{normalized.to} Uhr, {scope}. Pfeiltasten zum Verschieben, mit Alt für den Anfang, mit Umschalt für das Ende."
					style:left={percent(span.start)}
					style:width={percent(span.end - span.start)}
					onclick={(e) => {
						if (!e.detail) select(i);
					}}
					onkeydown={(e) => key(e, i)}
				>
					<span data-edge="start"></span>
					{#if minutes > 0 && (span.end - span.start) % minutes}
						<i
							style:width={(((span.end - span.start) % minutes) * 100) / (span.end - span.start) +
								'%'}
						></i>
					{/if}
					<span data-edge="end"></span>
				</button>
			{/if}
		{/each}
		{#if hint}
			{const value = $derived(interval(hint))}
			<output style:left="clamp(5rem,{percent((value.start + value.end) / 2)},100% - 5rem)"
				>{clock(value.start)}–{clock(value.end)} · {scope}</output
			>
		{/if}
	</div>
	<div class="ticks" aria-hidden="true">
		{#each [0, 6, 12, 18, 24] as n (n)}<span>{String(n).padStart(2, '0')}</span>{/each}
	</div>
</div>

<style>
	.lane {
		grid-area: bar;
		cursor: crosshair;
		touch-action: pan-y;
		user-select: none;
		-webkit-user-select: none;
		padding: 0.55rem 0;
	}
	.track {
		position: relative;
		height: 1.9rem;
		border-radius: 4px;
		background:
			repeating-linear-gradient(
				to right,
				transparent 0 calc(100% / 24 - 1px),
				var(--color-background) calc(100% / 24 - 1px) calc(100% / 24)
			),
			color-mix(in srgb, var(--color-text) 9%, var(--color-background));
	}
	.track .bar {
		position: absolute;
		inset-block: 0;
		cursor: grab;
		height: 100%;
		min-height: 0;
		min-width: 1px;
		background: var(--color-accent);
		color: var(--color-accent-text);
		border-radius: 4px;
		touch-action: pan-y;
	}
	.track .bar:hover {
		opacity: 0.85;
	}
	.bar span {
		position: absolute;
		inset-block: 0;
		width: min(30%, 1.2rem);
		display: grid;
		place-items: center;
		cursor: ew-resize;
	}
	.bar span::after {
		content: '';
		height: 44%;
		width: 2px;
		max-width: 45%;
		background: currentColor;
		opacity: 0.8;
		border-radius: 2px;
	}
	.bar [data-edge='start'] {
		left: 0;
	}
	.bar [data-edge='end'],
	i {
		right: 0;
	}
	i {
		position: absolute;
		inset-block: 0;
		pointer-events: none;
		background: repeating-linear-gradient(
			130deg,
			transparent 0 2px,
			color-mix(in srgb, currentColor 50%, transparent) 2px 4px
		);
	}
	output {
		position: absolute;
		bottom: calc(100% + 0.25rem);
		transform: translateX(-50%);
		z-index: 2;
		white-space: nowrap;
		pointer-events: none;
		background: var(--color-accent);
		color: var(--color-accent-text);
		padding: 0.3rem 0.6rem;
		border-radius: 6px;
		font-size: var(--text-xs);
	}
	.ticks {
		display: none;
		color: var(--color-muted);
		font-size: var(--text-xs);
	}
	@container planner (max-width:44rem) {
		.ticks {
			display: flex;
			justify-content: space-between;
			margin-top: 0.25rem;
		}
		.lane {
			padding-bottom: 0;
		}
		.track {
			height: 2.2rem;
		}
	}
</style>
