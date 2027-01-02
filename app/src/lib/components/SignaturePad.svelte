<script lang="ts">
	import { onMount } from 'svelte';

	// Progressive-enhancement signature pad: captures a touch, stylus or mouse signature on an
	// HTML5 canvas as a PNG data URL with a white background (safe for PDF embedding). Without
	// JavaScript, <noscript> offers a plain PNG file upload fallback.
	let {
		name = 'signatureData',
		fileName = 'signatureFile',
		label = 'Unterschrift'
	}: {
		/** Hidden field name carrying the PNG data URL when drawn on the canvas. */
		name?: string;
		/** File input name used in the non-JS PNG upload fallback. */
		fileName?: string;
		label?: string;
	} = $props();

	let enhanced = $state(false);
	let canvas = $state<HTMLCanvasElement>();
	let dataUrl = $state('');
	let hasStroke = $state(false);
	let drawing = false;
	let lastX = 0;
	let lastY = 0;

	const CANVAS_WIDTH = 560;
	const CANVAS_HEIGHT = 180;

	function resetCanvas() {
		if (!canvas) return;
		const ctx = canvas.getContext('2d');
		if (!ctx) return;
		ctx.fillStyle = '#ffffff';
		ctx.fillRect(0, 0, canvas.width, canvas.height);
		ctx.strokeStyle = '#111827';
		ctx.lineWidth = 2.6;
		ctx.lineCap = 'round';
		ctx.lineJoin = 'round';
		hasStroke = false;
		dataUrl = '';
	}

	onMount(() => {
		enhanced = true;
	});

	$effect(() => {
		if (canvas) resetCanvas();
	});

	function pointOf(event: PointerEvent) {
		const rect = canvas!.getBoundingClientRect();
		const scaleX = canvas!.width / Math.max(1, rect.width);
		const scaleY = canvas!.height / Math.max(1, rect.height);
		return {
			x: (event.clientX - rect.left) * scaleX,
			y: (event.clientY - rect.top) * scaleY
		};
	}

	function start(event: PointerEvent) {
		if (!canvas) return;
		event.preventDefault();
		canvas.setPointerCapture(event.pointerId);
		const point = pointOf(event);
		drawing = true;
		lastX = point.x;
		lastY = point.y;
		const ctx = canvas.getContext('2d');
		if (!ctx) return;
		ctx.beginPath();
		ctx.arc(point.x, point.y, 1.3, 0, Math.PI * 2);
		ctx.fillStyle = '#111827';
		ctx.fill();
		hasStroke = true;
	}

	function move(event: PointerEvent) {
		if (!drawing || !canvas) return;
		event.preventDefault();
		const point = pointOf(event);
		const ctx = canvas.getContext('2d');
		if (!ctx) return;
		ctx.beginPath();
		ctx.moveTo(lastX, lastY);
		ctx.lineTo(point.x, point.y);
		ctx.stroke();
		lastX = point.x;
		lastY = point.y;
	}

	function stop(event: PointerEvent) {
		if (!drawing || !canvas) return;
		drawing = false;
		if (canvas.hasPointerCapture(event.pointerId)) {
			canvas.releasePointerCapture(event.pointerId);
		}
		dataUrl = canvas.toDataURL('image/png');
	}
</script>

<div class="signature-pad">
	<span class="label">{label}</span>
	{#if enhanced}
		<input type="hidden" {name} value={dataUrl} />
		<canvas
			bind:this={canvas}
			width={CANVAS_WIDTH}
			height={CANVAS_HEIGHT}
			aria-label="{label} zeichnen"
			onpointerdown={start}
			onpointermove={move}
			onpointerup={stop}
			onpointercancel={stop}
		></canvas>
		<div class="pad-bar">
			<span class="muted small">
				{hasStroke
					? 'Unterschrift erfasst.'
					: 'Mit Finger, Stift oder Maus im Feld unterschreiben.'}
			</span>
			<button type="button" class="secondary small" onclick={resetCanvas} disabled={!hasStroke}>
				Löschen
			</button>
		</div>
	{/if}
	<noscript>
		<label class="fallback">
			Unterschrift als PNG hochladen
			<input type="file" name={fileName} accept="image/png" required />
			<span class="muted small">Ohne JavaScript lade hier ein PNG der Unterschrift hoch.</span>
		</label>
	</noscript>
</div>

<style>
	.signature-pad {
		display: grid;
		gap: 0.45rem;
	}
	.label {
		font-weight: 500;
		font-size: var(--text-sm);
	}
	canvas {
		display: block;
		width: 100%;
		max-width: 100%;
		height: auto;
		aspect-ratio: 560 / 180;
		border: 1px solid var(--color-border);
		border-radius: var(--radius);
		background: #fff;
		cursor: crosshair;
		touch-action: none;
	}
	.pad-bar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
	}
	.fallback {
		display: grid;
		gap: 0.35rem;
		font-size: var(--text-sm);
	}
</style>
