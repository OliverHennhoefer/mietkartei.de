<script lang="ts">
	import { printedRecipient } from '#lib/domain/statement-recipient.ts';

	let { lines, emphasize = false }: { lines: string[]; emphasize?: boolean } = $props();
	const printed = $derived(printedRecipient(lines));
</script>

{#if emphasize}
	<strong>{printed.lines.join(', ')}</strong>
{:else}
	{printed.lines.join(', ')}
{/if}
{#if printed.originals.length}
	<span class="small">
		Die PDF-Schrift gibt „{printed.originals.join('“, „')}“ anders wieder.
		{#if printed.missing.length}
			<strong>Für „{printed.missing.join('“, „')}“ steht im PDF ein Fragezeichen.</strong>
		{/if}
	</span>
{/if}

<style>
	span {
		display: block;
	}
</style>
