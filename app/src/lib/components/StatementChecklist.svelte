<script lang="ts">
	import { snapshot } from '$app/navigation';
	import { pluralize } from '../format';
	import { statementChecklist, type DraftChecks } from '../statement-checklist';

	let {
		checks,
		draft = '',
		changed,
		justified
	}: {
		checks: DraftChecks;
		draft?: string;
		changed?: Record<string, boolean>;
		justified?: boolean;
	} = $props();

	const list = $derived(statementChecklist(checks, changed, justified));
	let expanded = $state(false);
	snapshot({
		capture: () => expanded,
		restore: (value) => (expanded = value)
	});
</script>

{#snippet step(item: (typeof list.steps)[number])}
	<a href={item.href.startsWith('#') ? draft + item.href : item.href}
		>{item.label}{item.count > 1 ? ' (' + item.count + ')' : ''}</a
	>
	· <a href={item.help} rel="noreferrer">Hilfe<span class="sr-only"> · {item.label}</span></a>
{/snippet}

<section aria-label="Prüfliste zur Abrechnung" class="small">
	<p aria-live="polite">
		{#if list.count}
			<strong>Noch {pluralize(list.count, 'Punkt', 'Punkte')} offen</strong>
			{#if list.blocked}
				· <strong class="blocked">Freigabe blockiert ({list.blocked})</strong>
			{/if}
			{#if list.required}
				· {pluralize(list.required, 'Bestätigung', 'Bestätigungen')} nötig
			{/if}
			{#if list.notes}
				· {pluralize(list.notes, 'Hinweis', 'Hinweise')}{/if}
		{:else}
			<strong>Keine offenen Prüfpunkte</strong>
		{/if}
	</p>
	{#if list.steps.length}
		<p>Als Nächstes · {@render step(list.steps[0])}</p>
		{#if list.steps.length > 1}
			<details bind:open={expanded}>
				<summary>Weitere Prüfpunkte</summary>
				<ul>
					{#each list.steps.slice(1) as item, index (index)}
						<li>{item.status} · {@render step(item)}</li>
					{/each}
				</ul>
			</details>
		{/if}
	{/if}
</section>

<style>
	section {
		margin-top: 0.75rem;
		padding-inline-start: 0.8rem;
		border-inline-start: 3px solid var(--color-highlight);
		overflow-wrap: anywhere;
	}
	p,
	ul {
		margin: 0.25rem 0;
	}
	ul {
		padding-inline-start: 1.25rem;
	}
	summary {
		cursor: pointer;
	}
	.blocked {
		color: var(--color-danger);
	}
</style>
