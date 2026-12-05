<script lang="ts">
	// The footer of the pages the landlord's guests open by a secret link (Selbstauskunft, viewing
	// booking, Mieterportal). Hosted, mietkartei runs the page and names its Impressum; a
	// self-hosted instance has another operator, so it only credits the software.
	let { hosted }: { hosted: boolean } = $props();
</script>

<footer class="guest-footer">
	{#if hosted}
		Bereitgestellt mit <a href="https://mietkartei.de">mietkartei</a> ·
		<a href="https://mietkartei.de/impressum/">Impressum</a> ·
		<a href="https://mietkartei.de/datenschutz/">Datenschutz</a>
	{:else}
		Erstellt mit <a href="https://mietkartei.de">mietkartei</a>
	{/if}
</footer>

<style>
	.guest-footer {
		margin: 3rem 0 1.5rem;
		padding-top: 1rem;
		border-top: 1px solid var(--color-border);
		font-size: 0.85rem;
		color: var(--color-muted);
	}
</style>
