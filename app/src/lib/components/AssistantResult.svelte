<script lang="ts">
	import type { Pending } from '#lib/chat-actions.ts';

	let { result }: { result: NonNullable<Pending['result']> } = $props();
	let field = $state<HTMLTextAreaElement>();
	let copyState = $state<'ready' | 'copied' | 'manual'>('ready');

	async function copy() {
		try {
			await navigator.clipboard.writeText(result.text);
			copyState = 'copied';
		} catch {
			field?.focus();
			field?.select();
			copyState = 'manual';
		}
	}
</script>

{#snippet copyField(label: string, button: string)}
	<textarea
		bind:this={field}
		readonly
		autocomplete="off"
		spellcheck="false"
		rows="4"
		aria-label={label}
		aria-live="off"
		value={result.text}></textarea>
	<button type="button" class="secondary small" onclick={copy}>
		{copyState === 'copied' ? 'Kopiert' : button}
	</button>
	{#if copyState === 'manual'}
		<p role="alert">Kopiere den markierten Text über das Kontextmenü oder mit Strg+C (Mac: ⌘+C).</p>
	{/if}
{/snippet}

{#if result.kind === 'link'}
	<p>
		<strong>{result.label}</strong>
		{#if result.expires}Gültig bis {result.expires}.{/if}
	</p>
	<p>
		Kopiere den Link jetzt. Er ist nur in diesem Chat sichtbar. Gib ihn nur an die vorgesehenen
		Personen weiter.
	</p>
	{@render copyField(result.label, 'Link kopieren')}
{:else if result.kind === 'data'}
	<details>
		<summary>Ergebnis anzeigen</summary>
		{@render copyField('Ergebnis der Änderung', 'Ergebnis kopieren')}
	</details>
{:else}
	<p role="alert">{result.text}</p>
{/if}

<style>
	textarea {
		display: block;
		width: 100%;
		margin: 0.4rem 0;
		resize: vertical;
		font-size: var(--text-xs);
		overflow-wrap: anywhere;
	}

	summary {
		cursor: pointer;
	}
</style>
