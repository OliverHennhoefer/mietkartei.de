<script lang="ts">
	import type { PDFDocumentProxy } from 'pdfjs-dist';
	import { onMount } from 'svelte';
	import Icon from '#lib/components/Icon.svelte';
	import { storedMimeType } from '#lib/domain/documents.ts';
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
	let pdfDoc = $state.raw<PDFDocumentProxy>();
	onMount(() => dialog.showModal());

	$effect(() => {
		const currentFile = file;
		let active = true;
		let destroyPdf: (() => Promise<void>) | undefined;
		pdfDoc = undefined;
		loading = true;
		failed = false;

		(async () => {
			const header = new Uint8Array(await currentFile.slice(0, 16).arrayBuffer());
			const isPdf = storedMimeType('application/pdf', header) === 'application/pdf';
			const { openPdf, renderImageToCanvas } = await import('#lib/pdf-reader.ts');
			if (!active) return;
			if (isPdf) {
				const opened = await openPdf(currentFile);
				if (!active) {
					await opened.destroy();
					return;
				}
				destroyPdf = opened.destroy;
				pdfDoc = opened.document;
			} else {
				const canvas = await renderImageToCanvas(currentFile);
				if (!active) return;
				image.width = canvas.width;
				image.height = canvas.height;
				image.getContext('2d')!.drawImage(canvas, 0, 0);
				loading = false;
			}
		})().catch(() => {
			if (active) failed = true;
		});

		return () => {
			active = false;
			pdfDoc = undefined;
			void destroyPdf?.();
		};
	});

	$effect(() => {
		const doc = pdfDoc;
		const page = number;
		if (!doc) return;
		let active = true;
		const controller = new AbortController();
		loading = true;
		failed = false;
		import('#lib/pdf-reader.ts')
			.then(({ renderPdfPage }) =>
				renderPdfPage(doc, page, { canvas: image, signal: controller.signal })
			)
			.then(
				() => {
					if (active) loading = false;
				},
				() => {
					if (active) failed = true;
				}
			);
		return () => {
			active = false;
			controller.abort();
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
		<span aria-live="polite">Seite {number} von {Math.max(1, pages)}</span>
		<button
			type="button"
			class="secondary small"
			disabled={number >= Math.max(1, pages)}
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
