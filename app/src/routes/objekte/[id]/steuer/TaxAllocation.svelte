<script lang="ts">
	import { page } from '$app/state';
	import Money from '#lib/components/Money.svelte';
	import { canSpread, shareLabel } from '#lib/domain/tax-allocation.ts';
	import type { TaxPage } from '#lib/server/tax.ts';
	import type { ActionData } from './$types';
	import TaxCostForm from './TaxCostForm.svelte';
	import TaxUsage from './TaxUsage.svelte';

	let { tax, form }: { tax: TaxPage; form: ActionData } = $props();
	const maintenance = $derived(
		tax.costSources.filter((row) => canSpread(row.category, row.amount))
	);
	const other = $derived(tax.costSources.filter((row) => !canSpread(row.category, row.amount)));
	const edit = $derived(page.url.searchParams.get('position'));
</script>

<TaxUsage {tax} {form} />

{#if tax.costSources.length}
	<details class="card choices" id="aufteilung" open={!!edit || form?.form === 'treatment'}>
		<summary>
			<strong
				>Ausgaben aufteilen{#if maintenance.length}
					und Erhaltungsaufwand verteilen{/if}</strong
			>
			<span class="muted small"> · {tax.year}</span>
		</summary>
		<p>
			Du kannst den Vermietungsanteil für eine einzelne Position ändern. Gib zum Beispiel 100 % für
			eine Reparatur an, die nur die vermietete Wohnung betrifft.
		</p>
		{#if maintenance.length}
			<h3>Erhaltungsaufwand</h3>
			<p class="muted small">
				Standardmäßig zählt die Ausgabe im Zahlungsjahr. Nach § 82b EStDV kannst du geeignete
				Maßnahmen auf zwei bis fünf Jahre verteilen.
			</p>
			{#each maintenance as source (source.category + source.id)}
				<TaxCostForm {source} year={tax.year} {form} selected={edit === source.id} />
			{/each}
			{#if other.length}<h3>Weitere Ausgaben</h3>{/if}
		{/if}
		{#each other as source (source.id)}
			<TaxCostForm {source} year={tax.year} {form} />
		{/each}
	</details>
{/if}

{#if tax.splits.length}
	<details class="card choices">
		<summary
			><strong>Privatanteile nachvollziehen</strong>
			<span class="muted small"> · vor der Verteilung auf mehrere Jahre</span></summary
		>
		<div class="table-wrap">
			<table class="table">
				<thead
					><tr
						><th>Position</th><th class="num">Gesamt</th><th class="num">Anteil</th><th class="num"
							>Vermietung</th
						><th class="num">Privat</th></tr
					></thead
				>
				<tbody>
					{#each tax.splits as split (split)}
						<tr>
							<td>{split.label}</td>
							<td class="num" data-label="Gesamt"><Money cents={split.amount} /></td>
							<td class="num" data-label="Anteil">{shareLabel(split.share)}</td>
							<td class="num" data-label="Vermietung"
								>{#if split.rentalAmount !== null}<Money
										cents={split.rentalAmount}
									/>{:else}offen{/if}</td
							>
							<td class="num" data-label="Privat"
								>{#if split.rentalAmount !== null}<Money
										cents={split.amount - split.rentalAmount}
									/>{:else}offen{/if}</td
							>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	</details>
{/if}

{#if tax.maintenancePlans.length}
	<section aria-labelledby="plaene">
		<h2 id="plaene">Verteilter Erhaltungsaufwand nach § 82b EStDV</h2>
		{#each tax.maintenancePlans as plan (plan.category + plan.id)}
			<div class="card plan">
				<strong>{plan.label}</strong>
				<p class="muted small">
					{shareLabel(plan.share)} von <Money cents={plan.amount} /> ergeben <Money
						cents={plan.base}
					/> für die Vermietung.
					{#if plan.instalments.length < plan.years}Vorzeitiger Restabzug {plan.instalments.at(-1)
							?.year}.{/if}
					<a
						href="?jahr={plan.startYear}&position={encodeURIComponent(
							plan.id
						)}#position-{encodeURIComponent(plan.id)}"
						>Im Zahlungsjahr {plan.startYear} bearbeiten</a
					>
				</p>
				<dl>
					{#each plan.instalments as part (part.year)}
						<div class:current={part.year === tax.year}>
							<dt>{part.year}</dt>
							<dd><Money cents={part.amount} /></dd>
						</div>
					{/each}
				</dl>
				<p>
					Davon {tax.year} abziehbar <strong><Money cents={plan.current} /></strong> · Rest nach {tax.year}
					<Money cents={plan.remaining} />
				</p>
			</div>
		{/each}
	</section>
{/if}

<style>
	.choices,
	.plan {
		margin-top: 0.75rem;
		overflow-wrap: anywhere;
	}
	summary {
		cursor: pointer;
	}
	.table-wrap {
		margin-top: 1rem;
	}
	dl {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
		margin-block: 1rem;
	}
	dl div {
		flex: 1 1 7rem;
		padding: 0.625rem 0.875rem;
		border-radius: var(--radius);
		background: var(--color-subtle);
	}
	dt {
		font-size: var(--text-sm);
	}
	dd {
		margin: 0.2rem 0 0;
	}
	.current {
		box-shadow: inset 0 0 0 1px var(--color-accent);
		font-weight: 600;
	}
	.plan p:last-child {
		margin: 0;
	}
</style>
