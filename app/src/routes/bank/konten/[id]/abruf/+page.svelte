<script lang="ts">
	import { enhance } from '$app/forms';
	import Alert from '#lib/components/Alert.svelte';
	import Field from '#lib/components/Field.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<h2>Bankabruf für „{data.bankAccount.name}“</h2>

<p>
	Statt Kontoauszüge herunterzuladen und zu importieren, holt mietkartei die Umsätze von
	{data.bankAccount.iban} selbst ab. Dafür gibst du den Zugriff einmal bei deiner Bank frei, über den
	lizenzierten Kontoinformationsdienst Enable Banking. mietkartei liest nur Umsätze, Überweisungen sind
	damit nicht möglich. Die Freigabe gilt je nach Bank 90 bis 180 Tage, danach erneuerst du sie hier.
</p>

<form method="GET" class="card filter">
	<Field label="Kontotyp">
		<select name="kontotyp">
			<option value="personal" selected={data.psuType === 'personal'}>Privatkonto</option>
			<option value="business" selected={data.psuType === 'business'}>Geschäftskonto</option>
		</select>
	</Field>
	<Field label="Land">
		<select name="land">
			{#each data.countries as country (country.code)}
				<option value={country.code} selected={country.code === data.country}>
					{country.label} ({country.code})
				</option>
			{/each}
		</select>
	</Field>
	<div class="form-actions form-wide">
		<button type="submit" class="secondary">Banken anzeigen</button>
	</div>
</form>

{#if form?.message}
	<Alert tone="danger"><p>{form.message}</p></Alert>
{/if}

{#if data.unavailable}
	<Alert tone="warning">
		<p>Die Liste der Banken ist gerade nicht erreichbar. Bitte versuche es gleich noch einmal.</p>
	</Alert>
{:else}
	<form method="POST" action="?/start" class="card" use:enhance>
		<input type="hidden" name="country" value={data.country} />
		<input type="hidden" name="psuType" value={data.psuType} />
		<Field label="Bank">
			<select name="bank" required>
				<option value="" disabled selected={!data.selected}>Bank wählen</option>
				{#each data.banks as bank (bank)}
					<option value={bank} selected={bank === data.selected}>{bank}</option>
				{/each}
			</select>
		</Field>
		<div class="form-actions form-wide">
			<button type="submit">Weiter zur Bank</button>
			<a href="/bank/konten">Abbrechen</a>
		</div>
	</form>
{/if}

<style>
	.filter {
		margin-bottom: 1rem;
	}
</style>
