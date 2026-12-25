<script lang="ts">
	import { onMount } from 'svelte';
	import type { PDFDocumentProxy } from 'pdfjs-dist';
	import { showPdfPage } from '#lib/association-pdf.ts';
	import type { SourceLine } from '#lib/domain/association-import.ts';
	import Icon from '#lib/components/Icon.svelte';

	let { pdf, source, close }: { pdf: PDFDocumentProxy; source: SourceLine; close: () => void } =
		$props();
	let dialog: HTMLDialogElement;
	let canvas = $state<HTMLCanvasElement>();
	let marker = $state<HTMLElement>();
	let problem = $state(false);
	let ready = $state(false);

	onMount(() => {
		dialog.showModal();
		showPdfPage(pdf, source.page, canvas!)
			.then(() => {
				ready = true;
				marker?.scrollIntoView({ block: 'center' });
			})
			.catch(() => (problem = true));
	});
</script>

<dialog bind:this={dialog} onclose={close} aria-label="Fundstelle im Original">
	<div class="dialog-head">
		<strong>Original · Seite {source.page} von {pdf.numPages}</strong>
		<button
			type="button"
			class="icon-button"
			aria-label="Vorschau schließen"
			onclick={() => dialog.close()}><Icon name="close" /></button
		>
	</div>
	<p>{source.text}</p>
	{#if problem}
		<p role="alert">Diese Seite lässt sich nicht anzeigen. Bitte prüfe sie in deiner PDF-Datei.</p>
	{:else}
		{#if !ready}<p role="status">Seite wird geladen …</p>{/if}
		<div class="scroll">
			<div class="sheet">
				<canvas bind:this={canvas} aria-label="Seite {source.page} der Hausgeldabrechnung"></canvas>
				<span
					bind:this={marker}
					style:top={source.top * 100 + '%'}
					style:height={source.height * 100 + '%'}
				></span>
			</div>
		</div>
	{/if}
</dialog>

<style>
	dialog {
		width: min(56rem, 96vw);
		max-width: none;
		padding: 1.25rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius);
		background: var(--color-surface);
		color: var(--color-text);
	}
	dialog::backdrop {
		background: rgb(0 0 0 / 45%);
	}
	.dialog-head {
		margin: 0;
	}
	p {
		font-size: var(--text-sm);
		overflow-wrap: anywhere;
	}
	.scroll {
		max-height: 65dvh;
		overflow: auto;
		border: 1px solid var(--color-border);
	}
	.sheet {
		position: relative;
		min-width: 36rem;
	}
	canvas {
		display: block;
		width: 100%;
	}
	span {
		position: absolute;
		inset-inline: 0;
		background: rgb(255 210 0 / 32%);
		border-block: 1px solid #ca9500;
	}
</style>
