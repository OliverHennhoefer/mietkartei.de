<script lang="ts">
	import { acceptDraftConsent } from '#lib/assistant-drafts.ts';

	// Inline one-click consent prompt shown when /assistent/entwurf returns consentNeeded,
	// avoiding a dead end when the floating chat bubble is hidden.
	let { onconsented }: { onconsented: () => void } = $props();

	let saving = $state(false);
	let errorMessage = $state('');

	async function agree() {
		if (saving) return;
		saving = true;
		errorMessage = '';
		const result = await acceptDraftConsent();
		saving = false;
		if (!result.ok) {
			errorMessage = result.error;
			return;
		}
		onconsented();
	}
</script>

<div class="draft-consent" role="note">
	<p class="small">
		Für KI-Vorschläge stimmst du einmalig zu, dass die benötigten Angaben und Kontodaten an den
		eingerichteten KI-Anbieter übermittelt werden.
	</p>
	<div class="actions">
		<button type="button" class="secondary small" disabled={saving} onclick={agree}>
			{saving ? 'Wird gespeichert …' : 'Zustimmen und fortfahren'}
		</button>
		<a class="small" href="/einstellungen/zugaenge">Zu den Einstellungen</a>
	</div>
	{#if errorMessage}
		<p class="error small" role="alert">{errorMessage}</p>
	{/if}
</div>

<style>
	.draft-consent {
		margin-top: 0.5rem;
		padding: 0.65rem 0.75rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius);
		background: var(--color-subtle);
	}
	p {
		margin: 0;
	}
	.actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.75rem;
		margin-top: 0.5rem;
	}
	.error {
		margin-top: 0.4rem;
	}
</style>
