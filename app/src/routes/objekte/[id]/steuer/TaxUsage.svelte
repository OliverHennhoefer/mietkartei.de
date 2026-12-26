<script lang="ts">
	import { enhance } from '$app/forms';
	import ConfirmButton from '#lib/components/ConfirmButton.svelte';
	import Field from '#lib/components/Field.svelte';
	import { formatDate } from '#lib/dates.ts';
	import { shareLabel, usageSummary } from '#lib/domain/tax-allocation.ts';
	import { formatArea, formatNumber } from '#lib/format.ts';
	import type { FieldErrors } from '#lib/forms/fields.ts';
	import type { RentalShareForm, SelfUseForm } from '#lib/forms/tax.ts';
	import type { TaxPage } from '#lib/server/tax.ts';
	import type { ActionData } from './$types';

	let { tax, form }: { tax: TaxPage; form: ActionData } = $props();
	const usage = $derived(tax.usage);
	const periodForm = $derived(form?.form === 'selfUse' ? form : null);
	const manual = $derived(form?.form === 'rentalShare' ? form : null);
	const unitNames = $derived(new Map(usage.units.map((unit) => [unit.id, unit.name])));
	type Period = TaxPage['selfUse'][number];
</script>

{#snippet periodFields(period?: Period)}
	{@const result =
		periodForm && (periodForm.values.id || '') === (period?.id ?? '') ? periodForm : null}
	{@const errors = result?.errors as FieldErrors<SelfUseForm> | undefined}
	<form method="POST" class="form" action="?/selfUse&jahr={tax.year}" use:enhance>
		<input type="hidden" name="year" value={tax.year} />
		{#if period}
			<input type="hidden" name="id" value={period.id} />
			<input type="hidden" name="unitId" value={period.unitId} />
		{:else}
			<Field label="Selbst genutzte Einheit" error={errors?.unitId}>
				<select name="unitId" required>
					{#if usage.units.length > 1}<option value="">Bitte wählen</option>{/if}
					{#each usage.units as unit (unit.id)}
						<option value={unit.id} selected={result?.values.unitId === unit.id}>{unit.name}</option
						>
					{/each}
				</select>
			</Field>
		{/if}
		<Field label="Erster Tag" error={errors?.startDate}>
			<input
				name="startDate"
				type="date"
				required
				defaultValue={result?.values.startDate ?? period?.startDate ?? usage.start}
				aria-invalid={errors?.startDate ? 'true' : undefined}
			/>
		</Field>
		<Field
			label="Letzter Tag (optional)"
			error={errors?.endDate}
			hint="Ohne Enddatum läuft die Eigennutzung in den Folgejahren weiter."
		>
			<input
				name="endDate"
				type="date"
				defaultValue={result?.values.endDate ?? period?.endDate ?? ''}
				aria-invalid={errors?.endDate ? 'true' : undefined}
			/>
		</Field>
		<div class="form-actions">
			<button type="submit">{period ? 'Zeitraum ändern' : 'Eigennutzung speichern'}</button>
		</div>
	</form>
{/snippet}

<details
	class="card"
	id="eigennutzung"
	open={!!periodForm ||
		!!manual ||
		tax.selfUse.some((period) => period.conflict) ||
		usage.rentalShare === null}
>
	<summary>
		<strong>Eigennutzung und Vermietungsanteil</strong>
		<span class="muted small"> · {shareLabel(usage.rentalShare)} für gemeinsame Kosten</span>
	</summary>
	<p>
		Erfasse nur die Zeit, in der du eine Einheit selbst nutzt. Leerstand bei geplanter Vermietung
		zählt weiter zur Vermietung. Lass den letzten Tag frei, solange du die Einheit selbst nutzt.
	</p>
	{#each tax.selfUse as period (period.id)}
		<details class="period" open={periodForm?.values.id === period.id}>
			<summary>
				{unitNames.get(period.unitId)} · ab {formatDate(period.startDate)}
				{#if period.endDate}
					bis {formatDate(period.endDate)}{/if}
				{#if period.conflict}<span class="error">Überschneidung mit Mietvertrag</span>{/if}
			</summary>
			{@render periodFields(period)}
			<ConfirmButton
				action="?/removeSelfUse"
				label="Zeitraum entfernen"
				message="Eigennutzung entfernen und alle betroffenen Steuerjahre neu berechnen?"
				small
			>
				<input type="hidden" name="year" value={tax.year} />
				<input type="hidden" name="id" value={period.id} />
			</ConfirmButton>
		</details>
	{/each}
	{#if usage.units.length}
		{@render periodFields()}
	{/if}

	<h3>Aufteilung {tax.year}</h3>
	<p>{usageSummary(usage)}</p>
	{#if usage.units.length}
		<div class="table-wrap">
			<table class="table">
				<thead
					><tr
						><th>Einheit</th><th class="num">Fläche</th><th class="num">Tage privat</th><th
							class="num">Vermietungsanteil</th
						></tr
					></thead
				>
				<tbody>
					{#each usage.units as unit (unit.id)}
						<tr>
							<td>{unit.name}</td>
							<td class="num" data-label="Fläche"
								>{unit.kind === 'parking'
									? '–'
									: unit.floorArea
										? formatArea(unit.floorArea)
										: 'fehlt'}</td
							>
							<td class="num" data-label="Tage privat">{unit.privateDays} von {usage.days}</td>
							<td class="num" data-label="Vermietungsanteil">{shareLabel(unit.rentalShare)}</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	{/if}
	<p class="muted small">
		Bei gemeinsamen Kosten wie AfA, Zinsbescheinigung und Hausgeld zählt die Fläche der Wohnungen
		und Gewerberäume über die Nutzungstage. Stellplätze bleiben bei der Fläche außen vor. Für
		Ausgaben einer einzelnen Einheit gilt deren eigener Anteil.
	</p>
	<form class="form" method="POST" action="?/rentalShare&jahr={tax.year}" use:enhance>
		<input type="hidden" name="year" value={tax.year} />
		<Field
			label="Abweichender Anteil für das Objekt {tax.year} in % (optional)"
			error={(manual?.errors as FieldErrors<RentalShareForm>)?.rentalShare}
			note="Leer lassen für die automatische Berechnung ({shareLabel(usage.calculatedShare)})."
		>
			<input
				name="rentalShare"
				inputmode="decimal"
				defaultValue={manual?.values.rentalShare ??
					(usage.manualShare === null ? '' : formatNumber(usage.manualShare))}
			/>
		</Field>
		<div class="form-actions">
			<button type="submit" class="secondary">Anteil speichern</button>
		</div>
	</form>
</details>

<style>
	summary {
		cursor: pointer;
		overflow-wrap: anywhere;
	}
	.period {
		border-top: 1px solid var(--color-border);
		padding: 0.75rem 0;
	}
	.form {
		margin: 1rem 0;
	}
	.form:last-child {
		margin-bottom: 0;
	}
</style>
