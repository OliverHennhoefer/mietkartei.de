<script lang="ts">
	import { enhance } from '$app/forms';
	import AssociationStatementFields from '#lib/components/AssociationStatementFields.svelte';
	import Alert from '#lib/components/Alert.svelte';
	import ConfirmButton from '#lib/components/ConfirmButton.svelte';
	import Money from '#lib/components/Money.svelte';
	import PreviewLink from '#lib/components/PreviewLink.svelte';
	import { lineLabels } from '#lib/domain/association-import.ts';
	import { formatDate } from '#lib/dates.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const title = $derived(
		`Hausgeldabrechnung ${formatDate(data.statement.periodStart)} – ${formatDate(data.statement.periodEnd)}`
	);
	const year = $derived(data.statement.periodStart.slice(0, 4));
	const original = $derived(`/dokumente/${data.statement.documentId}/herunterladen`);
	const missing = $derived(data.statement.findings.find((finding) => finding.code === 'allocable'));
</script>

<div class="toolbar">
	<a href="/objekte/{data.property.id}/hausgeld">← Alle Hausgeldabrechnungen</a>
</div>

<h2>{title}</h2>
{#if data.lines.length}
	<div class="toolbar">
		{#if data.statement.documentId}
			<PreviewLink
				class="button secondary small"
				href="{original}?inline=1"
				download={original}
				{title}>Original-PDF</PreviewLink
			>
		{/if}
		<a href="/betriebskosten/belege?property={data.property.id}&year={year}">Belege {year}</a>
		<a href="/objekte/{data.property.id}/steuer?jahr={year}">Steuerübersicht {year}</a>
		{#if data.role !== 'viewer' && data.statement.allocableRecorded !== 0}
			<a
				class="button secondary small"
				href="/betriebskosten?objekt={data.property.id}&von={data.statement.periodStart}&bis={data
					.statement.periodEnd}&neu">Nebenkostenabrechnung vorbereiten</a
			>
		{/if}
	</div>
	{#if missing}
		<Alert tone="warning" role="note">{missing.message}</Alert>
	{/if}
	<h3>Beim Import bestätigte Positionen</h3>
	<p class="muted small">
		Diese Liste zeigt den Stand beim Import. Änderungen an den Summen unten lassen die einzelnen
		Belege unverändert.
	</p>
	<div class="table-wrap">
		<table class="table" aria-label="Importierte Positionen">
			<thead
				><tr
					><th>Position</th><th>Zuordnung</th><th class="num">Wohnungsanteil</th><th>Fundstelle</th
					><th>Beleg</th></tr
				></thead
			>
			<tbody>
				{#each data.lines as line (line.id)}
					<tr>
						<td>{line.description}</td>
						<td data-label="Zuordnung">{lineLabels[line.kind]}</td>
						<td class="num" data-label="Wohnungsanteil"><Money cents={line.amount} /></td>
						<td data-label="Fundstelle">
							{#if line.page && data.statement.documentId}
								<PreviewLink
									href="{original}?inline=1#page={line.page}"
									download={original}
									title="{title} · Seite {line.page}">Seite {line.page}</PreviewLink
								>
							{:else if line.page}Seite {line.page}{:else}Ergänzt{/if}
						</td>
						<td data-label="Beleg"
							>{#if line.costItemId}<a href="/betriebskosten/belege/{line.costItemId}">Zum Beleg</a
								>{:else}–{/if}</td
						>
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
	<h3>Aktuelle Summen</h3>
{/if}
<form method="POST" action="?/update" class="card" use:enhance>
	<AssociationStatementFields
		statement={data.statement}
		errors={form?.errors}
		values={form?.values}
	/>
	<div class="form-actions">
		<button type="submit">Speichern</button>
	</div>
</form>

<h2>Hausgeldabrechnung löschen</h2>
<p class="muted">Belege, Ausgaben und Dokumente bleiben erhalten.</p>
<ConfirmButton
	action="?/delete"
	label="Hausgeldabrechnung löschen"
	message="{title} wirklich löschen?"
/>
