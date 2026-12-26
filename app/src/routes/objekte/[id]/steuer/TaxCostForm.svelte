<script lang="ts">
	import { enhance } from '$app/forms';
	import Field from '#lib/components/Field.svelte';
	import Money from '#lib/components/Money.svelte';
	import { formatDate } from '#lib/dates.ts';
	import { canSpread, shareLabel, type TaxCost } from '#lib/domain/tax-allocation.ts';
	import { formatNumber } from '#lib/format.ts';
	import type { FieldErrors } from '#lib/forms/fields.ts';
	import type { TreatmentForm } from '#lib/forms/tax.ts';
	import type { ActionData } from './$types';

	let {
		source,
		year,
		form,
		selected = false
	}: { source: TaxCost; year: number; form: ActionData; selected?: boolean } = $props();
	const kind = $derived(source.category === 'withdrawal' ? 'withdrawal' : 'expense');
	const result = $derived(
		form?.form === 'treatment' && form.values.id === source.id && form.values.kind === kind
			? form
			: null
	);
	const errors = $derived(result?.errors as FieldErrors<TreatmentForm> | undefined);
	let years = $derived(result?.values.maintenanceYears ?? String(source.maintenanceYears ?? ''));
</script>

<details name="cost" id="position-{source.id}" open={!!result || (selected && !form)}>
	<summary>
		{formatDate(source.date)} · {source.description}
		{#if source.unitName}
			· {source.unitName}{/if}
		· <Money cents={source.amount} />
		{#if source.taxRentalShare != null}
			· {shareLabel(source.taxRentalShare)} manuell{/if}
		{#if source.maintenanceYears}
			· {source.maintenanceYears} Jahre{/if}
	</summary>
	<form class="form" method="POST" action="?/treatment&jahr={year}" use:enhance>
		<input type="hidden" name="year" value={year} />
		<input type="hidden" name="kind" value={kind} />
		<input type="hidden" name="id" value={source.id} />
		<Field
			label="Vermietungsanteil dieser Position in % (optional)"
			error={errors?.rentalShare}
			note="Leer lassen für den Anteil {source.unitId ? 'der Einheit' : 'des Objekts'} ({shareLabel(
				source.defaultShare
			)})."
		>
			<input
				name="rentalShare"
				inputmode="decimal"
				defaultValue={result?.values.rentalShare ??
					(source.taxRentalShare == null ? '' : formatNumber(source.taxRentalShare))}
				aria-invalid={errors?.rentalShare ? 'true' : undefined}
			/>
		</Field>
		{#if canSpread(source.category, source.amount)}
			<Field label="Erhaltungsaufwand ab {year}" error={errors?.maintenanceYears}>
				<select name="maintenanceYears" bind:value={years}>
					<option value="">Sofort abziehen</option>
					{#each [2, 3, 4, 5] as duration (duration)}
						<option value={String(duration)}>{duration} Jahre bis {year + duration - 1}</option>
					{/each}
				</select>
			</Field>
			{#if years}
				<Field
					label="Vorzeitiger Restabzug (optional)"
					error={errors?.maintenanceEndYear}
					hint="Nur bei Verkauf, Einlage ins Betriebsvermögen oder Ende der Einkünfteerzielung nach § 82b Abs. 2 EStDV."
				>
					<select name="maintenanceEndYear">
						<option value="">Regulär verteilen</option>
						{#each [0, 1, 2, 3].filter((i) => i < Number(years) - 1) as offset (offset)}
							<option
								value={String(year + offset)}
								selected={Number(result?.values.maintenanceEndYear ?? source.maintenanceEndYear) ===
									year + offset}>Rest in {year + offset} abziehen</option
							>
						{/each}
					</select>
				</Field>
				<p class="muted small">
					Prüfe vor der Verteilung, ob größere Erhaltungsaufwendungen an einem überwiegend zu
					Wohnzwecken genutzten Gebäude im Privatvermögen vorliegen. Bei mehreren Eigentümern gilt
					derselbe Zeitraum für alle. Änderungen wirken in allen betroffenen Steuerjahren.
				</p>
			{/if}
		{/if}
		<div class="form-actions"><button type="submit">Aufteilung speichern</button></div>
	</form>
</details>

<style>
	details {
		border-top: 1px solid var(--color-border);
	}
	summary {
		padding-block: 0.8rem;
		cursor: pointer;
		overflow-wrap: anywhere;
	}
	.form {
		margin: 0.5rem 0 1.25rem;
	}
	.form p {
		grid-column: 1 / -1;
		margin: 0;
	}
</style>
