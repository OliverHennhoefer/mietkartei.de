<script lang="ts">
	import { enhance } from '$app/forms';
	import Field from './Field.svelte';
	import { formatIban } from '#lib/domain/bank-matching.ts';

	let {
		banks,
		selected,
		inherited
	}: {
		banks: { id: string; name: string; holder: string; iban: string }[];
		selected: string | null;
		inherited?: string | null;
	} = $props();

	const fallback = $derived(
		inherited
			? banks.find((bank) => bank.id === inherited)
			: banks.length === 1
				? banks[0]
				: undefined
	);
	const current = $derived(selected ? banks.find((bank) => bank.id === selected) : fallback);
</script>

<details id="mietkonto">
	<summary>Mietkonto für Überweisungen · {current ? current.name : 'nicht zugeordnet'}</summary>
	{#if banks.length}
		<form method="POST" action="?/rentAccount" use:enhance>
			<Field label="Mietkonto für Briefe und GiroCodes">
				<select name="bankAccountId">
					<option value="" selected={!selected}>
						{inherited !== undefined
							? 'Vom Objekt übernehmen'
							: 'Automatisch bei nur einem Konto'}{fallback ? ' · ' + fallback.name : ''}
					</option>
					{#each banks as bank (bank.id)}
						<option value={bank.id} selected={bank.id === selected}
							>{bank.name} · {bank.holder || 'Kontoinhaber fehlt'} · {formatIban(bank.iban)}</option
						>
					{/each}
				</select>
			</Field>
			<div class="form-actions">
				<button type="submit" class="secondary">Mietkonto speichern</button>
			</div>
		</form>
	{/if}
	{#if current && !current.holder}
		<p>
			Für Überweisungen fehlt der <a href="/bank/konten?bearbeiten={current.id}">Kontoinhaber</a>.
		</p>
	{/if}
	<p class="small">
		<a href="/bank/konten?neu=mietkonto">Mietkonto für Briefe anlegen</a>. Bis zum ersten Import
		oder Bankabruf kannst du die Mieten weiter von Hand buchen.
	</p>
</details>
