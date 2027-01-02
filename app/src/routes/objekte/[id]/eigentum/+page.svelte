<script lang="ts">
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import Alert from '#lib/components/Alert.svelte';
	import CoOwnerFields from '#lib/components/CoOwnerFields.svelte';
	import { percentOf } from '#lib/domain/ownership.ts';
	import type { FieldErrors } from '#lib/forms/fields.ts';
	import type { CoOwnerInput } from '#lib/forms/ownership.ts';
	import ShareEditor from './ShareEditor.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	let year = $derived(data.year);
	const changingYear = $derived(year !== data.year);
	const from = $derived(data.shares[0]?.fromYear);
	const next = $derived(data.changes.filter((change) => change.start > data.year).at(-1)?.start);
	const active = $derived(data.active);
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
			bind:value={year}
			required
		/></label
	>
	<button type="submit" class="secondary">Anzeigen</button>
	{#if !changingYear && from && data.year <= data.current}
		<a href="/objekte/{data.property.id}/steuer?jahr={data.year}">Steuerübersicht</a>
		<a href="/auswertung?objekt={data.property.id}&jahr={data.year}">Auswertung</a>
	{/if}
</form>

{#if changingYear}
	<Alert><p>Klicke auf „Anzeigen“, um die Anteile für das gewählte Jahr zu bearbeiten.</p></Alert>
{:else if page.url.searchParams.has('gespeichert') && !form}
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

<fieldset disabled={changingYear} aria-label="Verteilung ab {data.year}">
	{#key distribution}
		<ShareEditor {data} {form} />
	{/key}

	{#if from === data.year}
		<details>
			<summary>Verteilung ab {data.year} entfernen</summary>
			<p>
				Danach gilt wieder die vorherige Verteilung. Gibt es keine, bleiben diese Jahre ohne
				Aufteilung. Die Profile bleiben erhalten. Ungenutzte Profile kannst du in der
				<a href="/objekte">Objektliste</a> löschen.
			</p>
			<form method="POST" action="?/remove&jahr={data.year}">
				<button type="submit" class="danger small">Verteilung entfernen</button>
			</form>
		</details>
	{/if}
</fieldset>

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
			Angaben. Die IBAN dient dem internen Ausgleich. Absender und Mietkonto lassen sich je Objekt
			festlegen, der DATEV-Buchungsstapel bleibt gemeinsam. Ein Profil vergibt keinen Zugang.
		</p>
		{#each active as profile (profile.id)}
			{@const errors =
				form?.id === profile.id ? (form.errors as FieldErrors<CoOwnerInput>) : undefined}
			{@const values = form?.id === profile.id ? form.values : undefined}
			<details class="card" {...errors || form?.savedProfile === profile.id ? { open: true } : {}}>
				<summary>{profile.name}</summary>
				{#if form?.savedProfile === profile.id}<Alert tone="success"
						><p>Profil gespeichert.</p></Alert
					>{/if}
				<form method="POST" action="?/profile&jahr={data.year}" class="form" use:enhance>
					<CoOwnerFields {profile} {errors} {values} />
					<div class="form-actions"><button type="submit">Profil speichern</button></div>
				</form>
			</details>
		{/each}
	</section>
{/if}

<style>
	fieldset {
		display: contents;
	}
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
