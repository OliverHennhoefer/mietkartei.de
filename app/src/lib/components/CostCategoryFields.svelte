<script lang="ts">
	import Field from './Field.svelte';
	import type { FieldErrors } from '../forms/fields';
	import type { CostCategory, CostCategoryInput } from '../server/operating-costs/categories';

	// The fields of a Kostenart, used by the list page (create) and the detail page (edit). Failed
	// submissions re-render the typed values; otherwise the existing category fills the form.
	let {
		keys,
		circles,
		category,
		errors,
		values
	}: {
		keys: { id: string; name: string; propertyName: string | null }[];
		circles: { id: string; name: string; propertyName: string }[];
		category?: CostCategory;
		errors?: FieldErrors<CostCategoryInput>;
		values?: Record<string, string>;
	} = $props();

	const value = (name: string, fallback: string) => values?.[name] ?? fallback;
	const checked = (name: string, fallback: boolean) => (values ? values[name] === 'on' : fallback);
</script>

<Field label="Bezeichnung" error={errors?.name}>
	<input
		name="name"
		defaultValue={value('name', category?.name ?? '')}
		aria-invalid={errors?.name ? 'true' : undefined}
		required
	/>
</Field>
<Field label="Nummer in § 2 BetrKV (optional)" error={errors?.betrkvItem}>
	<input
		name="betrkvItem"
		inputmode="numeric"
		defaultValue={value('betrkvItem', category?.betrkvItem?.toString() ?? '')}
		aria-invalid={errors?.betrkvItem ? 'true' : undefined}
	/>
</Field>
<Field
	label="Umlageschlüssel (Vorgabe)"
	error={errors?.allocationKeyId}
	hint="Neue Belege dieser Kostenart starten mit diesem Schlüssel. Ein Schlüssel eines Objekts gilt nur für Belege dieses Objekts."
>
	<select name="allocationKeyId" aria-invalid={errors?.allocationKeyId ? 'true' : undefined}>
		<option value="" selected={value('allocationKeyId', category?.allocationKeyId ?? '') === ''}>
			Keine Vorgabe
		</option>
		{#each keys as key (key.id)}
			<option
				value={key.id}
				selected={value('allocationKeyId', category?.allocationKeyId ?? '') === key.id}
			>
				{key.name}{key.propertyName ? ` (${key.propertyName})` : ''}
			</option>
		{/each}
	</select>
</Field>
<Field
	label="Abrechnungskreis (Vorgabe)"
	error={errors?.billingCircleId}
	hint="Neue Belege dieser Kostenart starten mit diesem Abrechnungskreis. Er gilt nur für Belege seines Objekts; bei anderen Objekten zahlen alle Einheiten mit."
>
	<select name="billingCircleId" aria-invalid={errors?.billingCircleId ? 'true' : undefined}>
		<option value="" selected={value('billingCircleId', category?.billingCircleId ?? '') === ''}>
			Alle Einheiten des Objekts
		</option>
		{#each circles as circle (circle.id)}
			<option
				value={circle.id}
				selected={value('billingCircleId', category?.billingCircleId ?? '') === circle.id}
			>
				{circle.propertyName} – {circle.name}
			</option>
		{/each}
	</select>
</Field>
<Field label="Reihenfolge" error={errors?.sortOrder}>
	<input
		name="sortOrder"
		inputmode="numeric"
		defaultValue={value('sortOrder', String(category?.sortOrder ?? 20))}
		aria-invalid={errors?.sortOrder ? 'true' : undefined}
	/>
</Field>
<div class="stack">
	<label class="inline">
		<input
			type="checkbox"
			name="allocable"
			checked={checked('allocable', category?.allocable ?? true)}
		/>
		umlagefähig
	</label>
	<label class="inline">
		<input
			type="checkbox"
			name="consumptionBased"
			checked={checked('consumptionBased', category?.consumptionBased ?? false)}
		/>
		verbrauchsabhängig (Heizung, Warmwasser)
	</label>
</div>
