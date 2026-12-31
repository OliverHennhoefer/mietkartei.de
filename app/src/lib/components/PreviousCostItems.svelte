<script lang="ts">
	import { MAX_YEAR, MIN_YEAR, formatDate } from '../dates';
	import { formatCents } from '../money';
	import type { PreviousCostItem } from '../server/operating-costs/cost-items';

	let {
		propertyId,
		categoryId,
		year,
		copy
	}: {
		propertyId: string;
		categoryId: string;
		year: number;
		copy: (item: PreviousCostItem) => void;
	} = $props();

	let items = $state<PreviousCostItem[]>([]);
	let selected = $state('');
	let failed = $state(false);
	const choice = $derived(items.find((candidate) => candidate.id === selected));

	$effect(() => {
		items = [];
		selected = '';
		failed = false;
		if (!propertyId || !categoryId || year <= MIN_YEAR || year > MAX_YEAR) return;
		const query = new URLSearchParams({
			property: propertyId,
			category: categoryId,
			year: String(year)
		});
		const controller = new AbortController();
		const { signal } = controller;
		async function load() {
			try {
				const response = await fetch('/betriebskosten/belege/neu/vorjahr?' + query, { signal });
				if (!response.ok) throw new Error();
				const previous: PreviousCostItem[] = await response.json();
				if (!signal.aborted) {
					items = previous;
					selected = previous[0]?.id ?? '';
				}
			} catch {
				if (!signal.aborted) failed = true;
			}
		}
		void load();
		return () => controller.abort();
	});

	const label = (item: PreviousCostItem) =>
		[item.description, item.supplier, formatCents(item.amount), 'bis ' + formatDate(item.periodEnd)]
			.filter(Boolean)
			.join(' · ');
</script>

{#if choice}
	<div class="form-wide previous">
		{#if items.length > 1}
			<label
				>Beleg aus {items[0].periodStart.slice(0, 4)}
				<select bind:value={selected}>
					{#each items as item, index (item.id)}
						<option value={item.id}>{index + 1}. {label(item)}</option>
					{/each}
				</select>
			</label>
		{:else}
			<span class="small">{label(choice)}</span>
		{/if}
		<button type="button" class="secondary small" onclick={() => choice && copy(choice)}
			>Vom Vorjahr übernehmen</button
		>
	</div>
{:else if failed}
	<p class="form-wide small" role="status">
		Die Belege des Vorjahres konnten nicht geladen werden.
	</p>
{/if}

<style>
	.previous {
		display: flex;
		flex-wrap: wrap;
		align-items: end;
		gap: 0.5rem 0.75rem;
	}
	.previous label {
		display: grid;
		gap: 0.25rem;
		min-width: 0;
		max-width: 100%;
	}
</style>
