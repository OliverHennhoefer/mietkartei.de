<script lang="ts">
	import Field from './Field.svelte';
	import { allowsHeatedArea } from '../domain/operating-costs';
	import type { FieldErrors } from '../forms/fields';
	import { allocationKeyKindLabels, allocationKeyMeterKindLabels } from '../labels';
	import type { AllocationKeyKind, AllocationKeyMeterKind } from '../server/db/schema';
	import type { AllocationKey, AllocationKeyInput } from '../server/operating-costs/keys';

	// The enum lists come from the labels: schema.ts is server-only code.
	const allocationKeyKinds = Object.keys(allocationKeyKindLabels) as AllocationKeyKind[];
	const meterKinds = Object.keys(allocationKeyMeterKindLabels) as AllocationKeyMeterKind[];

	// The fields of an Umlageschlüssel, used by the list page (create) and the detail page (edit).
	// The meter kind only matters for consumption and mixed keys, the percentage for mixed ones,
	// the heated area for area keys and mixed keys of heating; the selects show and hide them.
	let {
		properties,
		key,
		errors,
		values
	}: {
		properties: { id: string; name: string }[];
		key?: AllocationKey;
		errors?: FieldErrors<AllocationKeyInput>;
		values?: Record<string, string>;
	} = $props();

	const value = (name: string, fallback: string) => values?.[name] ?? fallback;

	// The kind select starts from the typed value or the key, then follows the user.
	// svelte-ignore state_referenced_locally
	let kind = $state(values?.kind ?? key?.kind ?? 'custom');
	const byMeter = $derived(kind === 'consumption' || kind === 'mixed');
	// svelte-ignore state_referenced_locally
	let meterKind = $state(values?.meterKind ?? key?.meterKind ?? 'heat');
	const heatedAreaShown = $derived(allowsHeatedArea(kind, byMeter ? meterKind : null));
	// svelte-ignore state_referenced_locally
	const heatedAreaChecked = values ? values.heatedArea === 'on' : (key?.heatedArea ?? false);
</script>

<Field label="Bezeichnung" error={errors?.name}>
	<input
		name="name"
		defaultValue={value('name', key?.name ?? '')}
		aria-invalid={errors?.name ? 'true' : undefined}
		required
	/>
</Field>
<Field label="Art" error={errors?.kind}>
	<select name="kind" bind:value={kind} aria-invalid={errors?.kind ? 'true' : undefined} required>
		{#each allocationKeyKinds as candidate (candidate)}
			<option value={candidate}>{allocationKeyKindLabels[candidate]}</option>
		{/each}
	</select>
</Field>
<Field
	label="Objekt"
	error={errors?.propertyId}
	note={kind === 'custom' ? 'Eigene Anteile gelten für die Einheiten eines Objekts.' : undefined}
>
	<select name="propertyId" aria-invalid={errors?.propertyId ? 'true' : undefined}>
		<option value="" selected={value('propertyId', key?.propertyId ?? '') === ''}>
			alle Objekte
		</option>
		{#each properties as property (property.id)}
			<option
				value={property.id}
				selected={value('propertyId', key?.propertyId ?? '') === property.id}
			>
				{property.name}
			</option>
		{/each}
	</select>
</Field>
{#if byMeter}
	<Field label="Zählerart" error={errors?.meterKind}>
		<select
			name="meterKind"
			bind:value={meterKind}
			aria-invalid={errors?.meterKind ? 'true' : undefined}
		>
			{#each meterKinds as candidate (candidate)}
				<option value={candidate}>{allocationKeyMeterKindLabels[candidate]}</option>
			{/each}
		</select>
	</Field>
{/if}
{#if kind === 'mixed'}
	<Field
		label="Anteil nach Verbrauch in %"
		error={errors?.consumptionPercent}
		note="Heizung und Warmwasser: 50 bis 70 % (§§ 7, 8 HeizKV), der Rest nach Fläche."
	>
		<input
			name="consumptionPercent"
			inputmode="numeric"
			defaultValue={value('consumptionPercent', key?.consumptionPercent?.toString() ?? '70')}
			aria-invalid={errors?.consumptionPercent ? 'true' : undefined}
		/>
	</Field>
{/if}
{#if heatedAreaShown}
	<div class="stack form-wide">
		<label class="inline">
			<input type="checkbox" name="heatedArea" checked={heatedAreaChecked} />
			nach beheizter Fläche verteilen
		</label>
		<span class="muted">
			Für Heizkosten darf statt der Wohnfläche die Fläche der beheizten Räume zählen (§ 7 Abs. 1
			HeizKV). Einheiten ohne beheizte Fläche zählen mit ihrer Wohnfläche. Ändere den Maßstab nur
			zum Beginn eines Abrechnungszeitraums und teile es den Mietern vorher mit (§ 6 Abs. 4 HeizKV).
		</span>
	</div>
{/if}
