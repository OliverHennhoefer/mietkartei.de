<script lang="ts">
	import { onMount } from 'svelte';

	// Progressive-enhancement signature pad: captures a touch, stylus or mouse signature on an
	// HTML5 canvas as a high-resolution PNG data URL with a white background (safe for PDF
	// embedding). An accessible PNG upload fallback inside <details> is available to all users
	// (keyboard, assistive tech, and browsers without JavaScript).
	let {
		name = 'signatureData',
		fileName = 'signatureFile',
		label = 'Unterschrift',
		hasSignature = $bindable(false)
	}: {
		/** Hidden field name carrying the PNG data URL when drawn on the canvas. */
		name?: string;
		/** File input name used in the accessible PNG upload fallback. */
		fileName?: string;
		label?: string;
		/** Bindable flag so the parent dialog can disable submit until a stroke or file exists. */
		hasSignature?: boolean;
	} = $props();

	let enhanced = $state(false);
	let canvas = $state<HTMLCanvasElement>();
	let fileInput = $state<HTMLInputElement>();
	let dataUrl = $state('');
	let hasStroke = $state(false);
	let hasFile = $state(false);
	let activePointerId: number | null = null;
	let lastX = 0;
	let lastY = 0;

	const CANVAS_WIDTH = 1120;
	const CANVAS_HEIGHT = 360;
	const STROKE_WIDTH = 5.2;

	$effect(() => {
		hasSignature = hasStroke || hasFile;
	});

	function resetCanvas() {
		if (!canvas) return;
		const ctx = canvas.getContext('2d');
		if (!ctx) return;
		ctx.fillStyle = '#ffffff';
		ctx.fillRect(0, 0, canvas.width, canvas.height);
		ctx.strokeStyle = '#111827';
		ctx.lineWidth = STROKE_WIDTH;
		ctx.lineCap = 'round';
		ctx.lineJoin = 'round';
		hasStroke = false;
		dataUrl = '';
		activePointerId = null;
	}

	onMount(() => {
		enhanced = true;
	});

	$effect(() => {
		if (!canvas) return;
		resetCanvas();
		const form = canvas.closest('form');
		const handleReset = () => {
			// Re-sync hidden dataUrl if the browser clears form inputs while leaving canvas pixels intact.
			if (hasStroke && canvas) {
				const preserved = canvas.toDataURL('image/png');
				queueMicrotask(() => {
					dataUrl = preserved;
				});
			}
		};
		form?.addEventListener('reset', handleReset);
		return () => form?.removeEventListener('reset', handleReset);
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
		if (!canvas || !event.isPrimary) return;
		if (event.pointerType === 'mouse' && event.button !== 0) return;
		if (activePointerId !== null) return;
		event.preventDefault();
		activePointerId = event.pointerId;
		canvas.setPointerCapture(event.pointerId);
		const point = pointOf(event);
		lastX = point.x;
		lastY = point.y;
		const ctx = canvas.getContext('2d');
		if (!ctx) return;
		ctx.beginPath();
		ctx.arc(point.x, point.y, STROKE_WIDTH / 2, 0, Math.PI * 2);
		ctx.fillStyle = '#111827';
		ctx.fill();
		hasStroke = true;
		if (fileInput?.value) {
			fileInput.value = '';
			hasFile = false;
		}
	}

	function move(event: PointerEvent) {
		if (activePointerId !== event.pointerId || !canvas) return;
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
		if (activePointerId !== event.pointerId || !canvas) return;
		activePointerId = null;
		if (canvas.hasPointerCapture(event.pointerId)) {
			canvas.releasePointerCapture(event.pointerId);
		}
		dataUrl = canvas.toDataURL('image/png');
	}

	function onFileChange() {
		const selected = Boolean(fileInput?.files?.length);
		hasFile = selected;
		if (selected && hasStroke) resetCanvas();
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
					: hasFile
						? 'PNG-Datei ausgewählt.'
						: 'Mit Finger, Stift oder Maus im Feld unterschreiben.'}
			</span>
			<button type="button" class="secondary small" onclick={resetCanvas} disabled={!hasStroke}>
				Löschen
			</button>
		</div>
	{/if}
	<details class="fallback-details" open={!enhanced}>
		<summary class="small">Unterschrift stattdessen als PNG-Datei hochladen</summary>
		<label class="fallback">
			PNG-Datei
			<input
				bind:this={fileInput}
				type="file"
				name={fileName}
				accept="image/png"
				onchange={onFileChange}
			/>
			<span class="muted small">Alternative für Tastatur, Hilfsmittel oder ohne JavaScript.</span>
		</label>
	</details>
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
	.fallback-details summary {
		cursor: pointer;
		color: var(--color-muted);
	}
	.fallback {
		display: grid;
		gap: 0.35rem;
		font-size: var(--text-sm);
		margin-top: 0.45rem;
	}
</style>
