<script lang="ts">
	import { snapshot } from '$app/navigation';
	import StatementChecklist from '#lib/components/StatementChecklist.svelte';
	import { pluralize } from '#lib/format.ts';
	import { pendingDeliveriesHref } from '#lib/statement-checklist.ts';
	import type { PageProps } from './$types';

	let { tasks }: { tasks: NonNullable<PageProps['data']['statementTasks']> } = $props();
	const selected = $derived(tasks.selected);
	let expanded = $state(false);
	snapshot({
		capture: () => expanded,
		restore: (value) => (expanded = value)
	});
</script>

{#snippet delivery(entry: (typeof tasks.deliveries)[number])}
	<p>
		<a href={pendingDeliveriesHref(entry.id)}
			>{entry.name} · {pluralize(entry.pending, 'offene Zustellung', 'offene Zustellungen')}<span
				class="sr-only"
			>
				· {entry.period} · Version {entry.version}</span
			></a
		>
		<span class="small muted" aria-hidden="true">{entry.period} · Version {entry.version}</span>
	</p>
{/snippet}

<section id="abrechnungen" class="card" aria-labelledby="abrechnungen-titel" tabindex="-1">
	<h2 id="abrechnungen-titel">Betriebskostenabrechnungen</h2>
	{#if tasks.drafts.length}
		<form method="GET" action="/aufgaben#abrechnungen">
			<label>
				<span class="sr-only">Entwurf für Objekt und Zeitraum</span>
				<select name="abrechnung" value={selected?.id ?? tasks.drafts[0].id}>
					{#each tasks.drafts as entry (entry.id)}
						<option value={entry.id}>{entry.name} · {entry.period} · Version {entry.version}</option
						>
					{/each}
				</select>
			</label>
			<button class="secondary small" type="submit">Entwurf prüfen</button>
		</form>
		{#if selected}
			{const draft = $derived('/betriebskosten/abrechnungen/' + selected.id)}
			<StatementChecklist checks={selected.checks} {draft} />
			<p class="small">
				<a href={draft}>{selected.name} · {selected.period} · Version {selected.version} öffnen</a>
			</p>
		{/if}
	{/if}
	{#if tasks.deliveries.length}
		{@render delivery(tasks.deliveries[0])}
		{#if tasks.deliveries.length > 1}
			<details bind:open={expanded}>
				<summary class="small"
					>{pluralize(tasks.deliveries.length - 1, 'weitere Abrechnung', 'weitere Abrechnungen')} mit
					offenen Zustellungen</summary
				>
				{#each tasks.deliveries.slice(1) as entry (entry.id)}
					{@render delivery(entry)}
				{/each}
			</details>
		{/if}
		<p class="small muted">
			Erfasse den tatsächlichen Zugang beim Mieter. Das eingetragene Datum allein belegt den Zugang
			nicht.
		</p>
	{/if}
</section>

<style>
	section {
		margin-bottom: 1.5rem;
		overflow-wrap: anywhere;
		scroll-margin-block-start: calc(var(--header-height) + 0.5rem);
	}
	h2 {
		margin: 0 0 0.5rem;
		font-size: var(--text-lg);
	}
	form,
	p {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.25rem 1rem;
	}
	form label {
		flex: 1 1 16rem;
		min-width: 0;
	}
	select {
		max-width: 100%;
		text-overflow: ellipsis;
	}
	p,
	details {
		margin: 0.5rem 0 0;
	}
	summary {
		cursor: pointer;
	}
</style>
