<script lang="ts">
	import Field from './Field.svelte';
	import DocumentCostItems from './DocumentCostItems.svelte';
	import DocumentCategoryField from './DocumentCategoryField.svelte';
	import { enhance } from '$app/forms';
	import type { Snippet } from 'svelte';
	import type { DocumentLinkOptions } from '../domain/documents';

	// The upload form of /dokumente and of a lease's Dokumente tab. With `options` it offers the
	// link selects (property, lease, tenant); without, the page fixes the links itself and passes
	// its hidden inputs as children. `errors` and `values` come from a failed action.
	let {
		action,
		errors,
		values,
		options,
		uploaded,
		children
	}: {
		action: string;
		errors?: Partial<Record<string, string>>;
		values?: Record<string, string>;
		options?: DocumentLinkOptions;
		/** The name of the document the last submit stored, shown as a status line. */
		uploaded?: string;
		children?: Snippet;
	} = $props();

	// MultiSelect holds its own state. Reset it with the native file input after a successful upload.
	let selectionVersion = $state(0);
	const selects = $derived(
		options
			? [
					{ name: 'propertyId', label: 'Objekt', options: options.properties },
					{ name: 'leaseId', label: 'Mietvertrag', options: options.leases },
					{ name: 'tenantId', label: 'Mieter', options: options.tenants }
				]
			: []
	);
</script>

<form
	method="POST"
	{action}
	enctype="multipart/form-data"
	class="card"
	aria-label="Dokument hochladen"
	onreset={() => selectionVersion++}
	use:enhance
>
	{#if children}{@render children()}{/if}
	<label class="form-wide">
		Datei
		<input type="file" name="file" aria-invalid={errors?.file ? 'true' : undefined} required />
		{#if errors?.file}
			<span class="error">{errors.file}</span>
		{:else}
			<span class="muted small">Höchstens 10 MB.</span>
		{/if}
	</label>
	<Field label="Name (optional)" error={errors?.name}>
		<input
			name="name"
			defaultValue={values?.name ?? ''}
			placeholder="sonst der Dateiname"
			aria-invalid={errors?.name ? 'true' : undefined}
		/>
	</Field>
	<DocumentCategoryField value={values?.category} error={errors?.category} />
	{#each selects as select (select.name)}
		<Field label={select.label} error={errors?.[select.name]}>
			<select name={select.name} aria-invalid={errors?.[select.name] ? 'true' : undefined}>
				<option value="">Keine Verknüpfung</option>
				{#each select.options as option (option.id)}
					<option value={option.id} selected={values?.[select.name] === option.id}>
						{option.label}
					</option>
				{/each}
			</select>
		</Field>
	{/each}
	{#if options}{#key selectionVersion}<DocumentCostItems options={options.costItems} />{/key}{/if}
	<div class="form-actions">
		<button type="submit">Hochladen</button>
		{#if uploaded}<span role="status">„{uploaded}“ wurde hochgeladen.</span>{/if}
	</div>
</form>
