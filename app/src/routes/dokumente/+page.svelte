<script lang="ts">
	import DocumentTable from '#lib/components/DocumentTable.svelte';
	import DocumentUploadForm from '#lib/components/DocumentUploadForm.svelte';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import PageHeader from '#lib/components/PageHeader.svelte';
	import { linkKindLabels, type LinkKind, type LinkOption } from '#lib/domain/documents.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const errors = $derived(form && 'errors' in form ? form.errors : undefined);
	const values = $derived(form && 'values' in form ? form.values : undefined);
	const uploaded = $derived(form && 'uploaded' in form ? form.uploaded : undefined);

	// One select per link kind; the lists double as the upload form's options.
	const filters: { kind: LinkKind; options: LinkOption[] }[] = $derived([
		{ kind: 'propertyId', options: data.options.properties },
		{ kind: 'unitId', options: data.options.units },
		{ kind: 'leaseId', options: data.options.leases },
		{ kind: 'tenantId', options: data.options.tenants },
		{ kind: 'costItemId', options: data.options.costItems },
		{ kind: 'expenseId', options: data.options.expenses }
	]);
</script>

<PageHeader title="Dokumente" />
<div class="toolbar">
	<a class="button secondary" href="/betriebskosten/belege/eingang"
		>Rechnungen im Belegeingang prüfen</a
	>
</div>

{#if data.unassigned > 0 && !data.filter.unassigned}
	<p class="inbox" role="status">
		{data.unassigned === 1
			? 'Ein Dokument ist noch nicht zugeordnet.'
			: `${data.unassigned} Dokumente sind noch nicht zugeordnet.`}
		<a href="/dokumente?unassigned=1">Anzeigen und zuordnen</a>
	</p>
{/if}

<form method="GET" class="card filter" aria-label="Filter">
	{#each filters as filter (filter.kind)}
		<label>
			{linkKindLabels[filter.kind]}
			<select name={filter.kind} onchange={(event) => event.currentTarget.form?.requestSubmit()}>
				<option value="">Alle</option>
				{#each filter.options as option (option.id)}
					<option value={option.id} selected={data.filter[filter.kind] === option.id}>
						{option.label}
					</option>
				{/each}
			</select>
		</label>
	{/each}
	<label class="inline">
		<input
			type="checkbox"
			name="unassigned"
			value="1"
			checked={data.filter.unassigned}
			onchange={(event) => event.currentTarget.form?.requestSubmit()}
		/>
		Nur nicht zugeordnete
	</label>
	<div class="form-actions">
		<noscript><button type="submit" class="secondary">Anzeigen</button></noscript>
		{#if data.filtered}<a href="/dokumente">Alle anzeigen</a>{/if}
	</div>
</form>

{#if data.documents.length === 0}
	{#if data.filter.unassigned && Object.keys(data.filter).length === 1}
		<EmptyState
			title="Alles zugeordnet"
			text="Jedes Dokument gehört zu einem Objekt, Vertrag, Mieter, Beleg oder einer Ausgabe."
		>
			<a href="/dokumente">Alle Dokumente anzeigen</a>
		</EmptyState>
	{:else if data.filtered}
		<EmptyState title="Keine Dokumente für diese Auswahl.">
			<a href="/dokumente">Alle Dokumente anzeigen</a>
		</EmptyState>
	{:else}
		<EmptyState
			title="Noch keine Dokumente"
			text="Lade unten die erste Datei hoch, zum Beispiel den unterschriebenen Mietvertrag."
		/>
	{/if}
{:else}
	<DocumentTable
		documents={data.documents}
		options={data.options}
		deleteAction="?/delete"
		assignAction="?/assign"
		error={form && 'message' in form ? form.message : undefined}
	/>
{/if}

<h2>Dokument hochladen</h2>
<DocumentUploadForm action="?/upload" {errors} {values} options={data.options} {uploaded} />

<style>
	.filter {
		margin-bottom: 1.5rem;
	}
	.inbox {
		margin-bottom: 1rem;
	}
	/* On a phone two filters share a line, so the list starts on the first screen. */
	@media (max-width: 40rem) {
		.filter {
			grid-template-columns: repeat(2, minmax(0, 1fr));
			gap: 0.9rem;
		}
		.filter .form-actions:not(:has(a, button)) {
			display: none;
		}
	}
</style>
