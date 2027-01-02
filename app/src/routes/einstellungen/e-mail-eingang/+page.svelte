<script lang="ts">
	import { enhance } from '$app/forms';
	import Alert from '#lib/components/Alert.svelte';
	import ConfirmButton from '#lib/components/ConfirmButton.svelte';
	import DocumentCategoryField from '#lib/components/DocumentCategoryField.svelte';
	import Field from '#lib/components/Field.svelte';
	import PageHeader from '#lib/components/PageHeader.svelte';
	import { dayOf, formatDate, formatDateTime } from '#lib/dates.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	let secretField = $state<HTMLInputElement>();
	let copyState = $state<'ready' | 'copied' | 'manual'>('ready');

	const createdToken = $derived(form && 'token' in form ? form.token : undefined);
	const createdAddress = $derived(form && 'address' in form ? form.address : undefined);
	const displayValue = $derived(createdAddress ?? createdToken);

	$effect(() => {
		void displayValue;
		copyState = 'ready';
	});

	async function copyValue() {
		if (!displayValue) return;
		try {
			await navigator.clipboard.writeText(displayValue);
			copyState = 'copied';
		} catch {
			secretField?.focus();
			secretField?.select();
			copyState = 'manual';
		}
	}
</script>

<svelte:head><title>E-Mail-Eingang | mietkartei</title></svelte:head>
<PageHeader title="E-Mail-Eingang" />

<Alert tone="info" role="note">
	<p class="note-paragraph">
		Leite Rechnungen, Versorgungsabrechnungen und WEG-Unterlagen als E-Mail an deine geheime
		Eingangsadresse weiter. mietkartei speichert gültige Anhänge (PDF, JPG, PNG und WebP bis
		10&nbsp;MB, XML bis 2&nbsp;MB, höchstens 10 je E-Mail) sowie weitergeleitete E-Mails (.eml).
		Eingebettete Signaturbilder werden automatisch ignoriert.
	</p>
	<p class="note-paragraph">
		Der Text der E-Mail wird aus Datenschutzgründen weder gespeichert noch protokolliert. Ohne
		Standardobjekt landen neue Dateien im <a href="/dokumente?unassigned=1">Posteingang</a> und im
		<a href="/betriebskosten/belege/eingang">Belegeingang</a>.
	</p>
</Alert>

{#if form && 'message' in form && form.message}
	<Alert tone="danger"><p>{form.message}</p></Alert>
{/if}
{#if form && 'saved' in form}
	<Alert tone="success"><p>Standardwerte gespeichert.</p></Alert>
{/if}
{#if form && 'revoked' in form}
	<Alert tone="success"><p>Die E-Mail-Eingangsadresse wurde widerrufen.</p></Alert>
{/if}

{#if displayValue}
	<section class="card secret-box" aria-live="polite">
		<h2>{createdAddress ? 'Deine Eingangsadresse' : 'Dein geheimes Token'}</h2>
		<p>
			{#if createdAddress}
				Leite Belege an diese Adresse weiter. Sie wird nur jetzt vollständig angezeigt.
			{:else}
				Es ist keine Empfangsdomain hinterlegt. Verwende dieses Token im Empfängerteil (z.&nbsp;B.
				<code>belege+{createdToken}@deine-domain.de</code>) beim Weiterleiten an
				<code>/api/inbound-email</code>. Es wird nur jetzt angezeigt.
			{/if}
		</p>
		<p class="muted">
			Jede Person, die diese Adresse kennt, kann Dateien in dein Konto senden (kein Absenderfilter).
			Gib sie nicht weiter; erstelle bei Bedarf eine neue Adresse.
		</p>
		<div class="copy-row">
			<input
				bind:this={secretField}
				class="mono"
				readonly
				autocomplete="off"
				spellcheck="false"
				value={displayValue}
				aria-label={createdAddress ? 'E-Mail-Eingangsadresse' : 'Geheimes Token'}
				onfocus={(event) => event.currentTarget.select()}
			/>
			<button type="button" class="secondary" onclick={copyValue}>
				{copyState === 'copied' ? 'Kopiert' : 'Kopieren'}
			</button>
		</div>
		{#if copyState === 'manual'}
			<p class="muted">Kopiere den markierten Wert mit Strg+C (Mac: ⌘+C).</p>
		{/if}
	</section>
{/if}

{#if data.inbox}
	<section class="card status">
		<p>
			Eingangsadresse aktiv seit dem <strong>{formatDate(dayOf(data.inbox.createdAt))}</strong>.
		</p>
		{#if data.domain}
			<p>
				Adresse: <code class="mono">belege+••••••@{data.domain}</code>
			</p>
		{:else}
			<p class="muted">
				Noch keine Empfangsdomain hinterlegt.
				<a href="https://docs.mietkartei.de/selbst-hosten/#e-mail-belegeingang"
					>Anleitung für Selbsthoster</a
				>
			</p>
		{/if}
		<p>
			Empfangene Dateien: <strong>{data.inbox.receivedCount}</strong>
			{#if data.inbox.lastReceivedAt}
				· Zuletzt empfangen am {formatDateTime(data.inbox.lastReceivedAt)}
			{:else}
				· Bisher noch keine Anhänge empfangen
			{/if}
		</p>
	</section>

	<h2>Standardzuordnung</h2>
	<form
		method="POST"
		action="?/defaults"
		class="card form"
		{@attach enhance(() => async ({ update }) => {
			await update({ reset: false });
		})}
	>
		<Field
			label="Standardobjekt (optional)"
			hint="Leer lassen, damit neue Belege zunächst im Posteingang und im Belegeingang landen."
		>
			<select name="defaultPropertyId" value={data.inbox.defaultPropertyId ?? ''}>
				<option value="">Kein Standardobjekt (Posteingang &amp; Belegeingang)</option>
				{#each data.properties as property (property.id)}
					<option value={property.id}>{property.name}</option>
				{/each}
			</select>
		</Field>
		<DocumentCategoryField
			value={data.inbox.defaultCategory}
			hint="Wird automatisch als Dokumentart eingetragen, zum Beispiel Rechnung."
		/>
		<div class="form-actions">
			<button type="submit">Standardwerte speichern</button>
		</div>
	</form>
{:else if !displayValue}
	<p>Es ist noch keine E-Mail-Eingangsadresse eingerichtet.</p>
{/if}

<div class="form-actions inbox-actions">
	{#if data.inbox}
		<ConfirmButton
			action="?/create"
			label="Neue Adresse erstellen"
			tone="secondary"
			message="Wirklich eine neue Eingangsadresse erstellen? Die bisherige Adresse wird sofort ungültig. Standardobjekt und Dokumentart bleiben erhalten."
		/>
		<ConfirmButton
			action="?/revoke"
			label="Adresse widerrufen"
			message="E-Mail-Eingangsadresse wirklich widerrufen? Weitergeleitete E-Mails werden danach abgelehnt."
		/>
	{:else}
		<form method="POST" action="?/create" {@attach enhance()}>
			<button type="submit">Eingangsadresse erstellen</button>
		</form>
	{/if}
</div>

<style>
	:global(.alert) .note-paragraph + .note-paragraph {
		margin-top: 0.5rem;
	}

	.copy-row {
		display: flex;
		gap: 0.5rem;
		align-items: center;
		flex-wrap: wrap;
	}

	.copy-row input {
		flex: 1 1 20rem;
		min-width: 0;
	}

	.mono {
		font-family: var(--font-mono, monospace);
	}

	.secret-box {
		margin-bottom: 1rem;
	}

	.status {
		margin-bottom: 1rem;
	}

	.status p {
		margin: 0.25rem 0;
	}

	.inbox-actions {
		margin-top: 1.25rem;
	}
</style>
