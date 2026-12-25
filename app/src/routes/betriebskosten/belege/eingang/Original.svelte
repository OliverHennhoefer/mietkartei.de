<script lang="ts">
	import { untrack } from 'svelte';
	import {
		regionLabels,
		type Target,
		type Regions,
		type Region,
		type Marks
	} from '#lib/domain/receipt-rules.ts';
	import { targets, readSelection, type Template } from './text-layout';
	let {
		url,
		pdf,
		marks,
		regions,
		focus = $bindable(),
		descriptionPosition,
		templates,
		readOnly,
		onchoose
	}: {
		url: string;
		pdf: boolean;
		marks: Marks;
		regions: Regions;
		focus: Target;
		descriptionPosition?: number;
		templates: (Template & { id: string })[];
		readOnly: boolean;
		onchoose: (key: Target, value: string, r: Region) => void;
	} = $props();
	let target = $state<Target>(untrack(() => focus));
	let index = $state(1);
	let pages = $state(1);
	let canvas = $state<HTMLCanvasElement>();
	let source = $state.raw<Blob>();
	let loading = $state(true);
	let failed = $state(false);
	let selecting = $state(false);
	let start = $state<{ x: number; y: number }>();
	let area = $state<Region>();
	let progress = $state('');
	let result = $state('');
	let raw = $state('');
	let template = $state('');
	let sheet = $state<HTMLDivElement>();
	let marker = $state<HTMLSpanElement>();
	let scale = $state(1);
	// Bring the evidence into view without moving the form or changing keyboard focus.
	$effect(() => {
		const panel = sheet,
			point = marker;
		if (loading || selecting || !panel || !point || !scale || !highlight) return;
		const frame = requestAnimationFrame(() => {
			const relative = point.getBoundingClientRect();
			const bounds = panel.getBoundingClientRect();
			if (relative.top < bounds.top || relative.bottom > bounds.bottom)
				panel.scrollTop += relative.top - bounds.top - panel.clientHeight / 2;
			if (relative.left < bounds.left || relative.right > bounds.right)
				panel.scrollLeft += relative.left - bounds.left - panel.clientWidth / 2;
		});
		return () => cancelAnimationFrame(frame);
	});
	const selected = $derived(templates.find((t) => t.id === template));
	const mark = $derived(regions[target] ?? marks[target]);
	const highlight = $derived(selecting ? area : mark);
	const working = $derived(!!progress || loading);
	function choose(key: Target) {
		target = key;
		area = undefined;
		selecting = false;
		raw = '';
		result = '';
		index = regions[key]?.page ?? marks[key]?.page ?? 1;
	}
	$effect(() => {
		const key = focus;
		untrack(() => {
			if (!progress) choose(key);
		});
	});
	$effect(() => {
		const request = new AbortController();
		fetch(url, { signal: request.signal })
			.then((response) => {
				if (!response.ok) throw new Error();
				return response.blob();
			})
			.then((blob) => {
				source = blob;
			})
			.catch(() => {
				if (!request.signal.aborted) failed = true;
			});
		return () => request.abort();
	});
	$effect(() => {
		const file = source,
			output = canvas,
			current = index;
		if (!file || !output) return;
		let active = true;
		loading = true;
		import('./recognize')
			.then((m) => m.previewPage(file, pdf, current))
			.then(({ image, pages: total }) => {
				if (!active) return;
				pages = total;
				output.width = image.width;
				output.height = image.height;
				output.getContext('2d')!.drawImage(image, 0, 0);
				loading = false;
			})
			.catch(() => {
				if (active) {
					failed = true;
					loading = false;
				}
			});
		return () => {
			active = false;
		};
	});
	function point(e: PointerEvent) {
		const bounds = canvas!.getBoundingClientRect();
		return {
			x: Math.min(1, Math.max(0, (e.clientX - bounds.left) / bounds.width)),
			y: Math.min(1, Math.max(0, (e.clientY - bounds.top) / bounds.height))
		};
	}
	function begin(e: PointerEvent) {
		if (!selecting || working || !canvas) return;
		(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
		start = point(e);
		area = undefined;
		raw = '';
		result = '';
	}
	function draw(e: PointerEvent) {
		if (!start) return;
		const { x, y } = point(e);
		area = {
			page: index,
			x: Math.min(x, start.x),
			y: Math.min(y, start.y),
			w: Math.abs(x - start.x),
			h: Math.abs(y - start.y)
		};
	}
	function adjust(e: KeyboardEvent) {
		if (!selecting || !area || !e.key.startsWith('Arrow') || working) return;
		e.preventDefault();
		const dx = e.key === 'ArrowRight' ? 0.01 : e.key === 'ArrowLeft' ? -0.01 : 0;
		const dy = e.key === 'ArrowDown' ? 0.01 : e.key === 'ArrowUp' ? -0.01 : 0;
		if (e.shiftKey) {
			area.w = Math.min(1 - area.x, Math.max(0.01, area.w + dx));
			area.h = Math.min(1 - area.y, Math.max(0.01, area.h + dy));
		} else {
			area.x = Math.max(0, Math.min(1 - area.w, area.x + dx));
			area.y = Math.max(0, Math.min(1 - area.h, area.y + dy));
		}
		raw = '';
		result = '';
	}
	function propose() {
		const r = selected?.regions[target] ?? mark;
		if (r) index = r.page;
		area = r
			? { page: r.page, x: r.x, y: r.y, w: r.w, h: r.h }
			: { page: index, x: 0.15, y: 0.4, w: 0.7, h: 0.1 };
		selecting = true;
		raw = '';
		result = '';
	}
	async function scan() {
		if (!area || !canvas || working) return;
		progress = 'Bereich wird gelesen';
		raw = '';
		result = '';
		try {
			const { refine } = await import('./recognize');
			const text = await refine(canvas, area, (p) => (progress = p));
			result = readSelection(target, text);
			raw = text || 'Kein Text erkannt. Ziehe einen neuen Rahmen oder trage den Wert von Hand ein.';
		} catch {
			raw = 'Erkennung fehlgeschlagen. Du kannst den Wert selbst eintragen.';
		} finally {
			progress = '';
		}
	}
</script>

{#if failed}
	<p class="muted">Markierungen sind für diese Datei nicht verfügbar. Öffne das Original oben.</p>
	{#if pdf}<iframe src={url} title="Originalrechnung"></iframe>{:else}<img
			src={url}
			alt="Originalrechnung"
		/>{/if}
{:else}
	<div class="tools">
		{#if pages > 1}<button
				type="button"
				class="secondary small"
				aria-label="Vorige Seite"
				disabled={index <= 1 || working}
				onclick={() => {
					index--;
					selecting = false;
				}}>‹</button
			>
			<span>{index} / {pages}</span>
			<button
				type="button"
				class="secondary small"
				aria-label="Nächste Seite"
				disabled={index === pages || working}
				onclick={() => {
					index++;
					selecting = false;
				}}>›</button
			>{/if}
		<button type="button" class="secondary small" onclick={() => (scale = scale === 1 ? 1.8 : 1)}
			>{scale === 1 ? 'Vergrößern' : 'Einpassen'}</button
		>
		{#if !readOnly}
			<select
				aria-label="Feld im Original"
				value={target}
				disabled={!!progress}
				onchange={(e) => (focus = e.currentTarget.value as Target)}
			>
				{#each targets.filter((k) => k !== 'address') as key (key)}<option value={key}
						>{regionLabels[key]}</option
					>{/each}
			</select>
			<button
				type="button"
				class="secondary small"
				disabled={working}
				onclick={() => (selecting ? choose(target) : propose())}
				>{selecting ? 'Abbrechen' : 'Bereich markieren'}</button
			>
		{/if}
	</div>
	{#if selecting}
		<div class="help">
			Rahmen um den Wert ziehen. Mit Pfeiltasten verschieben, mit Umschalt und Pfeiltasten die Größe
			ändern.
			{#if templates.some((t) => t.regions[target])}
				<select
					aria-label="Gespeicherten Bereich laden"
					value={template}
					disabled={working}
					onchange={(e) => {
						template = e.currentTarget.value;
						propose();
					}}
				>
					<option value="">Eigene Markierung</option>
					{#each templates.filter((t) => t.regions[target]) as t (t.id)}<option value={t.id}
							>{t.supplier} · {t.description}</option
						>{/each}
				</select>
			{/if}
		</div>
	{:else if marks[target]?.confidence !== undefined && (marks[target]?.confidence ?? 100) < 80}
		<p class="help">
			Unsicher gelesen · Bitte {regionLabels[target]} mit dem Original vergleichen.
		</p>
	{/if}
	{#if loading}<p class="help" role="status">Original wird geladen …</p>{/if}
	<div class="paper" bind:this={sheet} class:loading>
		<button
			class="viewer"
			class:selecting
			style:width={scale * 100 + '%'}
			type="button"
			tabindex={selecting ? 0 : -1}
			aria-label="Markierung im Original"
			onpointerdown={begin}
			onpointermove={draw}
			onpointerup={() => (start = undefined)}
			onpointercancel={() => (start = undefined)}
			onkeydown={adjust}
		>
			<canvas bind:this={canvas}></canvas>
			{#if highlight?.page === index}
				<span
					class="box"
					bind:this={marker}
					style:left={highlight.x * 100 + '%'}
					style:top={highlight.y * 100 + '%'}
					style:width={highlight.w * 100 + '%'}
					style:height={highlight.h * 100 + '%'}
				></span>
			{/if}
		</button>
	</div>
	{#if selecting && !readOnly}
		<div class="tools">
			<button
				type="button"
				class="small secondary"
				disabled={working || !area || area.w < 0.004 || area.h < 0.004}
				onclick={scan}>Bereich auslesen</button
			>
			<span role="status">{progress}</span>
		</div>
		{#if raw}
			{#if !result}<p class="help">{raw}</p>{/if}
			<div class="tools">
				<label
					>Vorschlag für {regionLabels[target]}{target === 'description' && descriptionPosition
						? ' · Position ' + descriptionPosition
						: ''}<input
						bind:value={result}
						maxlength={target === 'number' ? 100 : 200}
						type={['date', 'start', 'end'].includes(target) ? 'date' : 'text'}
					/></label
				>
				<button
					type="button"
					class="small"
					disabled={!result.trim() || working}
					onclick={() => {
						if (area) {
							onchoose(target, result.trim(), area);
							selecting = false;
						}
					}}>Wert übernehmen</button
				>
			</div>
		{/if}
	{/if}
{/if}

<style>
	.tools {
		display: flex;
		align-items: center;
		gap: 0.45rem;
		flex-wrap: wrap;
		margin: 0.6rem 0;
		font-size: var(--text-sm);
	}
	.tools select,
	select,
	input {
		width: auto;
		max-width: 100%;
		min-width: 0;
		font-size: var(--text-sm);
	}
	.tools label {
		min-width: 0;
		display: grid;
		gap: 0.25rem;
	}
	.help {
		margin: 0.65rem 0;
		font-size: var(--text-sm);
	}
	.paper {
		overflow: auto;
		max-height: 58vh;
		background: white;
	}
	.loading {
		display: none;
	}
	button.viewer {
		position: relative;
		display: block;
		padding: 0;
		border: 0;
		border-radius: 0;
		max-width: none;
		min-height: 0;
		line-height: 0;
		cursor: default;
		background: white;
		box-shadow: none;
	}
	button.viewer.selecting {
		cursor: crosshair;
		touch-action: none;
	}
	canvas {
		display: block;
		width: 100%;
		height: auto;
	}
	.box {
		position: absolute;
		background: rgb(245 187 42 / 0.3);
		outline: 2px solid #a36900;
		outline-offset: 1px;
		pointer-events: none;
	}
	.selecting .box {
		outline: 2px dashed #13705a;
		background: rgb(75 200 150 / 0.22);
	}
	iframe,
	img {
		width: 100%;
		height: 50vh;
		object-fit: contain;
		border: 0;
	}
</style>
