<script lang="ts">
	import { onMount } from 'svelte';
	import { deserialize } from '$app/forms';
	import { goto, refreshAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { navigating, page } from '$app/state';
	import Alert from '#lib/components/Alert.svelte';
	import Badge from '#lib/components/Badge.svelte';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import PageHeader from '#lib/components/PageHeader.svelte';
	import { formatFileSize } from '#lib/domain/documents.ts';
	import type { OcrSession } from './recognize';
	import Review from './Review.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	let ready = $state(false);
	let dragging = $state(false);
	let pending = $state(false);
	const busy = $derived(pending || !!navigating.to);
	let editedRevision: string | undefined;
	let progress = $state('');
	let error = $state('');
	let notice = $state('');
	let fileInput = $state<HTMLInputElement>();
	let cameraInput = $state<HTMLInputElement>();

	onMount(() => {
		ready = true;
		return () => {
			ready = false;
		};
	});

	// The lock belongs to the page: saving a revision replaces the Review component.
	function beginWrite() {
		if (busy) return false;
		pending = true;
		error = '';
		notice = '';
		return true;
	}

	async function finishWrite(message?: string, action: 'upload' | 'save' | 'advance' = 'upload') {
		progress = '';
		try {
			if (!message || !ready || navigating.to) return;
			const current = data.current;
			if (action === 'advance') {
				// Drop the completed selection and refresh in the same navigation.
				await goto(resolve('/betriebskosten/belege/eingang'), { replace: true, refreshAll: true });
			} else if (
				action === 'upload' &&
				current &&
				current.revision === editedRevision &&
				page.url.searchParams.get('id') !== current.id
			) {
				// A new upload can change the first row. Keep the edited draft mounted.
				await goto(resolve(`/betriebskosten/belege/eingang?id=${encodeURIComponent(current.id)}`), {
					replace: true,
					reset: false,
					refreshAll: true
				});
			} else {
				await refreshAll();
			}
			notice = message;
		} catch {
			error = 'Gespeichert. Bitte lade den Belegeingang neu.';
		} finally {
			pending = false;
		}
	}

	async function uploadFiles(files: FileList | File[]) {
		const list = Array.from(files);
		if (!list.length || !beginWrite()) return;
		let session: OcrSession | undefined;
		let accepted = 0;
		const failures: string[] = [];
		try {
			// Load the PDF and OCR workers only in browser events. A static import also
			// packages their scripts as Cloudflare server modules.
			const { createOcrSession, receiptForm } = await import('./recognize');
			session = createOcrSession();
			for (const [index, file] of list.entries()) {
				const prefix = list.length > 1 ? `(${index + 1}/${list.length}) ` : '';
				const form = await receiptForm(
					file,
					(message) => (progress = `${prefix}${file.name}: ${message}`),
					session
				);
				const response = await fetch('?/upload', { method: 'POST', body: form });
				const result = deserialize(await response.text());
				if (result.type === 'success') {
					accepted += 1;
				} else {
					const reason = result.type === 'failure' ? result.data?.error : undefined;
					failures.push(`${file.name}: ${String(reason ?? 'Fehler beim Hochladen.')}`);
				}
			}
		} catch {
			failures.push('Die Verarbeitung wurde unterbrochen. Bitte prüfe den Belegeingang.');
		} finally {
			if (fileInput) fileInput.value = '';
			if (cameraInput) cameraInput.value = '';
			error = failures.join(' ');
			const message =
				accepted === 1 ? '1 Datei zur Prüfung gespeichert.' : `${accepted} Dateien gespeichert.`;
			try {
				await session?.dispose();
			} finally {
				await finishWrite(accepted ? message : undefined);
			}
		}
	}

	async function takeExisting(doc: PageProps['data']['loose'][number]) {
		if (!beginWrite()) return;
		let message: string | undefined;
		try {
			const { receiptForm } = await import('./recognize');
			const form = await receiptForm(doc, (message) => (progress = `${doc.name}: ${message}`));
			const response = await fetch('?/upload', { method: 'POST', body: form });
			const result = deserialize(await response.text());
			if (result.type === 'success') {
				message = 'Dokument in den Belegeingang übernommen.';
			} else {
				error = String(
					(result.type === 'failure' ? result.data?.error : undefined) ??
						'Das Dokument konnte nicht übernommen werden.'
				);
			}
		} catch {
			error = 'Das Dokument konnte nicht übernommen werden. Bitte versuche es erneut.';
		} finally {
			await finishWrite(message);
		}
	}
</script>

<PageHeader
	title="Belegeingang"
	back={{ href: '/betriebskosten/belege', label: 'Belege' }}
	lead="Lade Rechnungen als PDF, Foto oder E-Rechnung hoch. Text und Texterkennung laufen lokal in deinem Browser."
/>

<div
	class="card dropzone"
	class:dragging
	role="region"
	aria-label="Rechnungen hochladen"
	ondragover={(event) => {
		event.preventDefault();
		dragging = true;
	}}
	ondragleave={() => (dragging = false)}
	ondrop={(event) => {
		event.preventDefault();
		dragging = false;
		if (event.dataTransfer?.files.length) void uploadFiles(event.dataTransfer.files);
	}}
>
	<p>
		PDF, JPG, PNG, WebP oder Rechnungs-XML (UBL/CII/ZUGFeRD) bis {formatFileSize(10 * 1024 * 1024)} hierher
		ziehen oder auswählen.
	</p>
	<div class="toolbar">
		<label class="button secondary">
			Dateien auswählen
			<input
				bind:this={fileInput}
				class="visually-hidden"
				type="file"
				multiple
				accept=".pdf,.jpg,.jpeg,.png,.webp,.xml,application/pdf,image/jpeg,image/png,image/webp,application/xml,text/xml"
				disabled={!ready || busy}
				onchange={(event) => {
					if (event.currentTarget.files?.length) void uploadFiles(event.currentTarget.files);
				}}
			/>
		</label>
		<label class="button secondary">
			Foto aufnehmen
			<input
				bind:this={cameraInput}
				class="visually-hidden"
				type="file"
				accept="image/*"
				capture="environment"
				disabled={!ready || busy}
				onchange={(event) => {
					if (event.currentTarget.files?.length) void uploadFiles(event.currentTarget.files);
				}}
			/>
		</label>
		{#if progress}<span role="status">{progress}</span>{/if}
	</div>
	{#if error}<Alert tone="danger"><p>{error}</p></Alert>{/if}
	{#if notice}<p role="status">{notice}</p>{/if}
</div>

{#if data.loose.length}
	<details class="card loose">
		<summary>Aus Dokumente übernehmen ({data.loose.length})</summary>
		<ul>
			{#each data.loose as doc (doc.id)}
				<li>
					<span>{doc.name}</span>
					<button
						type="button"
						class="secondary small"
						disabled={!ready || busy}
						onclick={() => takeExisting(doc)}
					>
						Übernehmen
					</button>
				</li>
			{/each}
		</ul>
	</details>
{/if}

{#if data.queue.length > 0 && data.current}
	<nav class="queue" aria-label="Offene Rechnungen" inert={pending}>
		{#each data.queue as item (item.id)}
			<a
				class="queue-item"
				class:active={item.id === data.current.id}
				href="/betriebskosten/belege/eingang?id={encodeURIComponent(item.id)}"
			>
				<strong>{item.supplier || item.name}</strong>
				<span class="muted small">
					{#if item.total}{item.total} € ·
					{/if}<Badge icon={false}>{item.source}</Badge>
				</span>
			</a>
		{/each}
	</nav>

	<fieldset
		disabled={busy}
		aria-label="Rechnung prüfen"
		oninput={() => (editedRevision = data.current?.revision)}
	>
		{#key data.current.id + ':' + data.current.revision}
			<Review
				current={data.current}
				properties={data.properties}
				categories={data.categories}
				keys={data.keys}
				circles={data.circles}
				aiExtraction={data.aiExtraction}
				onstart={beginWrite}
				onfinish={finishWrite}
			/>
		{/key}
	</fieldset>
{:else}
	<EmptyState
		title="Keine offenen Rechnungen"
		text="Lade oben eine Rechnung hoch oder übernimm ein noch nicht zugeordnetes Dokument."
	/>
{/if}

<style>
	fieldset {
		display: contents;
	}
	.dropzone {
		border-style: dashed;
		margin-bottom: 1.5rem;
	}
	.dropzone.dragging {
		border-color: var(--color-accent);
	}
	.loose {
		margin-bottom: 1.5rem;
	}
	.loose summary {
		cursor: pointer;
		font-weight: 600;
	}
	.loose ul {
		list-style: none;
		padding: 0;
		margin: 0.75rem 0 0;
		display: grid;
		gap: 0.5rem;
	}
	.loose li {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 1rem;
	}
	.queue {
		display: flex;
		gap: 0.75rem;
		overflow-x: auto;
		margin-bottom: 1.25rem;
		padding-bottom: 0.25rem;
	}
	.queue-item {
		display: grid;
		gap: 0.25rem;
		padding: 0.65rem 0.9rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius);
		text-decoration: none;
		color: inherit;
		background: var(--color-surface);
		white-space: nowrap;
	}
	.queue-item.active {
		border-color: var(--color-accent);
		box-shadow: inset 0 0 0 1px var(--color-accent);
	}
</style>
