<script lang="ts">
	import { page } from '$app/state';
	import { acceptDraftConsent, type DraftProviderInfo } from '#lib/assistant-drafts.ts';

	// Inline consent prompt shown when /assistent/entwurf returns consentNeeded,
	// avoiding a dead end when the floating chat bubble is hidden.
	let {
		provider,
		privacyUrl,
		onconsented
	}: {
		provider?: DraftProviderInfo;
		privacyUrl?: string;
		onconsented: () => void;
	} = $props();

	let accepted = $state(false);
	let saving = $state(false);
	let errorMessage = $state('');

	async function agree() {
		if (!accepted || saving) return;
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
	<label class="inline small consent-check">
		<input type="checkbox" bind:checked={accepted} disabled={saving} />
		<span>
			Ich stimme einmalig zu, dass die benötigten Angaben und Kontodaten für KI-Vorschläge, Chat und
			KI-Auslesen an
			{#if provider}
				<strong>{provider.label}</strong> ({provider.company}, {provider.country})
			{:else}
				den eingerichteten KI-Anbieter
			{/if}
			übermittelt werden.
		</span>
	</label>
	<div class="actions">
		<button type="button" class="secondary small" disabled={!accepted || saving} onclick={agree}>
			{saving ? 'Wird gespeichert …' : 'Zustimmen und fortfahren'}
		</button>
		{#if privacyUrl}
			<a class="small" href={privacyUrl} target="_blank" rel="noopener">Datenschutzerklärung</a>
		{/if}
		{#if page.data.role === 'owner'}
			<a class="small" href="/einstellungen/zugaenge">Zu den Einstellungen</a>
		{/if}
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
	.consent-check {
		align-items: flex-start;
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
