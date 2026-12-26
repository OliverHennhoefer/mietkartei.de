<script lang="ts">
	import { onMount, tick } from 'svelte';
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
	let enlarged = $state(false);
	const range = $derived(source.amountRange);

	async function toggleSize() {
		enlarged = !enlarged;
		await tick();
		marker?.scrollIntoView({ block: 'center', inline: 'nearest' });
	}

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
	<div class="extract">
		<p>
			{#if range}
				{source.text.slice(0, range.start)}<mark>{source.text.slice(range.start, range.end)}</mark
				>{source.text.slice(range.end)}
			{:else}
				{source.text}
			{/if}
		</p>
		{#if ready}
			<button class="secondary small" type="button" onclick={toggleSize}>
				{enlarged ? 'Seitenbreite' : 'Vergrößern'}
			</button>
		{/if}
	</div>
	{#if problem}
		<p role="alert">Diese Seite lässt sich nicht anzeigen. Bitte prüfe sie in deiner PDF-Datei.</p>
	{:else}
		{#if !ready}<p role="status">Seite wird geladen …</p>{/if}
		<div class="scroll">
			<div class="sheet" class:enlarged>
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
	.extract {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
		margin-block: 0.75rem;
	}
	.extract p {
		flex: 1 1 15rem;
		margin: 0;
	}
	mark {
		background: #ffea93;
		color: #211b06;
		font-weight: 600;
		white-space: nowrap;
	}
	.scroll {
		max-height: 65dvh;
		overflow: auto;
		border: 1px solid var(--color-border);
	}
	.sheet {
		position: relative;
	}
	.enlarged {
		width: max(160%, 42rem);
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
