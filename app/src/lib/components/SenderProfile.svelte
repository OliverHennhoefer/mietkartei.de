<script lang="ts">
	import { enhance } from '$app/forms';
	import type { LandlordAddress } from '#lib/server/accounts.ts';
	import Field from './Field.svelte';

	let {
		profiles,
		selected,
		effective,
		defaultLabel,
		editable
	}: {
		profiles: {
			id: string;
			landlordName: string | null;
			street: string | null;
			postalCode: string | null;
			city: string | null;
			isDefault: boolean;
		}[];
		selected: string | null;
		effective: LandlordAddress;
		defaultLabel: string | null;
		editable: boolean;
	} = $props();

	const assigned = $derived(
		selected ? profiles.find((profile) => profile.id === selected) : undefined
	);
	const hasMultipleOptions = $derived(
		profiles.some((profile) => !profile.isDefault) || selected !== null
	);
	const summary = $derived(
		assigned
			? assigned.landlordName?.trim() || 'Ohne Namen'
			: defaultLabel || effective.complete
				? `Standard · ${effective.name}`
				: 'Standard · nicht hinterlegt'
	);

	function optionLabel(profile: {
		landlordName: string | null;
		street: string | null;
		postalCode: string | null;
		city: string | null;
		isDefault: boolean;
	}): string {
		const name = profile.landlordName?.trim() || 'Standard-Absender';
		const place = [profile.postalCode, profile.city].filter(Boolean).join(' ');
		const address = [profile.street, place].filter(Boolean).join(', ');
		const suffix = profile.isDefault ? ' (Standard)' : '';
		return address ? `${name}${suffix} · ${address}` : `${name}${suffix}`;
	}
</script>

<details id="absender">
	<summary>Vermieter (Absender) · {summary}</summary>
	{#if editable && hasMultipleOptions}
		<form method="POST" action="?/senderProfile" {@attach enhance()}>
			<Field label="Absender für Briefe, Abrechnungen und Auswertungen">
				<select name="senderProfileId">
					<option value="" selected={!selected}>
						Standard-Absender verwenden{defaultLabel ? ' · ' + defaultLabel : ''}
					</option>
					{#each profiles as profile (profile.id)}
						<option value={profile.id} selected={profile.id === selected}>
							{optionLabel(profile)}
						</option>
					{/each}
				</select>
			</Field>
			<div class="form-actions">
				<button type="submit" class="secondary">Absender speichern</button>
			</div>
		</form>
	{:else if editable}
		<p class="muted small">
			Dieses Objekt nutzt den Standard-Absender. Lege weitere Absender an, um für dieses Objekt
			einen abweichenden Absender zu wählen.
		</p>
	{/if}
	{#if editable && !effective.complete}
		<p>
			Die Absenderanschrift ist unvollständig. Ergänze sie unter
			<a href="/einstellungen/profil#absender">Einstellungen → Profil</a>.
		</p>
	{/if}
	{#if editable}
		<p class="small">
			<a href="/einstellungen/profil#absender">Absender verwalten</a>
		</p>
	{/if}
</details>
