<script lang="ts">
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import Alert from '#lib/components/Alert.svelte';
	import Field from '#lib/components/Field.svelte';
	import { percentOf } from '#lib/domain/ownership.ts';
	import type { FieldErrors } from '#lib/forms/fields.ts';
	import type { CoOwnerInput } from '#lib/forms/ownership.ts';
	import ShareEditor from './ShareEditor.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	const from = $derived(data.shares[0]?.fromYear);
	const next = $derived(data.changes.filter((change) => change.start > data.year).at(-1)?.start);
	const active = $derived(data.active);
	const unused = $derived(data.profiles.filter((profile) => !profile.used));
	// Renaming a profile must not discard unsaved changes in the separate share form.
	const distribution = $derived(
		JSON.stringify([
			data.property.id,
			data.year,
			data.shares.map((share) => [share.coOwnerId, share.basisPoints])
		])
	);
</script>

<h2>Eigentumsanteile</h2>
<p class="muted">
	Wer besitzt dieses Objekt? Lege die Anteile einmal fest. Sie gelten für ganze Kalenderjahre bis
	zur nächsten Änderung.
	{#if data.property.kind === 'condominium'}Der Miteigentumsanteil der Wohnung an der WEG bleibt
		unverändert.{/if}
</p>
<form method="GET" class="toolbar filters">
	<label class="inline"
		>Jahr <input
			type="number"
			name="jahr"
			min="1900"
			max="9999"
			value={data.year}
			required
		/></label
	>
	<button type="submit" class="secondary small">Anzeigen</button>
	{#if from && data.year <= data.current}
		<a href="/objekte/{data.property.id}/steuer?jahr={data.year}">Steuerübersicht</a>
		<a href="/auswertung?objekt={data.property.id}&jahr={data.year}">Auswertung</a>
	{/if}
</form>

{#if page.url.searchParams.has('gespeichert') && !form}
	<Alert tone="success"><p>Die Anteile ab {data.year} sind gespeichert.</p></Alert>
{/if}

<p>
	{#if from === data.year}
		Du bearbeitest die Verteilung ab {from}.
	{:else if from}
		Für {data.year} gilt die Verteilung von {from}. Speichern legt eine neue Verteilung ab {data.year}
		an.
	{:else}
		Für {data.year} ist noch keine Verteilung hinterlegt.
	{/if}
	{#if next}Ab {next} gilt die nächste gespeicherte Verteilung.{/if}
</p>

{#key distribution}
	<ShareEditor {data} {form} />
{/key}

{#if from === data.year}
	<details>
		<summary>Verteilung ab {data.year} entfernen</summary>
		<p>
			Danach gilt wieder die vorherige Verteilung. Gibt es keine, bleiben diese Jahre ohne
			Aufteilung. Die Profile bleiben erhalten.
		</p>
		<form method="POST" action="?/remove&jahr={data.year}">
			<button type="submit" class="danger small">Verteilung entfernen</button>
		</form>
	</details>
{/if}

{#if data.changes.length}
	<section>
		<h2>Verlauf</h2>
		<ul class="list">
			{#each data.changes as change (change.start)}
				<li class="card">
					<a href="?jahr={change.start}">Ab {change.start}</a>
					<span
						>{change.shares
							.map((share) => `${share.name} ${percentOf(share.basisPoints)} %`)
							.join(' · ')}</span
					>
				</li>
			{/each}
		</ul>
	</section>
{/if}

{#if active.length}
	<section>
		<h2>Eigentümerprofile</h2>
		<p class="muted">
			Änderungen am Profil gelten für alle Objekte und Jahre. Nur der Kontoinhaber sieht diese
			Angaben. Die IBAN dient dem internen Ausgleich. Absender, Mietkonto und DATEV-Buchungsstapel
			bleiben gemeinsam. Ein Profil vergibt keinen Zugang.
		</p>
		{#each active as profile (profile.id)}
			{@const errors =
				form?.id === profile.id ? (form.errors as FieldErrors<CoOwnerInput>) : undefined}
			{@const values = form?.id === profile.id ? form.values : undefined}
			<details class="card" open={!!errors || form?.savedProfile === profile.id}>
				<summary>{profile.name}</summary>
				{#if form?.savedProfile === profile.id}<Alert tone="success"
						><p>Profil gespeichert.</p></Alert
					>{/if}
				<form method="POST" action="?/profile&jahr={data.year}" class="form" use:enhance>
					<input type="hidden" name="id" value={profile.id} />
					<Field label="Name" error={errors?.name}
						><input
							name="name"
							defaultValue={values?.name ?? profile.name}
							maxlength="120"
							required
						/></Field
					>
					<Field label="IBAN (optional)" error={errors?.iban}
						><input
							name="iban"
							autocomplete="off"
							defaultValue={values?.iban ?? profile.iban ?? ''}
						/></Field
					>
					<Field label="Steuernummer (optional)" error={errors?.taxNumber}
						><input
							name="taxNumber"
							defaultValue={values?.taxNumber ?? profile.taxNumber ?? ''}
						/></Field
					>
					<Field label="DATEV-Beraternummer (optional)" error={errors?.advisorNumber}
						><input
							name="advisorNumber"
							inputmode="numeric"
							defaultValue={values?.advisorNumber ?? profile.datevAdvisorNumber ?? ''}
						/></Field
					>
					<Field label="DATEV-Mandantennummer (optional)" error={errors?.clientNumber}
						><input
							name="clientNumber"
							inputmode="numeric"
							defaultValue={values?.clientNumber ?? profile.datevClientNumber ?? ''}
						/></Field
					>
					<div class="form-actions"><button type="submit">Profil speichern</button></div>
				</form>
			</details>
		{/each}
	</section>
{/if}
{#if unused.length}
	<details>
		<summary>Profile ohne Objekt ({unused.length})</summary>
		<p>
			Diese Profile sind in keinem Jahr einem Objekt zugeordnet. Du kannst sie wiederverwenden oder
			dauerhaft löschen.
		</p>
		{#each unused as profile (profile.id)}
			<form
				method="POST"
				class="form-actions"
				action="?/deleteProfile&jahr={data.year}"
				use:enhance
			>
				<input type="hidden" name="id" value={profile.id} />
				{profile.name}
				<button type="submit" class="danger small">Profil löschen</button>
			</form>
		{/each}
	</details>
{/if}

<style>
	input[name='jahr'] {
		width: 7rem;
	}
	details {
		margin-top: 1rem;
	}
	summary {
		cursor: pointer;
		font-weight: 500;
		overflow-wrap: anywhere;
	}
	details[open] summary {
		margin-bottom: 1rem;
	}
</style>
