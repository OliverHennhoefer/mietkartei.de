<script lang="ts">
	import { MAX_DOCUMENT_CATEGORY } from '../domain/documents';
	import Field from './Field.svelte';

	let { value, error, hint }: { value?: string | null; error?: string; hint?: string } = $props();
	const suggestions = $props.id();
</script>

<Field label="Dokumentart (optional)" {error} {hint}>
	<input
		name="category"
		list={suggestions}
		defaultValue={value ?? ''}
		maxlength={MAX_DOCUMENT_CATEGORY}
		placeholder="z. B. Rechnung"
		aria-invalid={error ? 'true' : undefined}
	/>
</Field>
<datalist id={suggestions}>
	{#each ['Rechnung', 'Mietvertrag', 'Anschreiben', 'Bescheid', 'Versicherung', 'Übergabeprotokoll'] as label (label)}
		<option value={label}></option>
	{/each}
</datalist>
