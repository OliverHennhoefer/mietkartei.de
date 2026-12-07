<script lang="ts">
	import type { Snippet } from 'svelte';

	let { children }: { children: Snippet } = $props();
</script>

<div class="auswertung">
	{@render children()}
</div>

<style>
	.auswertung :global(.filters) {
		margin-bottom: 1rem;
	}
	/* :where keeps this below the pages' own .tiles rules (wider tiles, more space below). */
	:where(.auswertung) :global(.tiles) {
		list-style: none;
		padding: 0;
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(13rem, 1fr));
		gap: 0.75rem;
		margin: 0 0 0.75rem;
	}
	.auswertung :global(.tile) {
		display: grid;
		gap: 0.125rem;
		align-content: start;
	}
	.auswertung :global(.tile .value) {
		font-size: var(--text-xl);
		font-weight: 600;
		font-variant-numeric: tabular-nums;
		letter-spacing: -0.01em;
	}
	.auswertung :global(.tile .label) {
		color: var(--color-muted);
		font-size: var(--text-base);
	}
	.auswertung :global(.tile .note) {
		margin-top: 0.5rem;
		font-size: var(--text-sm);
		color: var(--color-muted);
	}
	.auswertung :global(mark) {
		padding: 0 0.2em;
		background: var(--color-highlight);
		color: var(--color-highlight-text);
	}
	.auswertung :global(.negative) {
		color: var(--color-danger);
	}
	.auswertung :global(.as-table) {
		margin-top: 0.5rem;
	}
	.auswertung :global(.number) {
		text-align: right;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}
</style>
