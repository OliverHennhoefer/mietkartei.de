<script lang="ts">
	import { onMount } from 'svelte';
	import Icon from '#lib/components/Icon.svelte';
	import { sources, type SourceLine } from '#lib/domain/portfolio-import.ts';

	let {
		file,
		pages,
		line,
		close
	}: {
		file: File;
		pages: number;
		line: SourceLine;
		close: () => void;
	} = $props();

	let dialog: HTMLDialogElement;
	let number = $derived(line.page);
	let loading = $state(true);
	let failed = $state(false);
	let image: HTMLCanvasElement;
	onMount(() => dialog.showModal());

	$effect(() => {
		let active = true;
		loading = true;
		failed = false;
		const page = number;
		import('#lib/portfolio-reader.ts')
			.then(({ originalPage }) => originalPage(file, page))
			.then(
				(canvas) => {
					if (!active) return;
					image.width = canvas.width;
					image.height = canvas.height;
					image.getContext('2d')!.drawImage(canvas, 0, 0);
					loading = false;
				},
				() => {
					if (active) failed = true;
				}
			);
		return () => {
			active = false;
		};
	});
</script>

<dialog
	bind:this={dialog}
	class="form-dialog mobile-fullscreen"
	aria-label="Original ansehen"
	onclose={close}
>
	<div class="dialog-head">
		<h2>{sources[line.source]}</h2>
		<button class="icon-button" type="button" aria-label="Schließen" onclick={() => dialog.close()}
			><Icon name="close" /></button
		>
	</div>
	<div class="toolbar">
		<button type="button" class="secondary small" disabled={number === 1} onclick={() => number--}
			>Zurück</button
		>
		<span aria-live="polite">Seite {number} von {pages}</span>
		<button
			type="button"
			class="secondary small"
			disabled={number === pages}
			onclick={() => number++}>Weiter</button
		>
	</div>
	{#if line.text && number === line.page}<p><mark class="highlight">{line.text}</mark></p>{/if}
	{#if failed}<p role="alert">
			Diese Seite lässt sich nicht anzeigen. Bitte öffne die Datei auf deinem Gerät.
		</p>
	{:else if loading}<p role="status">Die Seite wird geladen …</p>{/if}
	<div class="image" hidden={failed || loading}><canvas bind:this={image}></canvas></div>
</dialog>

<style>
	dialog {
		overflow-wrap: anywhere;
	}
	.image {
		overflow: auto;
		max-height: 65dvh;
	}
	canvas {
		width: 100%;
		min-width: 35rem;
		display: block;
	}
</style>
