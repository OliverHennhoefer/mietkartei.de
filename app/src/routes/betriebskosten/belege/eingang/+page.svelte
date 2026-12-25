<script lang="ts">
	import { deserialize, enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import Alert from '#lib/components/Alert.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import { formatCents, parseCents } from '#lib/money.ts';
	import Review from './Review.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	let chooser = $state<HTMLInputElement>();
	let camera = $state<HTMLInputElement>();
	let progress = $state('');
	let dirty = $state(false);
	let over = $state(false);
	let messages = $state<{ name: string; text: string; error: boolean; item?: string }[]>([]);
	const readOnly = $derived(data.role === 'viewer');
	const uploadTypes = '.xml,application/pdf,image/jpeg,image/png,image/webp';

	async function upload(files: File[], documentId?: string) {
		if (progress || readOnly) return;
		if (dirty) {
			messages = [
				{
					name: '',
					text: 'Speichere bitte zuerst deine Änderungen am geöffneten Entwurf.',
					error: true
				}
			];
			return;
		}
		messages = [];
		let added = 0;
		for (const [index, file] of files.entries()) {
			const status = (text: string) =>
				(progress = `${index + 1} von ${files.length} · ${file.name} · ${text}`);
			status('Vorbereiten');
			if (file.size > 10 * 1024 * 1024 || !file.size) {
				messages.push({
					name: file.name,
					text: file.size ? 'Datei größer als 10 MB.' : 'Die Datei ist leer.',
					error: true
				});
				continue;
			}
			try {
				const body = new FormData();
				if (documentId) body.set('documentId', documentId);
				else body.set('file', file);
				if (!/\.xml$/i.test(file.name)) {
					const { recognize } = await import('./recognize');
					body.set('suggestion', JSON.stringify(await recognize(file, status, data.templates)));
				}
				status('Speichern');
				const response = await fetch('?/upload', {
					method: 'POST',
					body,
					headers: { 'x-sveltekit-action': 'true', accept: 'application/json' }
				});
				const result = deserialize(await response.text());
				if (result.type === 'success') {
					const items = result.data?.items as string[] | undefined;
					if (items?.length)
						messages.push({
							name: file.name,
							text: 'Automatisch übernommen.',
							error: false,
							item: items[0]
						});
					else added++;
				} else if (result.type === 'failure') {
					messages.push({
						name: file.name,
						text: String(result.data?.error ?? 'Upload fehlgeschlagen.'),
						item: result.data?.existing as string | undefined,
						error: true
					});
				} else throw new Error();
			} catch {
				messages.push({
					name: file.name,
					text: 'Datei konnte nicht verarbeitet werden. Bitte Eingang neu laden und prüfen.',
					error: true
				});
			}
		}
		if (added)
			messages.unshift({
				name: '',
				text:
					added === 1
						? 'Ein neuer Entwurf wartet auf Prüfung.'
						: `${added} neue Entwürfe warten auf Prüfung.`,
				error: false
			});
		try {
			await invalidateAll();
		} finally {
			progress = '';
		}
	}
	async function take(doc: { id: string; name: string; mimeType: string }) {
		if (progress) return;
		progress = 'Dokument laden';
		try {
			const response = await fetch(`/dokumente/${doc.id}/herunterladen`);
			if (!response.ok) throw new Error();
			const file = new File([await response.blob()], doc.name, { type: doc.mimeType });
			progress = '';
			await upload([file], doc.id);
		} catch {
			progress = '';
			messages = [{ name: doc.name, text: 'Dokument konnte nicht geladen werden.', error: true }];
		}
	}
	function choose(event: Event) {
		const input = event.currentTarget as HTMLInputElement;
		const files = Array.from(input.files ?? []);
		input.value = '';
		if (files.length) void upload(files);
	}
</script>

<svelte:head><title>Belegeingang · mietkartei</title></svelte:head>
<div class="toolbar">
	<a href="/betriebskosten/belege">← Alle Belege</a>
	{#if data.current?.editing}<a href="/betriebskosten/belege/eingang">Belegeingang</a>{/if}
	<a href="/betriebskosten/belege/eingang/regeln">Regeln & Vorlagen</a>
	{#if !readOnly}<a href="/betriebskosten/belege/neu">Beleg von Hand erfassen</a>{/if}
</div>
<div class="heading">
	<h2>{data.current?.editing ? 'Rechnung bearbeiten' : 'Belegeingang'}</h2>
	<span class="count">{data.queue.length} offen</span>
</div>

{#if !readOnly && !data.current?.editing}
	<input
		hidden
		type="file"
		aria-label="Rechnungen auswählen"
		accept={uploadTypes}
		bind:this={chooser}
		multiple
		onchange={choose}
	/>
	<input
		hidden
		type="file"
		aria-label="Rechnung fotografieren"
		accept="image/*"
		capture="environment"
		bind:this={camera}
		onchange={choose}
	/>
	<section
		aria-label="Rechnungen hinzufügen"
		class="drop"
		class:over
		class:compact={data.queue.length > 0}
		ondragover={(e) => {
			e.preventDefault();
			over = true;
		}}
		ondragleave={() => (over = false)}
		ondrop={(e) => {
			e.preventDefault();
			over = false;
			void upload(Array.from(e.dataTransfer?.files ?? []));
		}}
	>
		<span class="stamp"><Icon name="receipt" size={23} /></span>
		<div class="explain">
			<strong>Rechnungen hier ablegen</strong>
			<div class="muted">PDF, Foto oder E-Rechnung · bis 10 MB je Datei</div>
		</div>
		<button
			type="button"
			class="secondary photo"
			disabled={!!progress}
			onclick={() => camera?.click()}>Fotografieren</button
		>
		<button type="button" disabled={!!progress} onclick={() => chooser?.click()}
			><Icon name="plus" size={16} /> Dateien auswählen</button
		>
	</section>
	<div class="smallprint">
		PDFs und Bilder werden im Browser gelesen, XML in deiner mietkartei-Instanz. Original und
		Vorschläge bleiben im Konto. Nur eingeschaltete Regeln übernehmen automatisch.
	</div>
	<noscript>Für die Texterkennung und Prüfung bitte JavaScript aktivieren.</noscript>
	{#if data.loose.length}
		<details>
			<summary>Aus Dokumente übernehmen ({data.loose.length})</summary>
			{#each data.loose as doc (doc.id)}
				<div class="entry">
					<span>{doc.name}</span><button
						type="button"
						disabled={!!progress}
						class="secondary small"
						onclick={() => take(doc)}>Als Beleg prüfen</button
					>
				</div>
			{/each}
		</details>
	{/if}
{/if}
{#if data.rules.length && !data.current?.editing}
	<details>
		<summary>Aktive Folgeregeln ({data.rules.length})</summary>
		{#each data.rules as rule (rule.id)}
			<form class="entry" method="POST" action="?/disable" use:enhance>
				<div>
					<a href="/betriebskosten/belege/{rule.itemId}">{rule.supplier} · {rule.description}</a>
					<div class="muted">{rule.property} · {formatCents(rule.amount)}</div>
				</div>
				<input type="hidden" name="id" value={rule.id} />
				{#if !readOnly}<button class="secondary small">Deaktivieren</button>{/if}
			</form>
		{/each}
	</details>
{/if}
<div aria-live="polite">
	{#if progress}<p class="activity">{progress}</p>{/if}
	{#each messages as message, i (i)}
		<p class="response" class:negative={message.error}>
			{message.name}
			{message.text}
			{#if message.item}<a href="/betriebskosten/belege/{message.item}">Zum Beleg</a>{/if}
		</p>
	{/each}
</div>
{#if form && 'notice' in form && form.notice}
	<Alert tone="success"
		>{form.notice}
		{#if 'items' in form && form.items}
			{#if form.items.length === 1}<a
					href="/betriebskosten/belege/eingang/regeln?beleg={form.items[0]}"
					>Zuordnung und frühere Belege prüfen</a
				>{/if}
			{#each form.items as item, i (item)}
				<a href="/betriebskosten/belege/{item}"
					>{form.items.length === 1 ? 'Zum Beleg' : `Position ${i + 1}`}</a
				>
			{/each}
		{/if}
	</Alert>
{/if}
{#if form && 'error' in form && form.error && !data.current}<Alert tone="danger">{form.error}</Alert
	>{/if}
{#if !data.properties.length}
	<Alert
		>Lege vor der Übernahme ein <a href="/objekte/neu">Objekt</a> an. Du kannst bereits Entwürfe speichern.</Alert
	>
{/if}
{#if data.current}
	{#if data.queue.length > 1 && !data.current.editing}
		<nav class="queue" aria-label="Offene Belege">
			{#each data.queue as row (row.id)}
				{@const total = parseCents(row.total)}
				<a href="?id={row.id}" aria-current={row.id === data.current.id ? 'page' : undefined}>
					<strong>{row.supplier || row.name}</strong>
					<span>{row.source} · {total !== undefined ? formatCents(total) : 'Betrag fehlt'}</span>
				</a>
			{/each}
		</nav>
	{/if}
	{#key data.current.revision}
		<Review
			{data}
			current={data.current}
			{readOnly}
			locked={!!progress}
			ondirty={(value) => (dirty = value)}
			error={form && 'error' in form ? form.error : undefined}
			onsubmit={() => (messages = [])}
		/>
	{/key}
{:else if !progress && !messages.length && !form}
	<div class="steps">
		<div>
			<Icon name="file" /><strong>1. Hochladen</strong>
			<p>Auch mehrere Dateien auf einmal. Jede Rechnung bleibt als Original erhalten.</p>
		</div>
		<div>
			<Icon name="eye" /><strong>2. Prüfen</strong>
			<p>Vergleiche Betrag und Leistungszeitraum mit dem Original. Teile Kosten bei Bedarf auf.</p>
		</div>
		<div>
			<Icon name="check" /><strong>3. Übernehmen</strong>
			<p>Der Beleg erscheint bei den Betriebskosten. Vorhandene Zahlungen kannst du zuordnen.</p>
		</div>
	</div>
{/if}

<style>
	.heading,
	.drop,
	.entry,
	.queue,
	.steps {
		display: flex;
		align-items: center;
		gap: 1rem;
	}
	.heading {
		margin-bottom: 1.15rem;
	}
	.heading h2 {
		margin: 0;
	}
	.count {
		background: var(--color-hover);
		border-radius: 1rem;
		padding: 0.2rem 0.7rem;
		font-size: var(--text-xs);
		font-weight: 550;
	}
	.drop {
		border: 1px dashed var(--color-muted);
		border-radius: var(--radius);
		background: var(--color-subtle);
		padding: 2.5rem 1.6rem;
		flex-wrap: wrap;
	}
	.compact {
		padding: 1rem 1.25rem;
	}
	.drop.over {
		border-color: var(--color-text);
		outline: 2px solid var(--color-highlight);
	}
	.stamp {
		display: grid;
		place-items: center;
		background: var(--color-surface);
		width: 3.2rem;
		height: 3.2rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius);
	}
	.explain {
		flex: 1;
		min-width: 16rem;
	}
	.explain .muted {
		margin-top: 0.25rem;
		font-size: var(--text-sm);
	}
	.photo {
		display: none;
	}
	.smallprint {
		font-size: var(--text-xs);
		color: var(--color-muted);
		margin: 0.7rem 0 1.4rem;
	}
	details {
		margin-bottom: 1rem;
	}
	summary {
		cursor: pointer;
		font-weight: 550;
	}
	.entry {
		justify-content: space-between;
		border-bottom: 1px solid var(--color-border);
		padding: 0.8rem 0;
		overflow-wrap: anywhere;
	}
	.steps {
		align-items: flex-start;
		gap: 2rem;
		margin-top: 3rem;
	}
	.steps > div {
		flex: 1;
		display: grid;
		gap: 0.45rem;
	}
	.steps p {
		margin: 0;
		color: var(--color-muted);
		font-size: var(--text-sm);
	}
	.activity,
	.response {
		overflow-wrap: anywhere;
		margin: 0.6rem 0;
		color: var(--color-success);
	}
	.activity {
		color: inherit;
		font-weight: 550;
	}
	.negative {
		color: var(--color-danger);
	}
	.queue {
		gap: 0.65rem;
		overflow: auto;
		padding: 0.45rem 0 1rem;
		margin: 1rem 0;
		align-items: stretch;
	}
	.queue a {
		flex: 0 0 14rem;
		display: grid;
		gap: 0.2rem;
		text-decoration: none;
		padding: 0.75rem 1rem;
		border-radius: var(--radius);
		border: 1px solid var(--color-border);
		min-width: 0;
	}
	.queue strong {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.queue span {
		font-size: var(--text-xs);
		color: var(--color-muted);
	}
	.queue a[aria-current] {
		background: var(--color-subtle);
		border-color: var(--color-text);
	}
	@media (pointer: coarse) {
		.photo {
			display: inline-flex;
		}
	}
	@media (max-width: 720px) {
		.steps {
			flex-direction: column;
			gap: 1rem;
		}
		.drop {
			padding: 1rem;
			gap: 0.8rem;
		}
		.drop button {
			flex: 1;
		}
		.stamp {
			display: none;
		}
		.explain {
			flex-basis: 100%;
		}
	}
</style>
