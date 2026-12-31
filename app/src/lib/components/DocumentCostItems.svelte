<script lang="ts">
	import { MAX_DOCUMENT_ITEMS, type LinkOption } from '../domain/documents';
	import MultiSelect from './MultiSelect.svelte';

	let { options, selected }: { options: LinkOption[]; selected?: string[] } = $props();
</script>

{#if options.length}
	<MultiSelect
		name="costItemId"
		label="Betriebskostenbelege"
		closeOnChange
		placeholder="Objekt, Bezeichnung, Jahr oder Betrag suchen …"
		hint={`Du kannst bis zu ${MAX_DOCUMENT_ITEMS} Belege desselben Objekts auswählen, auch aus verschiedenen Jahren. Im Belegpaket steht die Datei einmal.`}
		options={options.map(({ id, label }) => ({ value: id, label }))}
		{selected}
	/>
{/if}
