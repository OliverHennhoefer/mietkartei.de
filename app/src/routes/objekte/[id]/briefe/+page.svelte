<script lang="ts">
	import { page } from '$app/state';
	import Alert from '#lib/components/Alert.svelte';
	import DocumentLink from '#lib/components/DocumentLink.svelte';
	import { formatDateTime } from '#lib/dates.ts';
	import LetterComposer from './LetterComposer.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	const leaseId = $derived(page.url.searchParams.get('vertrag'));
</script>

{#if data.role !== 'viewer' && !data.property.archivedAt}
	{#if !data.complete}
		<Alert tone="warning"
			><p>
				Für die Ablage fehlt die vollständige Absenderadresse.
				<a href="/einstellungen/profil">Vermieterdaten ergänzen</a>
			</p></Alert
		>
	{/if}
	{#key [data.property.id, leaseId].join('/')}
		<LetterComposer {data} {form} {leaseId} />
	{/key}
{/if}

<h2 id="ablage" tabindex="-1">Abgelegte Briefe</h2>
{#if form?.filed}
	<Alert tone="success"
		><p>
			Die PDFs liegen unter Dokumente beim jeweiligen Mietvertrag. Es wurde nichts versendet oder
			freigegeben.
		</p></Alert
	>
{/if}
{#if !data.history.length}
	<p class="muted">Für dieses Objekt wurden noch keine Briefe abgelegt.</p>
{:else}
	<ul class="list" aria-label="Abgelegte Briefe">
		{#each data.history as batch (batch.id)}
			<li class="card stack">
				<div class="row">
					<strong>{formatDateTime(batch.letters[0].createdAt)}</strong>
					{#if batch.letters.length > 1}
						<a
							class="button secondary small"
							href="/objekte/{data.property.id}/briefe/{batch.id}"
							download>{batch.letters.length} Briefe als ZIP</a
						>
					{:else}
						<a class="button secondary small" href="/dokumente/{batch.letters[0].id}/herunterladen"
							>PDF herunterladen</a
						>
					{/if}
				</div>
				{#each batch.letters as document (document.id)}
					<div class="row">
						<DocumentLink {document} />
						{#if document.leaseId}
							<a class="muted small" href="/vertraege/{document.leaseId}/dokumente"
								>Zum Mietvertrag</a
							>
						{/if}
					</div>
				{/each}
			</li>
		{/each}
	</ul>
{/if}

<style>
	.list li.card {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 0.75rem;
		overflow-wrap: anywhere;
	}
	.row {
		justify-content: space-between;
	}
</style>
