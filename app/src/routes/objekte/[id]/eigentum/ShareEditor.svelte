<script lang="ts">
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import Alert from '#lib/components/Alert.svelte';
	import Field from '#lib/components/Field.svelte';
	import { FULL_SHARE, MAX_OWNERS, parseShare, percentOf } from '#lib/domain/ownership.ts';
	import { distributeCents } from '#lib/money.ts';
	import type { PageProps } from './$types';

	let { data, form }: Pick<PageProps, 'data' | 'form'> = $props();

	const blank = () => ({ id: '', name: '', percent: '' });
	let rows = $state(
		untrack(() =>
			data.shares.length
				? data.shares.map((share) => ({
						id: share.coOwnerId,
						name: '',
						percent: percentOf(share.basisPoints)
					}))
				: [blank(), blank()]
		)
	);
	const total = $derived.by(() => {
		let sum = 0;
		for (const row of rows) {
			if (!row.percent.trim()) continue;
			const points = parseShare(row.percent);
			if (points === null) return null;
			sum += points;
		}
		return sum;
	});

	function divide() {
		const parts = distributeCents(
			FULL_SHARE,
			rows.map(() => 1)
		);
		rows.forEach((row, i) => (row.percent = percentOf(parts[i])));
	}
</script>

<form method="POST" action="?/save&jahr={data.year}" class="card" use:enhance>
	{#each rows as row, index (row)}
		<div class="share-row form-wide">
			{#if data.profiles.length}
				<Field label="Eigentümer {index + 1}">
					<select name="coOwnerId" bind:value={row.id}>
						<option value="">Neues Profil</option>
						{#each data.profiles as profile (profile.id)}
							<option value={profile.id}>{profile.name}</option>
						{/each}
					</select>
				</Field>
			{:else}
				<input type="hidden" name="coOwnerId" value="" />
			{/if}
			{#if !row.id}
				<Field label={data.profiles.length ? 'Neuer Name' : `Eigentümer ${index + 1}`}>
					<input name="name" autocomplete="off" maxlength="120" bind:value={row.name} required />
				</Field>
			{:else}
				<input name="name" type="hidden" value="" />
			{/if}
			<Field label="Anteil in %">
				<input name="percent" inputmode="decimal" bind:value={row.percent} required />
			</Field>
			{#if rows.length > 1}
				<button
					type="button"
					class="secondary small"
					aria-label="Eigentümer {index + 1} entfernen"
					onclick={() => rows.splice(index, 1)}>Entfernen</button
				>
			{/if}
		</div>
	{/each}
	<div class="form-actions">
		{#if rows.length < MAX_OWNERS}
			<button class="secondary small" type="button" onclick={() => rows.push(blank())}
				>Eigentümer hinzufügen</button
			>
		{/if}
		<button class="secondary small" type="button" onclick={divide}>Gleich verteilen</button>
		<span role="status" class="small">
			{#if total === null}
				Bitte gib Anteile von 0,01 bis 100 % mit höchstens zwei Nachkommastellen ein.
			{:else}
				<strong>{percentOf(total)} %</strong>
				{#if total < FULL_SHARE}
					· noch {percentOf(FULL_SHARE - total)} % offen{:else if total > FULL_SHARE}
					· {percentOf(total - FULL_SHARE)} % zu viel{/if}
			{/if}
		</span>
	</div>
	{#if form?.problem}<div class="form-wide">
			<Alert tone="danger"><p>{form.problem}</p></Alert>
		</div>{/if}
	<div class="form-actions">
		<button type="submit">Anteile ab {data.year} speichern</button>
	</div>
</form>

<style>
	.share-row {
		display: flex;
		flex-wrap: wrap;
		align-items: end;
		gap: 0.75rem;
	}
	.share-row :global(.field) {
		flex: 1 1 13rem;
	}
	.share-row :global(.field:last-of-type) {
		flex: 0 1 8rem;
	}
	.share-row button {
		min-height: 2.75rem;
	}
</style>
