<script lang="ts">
	import Field from './Field.svelte';
	import DocumentCostItems from './DocumentCostItems.svelte';
	import DocumentCategoryField from './DocumentCategoryField.svelte';
	import { enhance } from '$app/forms';
	import type { Snippet } from 'svelte';
	import {
		MAX_CLIENT_EXTRACTED_PAGES_BYTES,
		MAX_DOCUMENT_PAGE_CHARS,
		MAX_DOCUMENT_TEXT_PAGES,
		type DocumentLinkOptions,
		type ExtractedDocumentPage
	} from '../domain/documents';

	// The upload form of /dokumente and of a lease's Dokumente tab. With `options` it offers the
	// link selects (property, lease, tenant); without, the page fixes the links itself and passes
	// its hidden inputs as children. `errors` and `values` come from a failed action.
	let {
		action,
		errors,
		values,
		options,
		uploaded,
		children
	}: {
		action: string;
		errors?: Partial<Record<string, string>>;
		values?: Record<string, string>;
		options?: DocumentLinkOptions;
		/** The name of the document the last submit stored, shown as a status line. */
		uploaded?: string;
		children?: Snippet;
	} = $props();

	// MultiSelect holds its own state. Reset it with the native file input after a successful upload.
	let selectionVersion = $state(0);
	let extractedPagesJson = $state('');
	let extracting = $state(false);
	let extractionRun = 0;

	async function extractPdfPages(file: File | undefined) {
		const run = ++extractionRun;
		extractedPagesJson = '';
		if (!file || (file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name))) {
			extracting = false;
			return;
		}
		extracting = true;
		try {
			const { withPdf, extractPageLines } = await import('#lib/pdf-reader.ts');
			const encoder = new TextEncoder();
			// Omit maxPages so PDFs longer than 100 pages still upload and index pages 1–100.
			const pages = await withPdf(file, async (pdf) => {
				const count = Math.min(pdf.numPages, MAX_DOCUMENT_TEXT_PAGES);
				const collected: ExtractedDocumentPage[] = [];
				let payloadBytes = 2; // "[]"
				for (let pageNumber = 1; pageNumber <= count; pageNumber++) {
					if (run !== extractionRun) return [];
					const page = await pdf.getPage(pageNumber);
					try {
						const { lines } = await extractPageLines(page, pageNumber);
						const content = lines
							.map((line) => line.text)
							.join('\n')
							.slice(0, MAX_DOCUMENT_PAGE_CHARS)
							.trim();
						if (!content) continue;
						const entry: ExtractedDocumentPage = { page: pageNumber, content };
						const entryBytes =
							encoder.encode(JSON.stringify(entry)).byteLength + (collected.length > 0 ? 1 : 0);
						if (payloadBytes + entryBytes > MAX_CLIENT_EXTRACTED_PAGES_BYTES) break;
						payloadBytes += entryBytes;
						collected.push(entry);
					} finally {
						page.cleanup();
					}
				}
				return collected;
			});
			if (run === extractionRun && pages.length > 0) {
				extractedPagesJson = JSON.stringify(pages);
			}
		} catch {
			// Fall back to server-side extraction when the browser cannot read a PDF (e.g. encrypted).
			if (run === extractionRun) extractedPagesJson = '';
		} finally {
			if (run === extractionRun) extracting = false;
		}
	}

	const selects = $derived(
		options
			? [
					{ name: 'propertyId', label: 'Objekt', options: options.properties },
					{ name: 'leaseId', label: 'Mietvertrag', options: options.leases },
					{ name: 'tenantId', label: 'Mieter', options: options.tenants }
				]
			: []
	);
</script>

<form
	method="POST"
	{action}
	enctype="multipart/form-data"
	class="card"
	aria-label="Dokument hochladen"
	onreset={() => {
		selectionVersion++;
		extractionRun++;
		extractedPagesJson = '';
		extracting = false;
	}}
	use:enhance
>
	{#if children}{@render children()}{/if}
	<input type="hidden" name="extractedPages" value={extractedPagesJson} />
	<label class="form-wide">
		Datei
		<input
			type="file"
			name="file"
			aria-invalid={errors?.file ? 'true' : undefined}
			onchange={(event) => extractPdfPages(event.currentTarget.files?.[0])}
			required
		/>
		{#if errors?.file}
			<span class="error">{errors.file}</span>
		{:else}
			<span class="muted small">Höchstens 10 MB.</span>
		{/if}
	</label>
	<Field label="Name (optional)" error={errors?.name}>
		<input
			name="name"
			defaultValue={values?.name ?? ''}
			placeholder="sonst der Dateiname"
			aria-invalid={errors?.name ? 'true' : undefined}
		/>
	</Field>
	<DocumentCategoryField value={values?.category} error={errors?.category} />
	{#each selects as select (select.name)}
		<Field label={select.label} error={errors?.[select.name]}>
			<select name={select.name} aria-invalid={errors?.[select.name] ? 'true' : undefined}>
				<option value="">Keine Verknüpfung</option>
				{#each select.options as option (option.id)}
					<option value={option.id} selected={values?.[select.name] === option.id}>
						{option.label}
					</option>
				{/each}
			</select>
		</Field>
	{/each}
	{#if options}{#key selectionVersion}<DocumentCostItems options={options.costItems} />{/key}{/if}
	<div class="form-actions">
		<button type="submit" disabled={extracting}>Hochladen</button>
		{#if extracting}
			<span class="muted small" role="status">Text wird für die Suche vorbereitet…</span>
		{:else if uploaded}
			<span role="status">„{uploaded}“ wurde hochgeladen.</span>
		{/if}
	</div>
</form>
