<script lang="ts">
	import Alert from './Alert.svelte';

	let {
		company,
		onconsented
	}: {
		company: string;
		onconsented: () => void;
	} = $props();

	let accepted = $state(false);
	let saving = $state(false);
	let error = $state('');

	async function submitConsent() {
		if (!accepted || saving) return;
		saving = true;
		error = '';
		try {
			const response = await fetch('/assistent/zustimmung', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: '{}'
			});
			if (!response.ok) {
				error = 'Die Zustimmung konnte nicht gespeichert werden. Bitte versuche es erneut.';
				return;
			}
			onconsented();
		} catch {
			error = 'Die Zustimmung konnte nicht gespeichert werden. Bitte versuche es erneut.';
		} finally {
			saving = false;
		}
	}
</script>

<Alert>
	<div class="consent-prompt">
		<label class="inline">
			<input type="checkbox" bind:checked={accepted} disabled={saving} />
			<span>
				Ich bin einverstanden, dass Text bzw. Seitenbilder dieses Dokuments zum Auslesen an
				<strong>{company}</strong> übermittelt werden.
			</span>
		</label>
		<div class="actions">
			<button
				type="button"
				class="secondary small"
				disabled={!accepted || saving}
				onclick={submitConsent}
			>
				{saving ? 'Wird gespeichert …' : 'Zustimmen'}
			</button>
			{#if error}<span class="error" role="alert">{error}</span>{/if}
		</div>
	</div>
</Alert>

<style>
	.consent-prompt {
		display: grid;
		gap: 0.5rem;
	}
	.actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem 0.75rem;
	}
</style>
