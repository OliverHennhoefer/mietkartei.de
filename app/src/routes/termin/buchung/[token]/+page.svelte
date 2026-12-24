<script lang="ts">
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import ConfirmButton from '#lib/components/ConfirmButton.svelte';
	import GuestFooter from '#lib/components/GuestFooter.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const cancelled = $derived(Boolean(form && 'cancelled' in form));
	const invalid = $derived(data.state === 'invalid' || Boolean(form && 'invalid' in form));
	const own = $derived(`${page.url.origin}${page.url.pathname}`);
	let copied = $state(false);
	async function copy() {
		try {
			await navigator.clipboard.writeText(own);
			copied = true;
		} catch {
			copied = false;
		}
	}
</script>

<svelte:head>
	<title>{data.state === 'open' ? data.title : 'Ihr Termin'} | mietkartei</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<div class="booking">
	{#if cancelled}
		<h1>Termin abgesagt</h1>
		<p>Der Vermieter sieht die Absage. Sie können diese Seite schließen.</p>
	{:else if invalid || data.state !== 'open'}
		<h1>Ihr Termin</h1>
		<p>
			Dieser Link gilt nicht mehr. Der Termin wurde abgesagt oder die Terminvergabe wurde
			abgeschlossen. Bitte wenden Sie sich an den Vermieter.
		</p>
	{:else}
		<h1>{data.booked ? 'Termin gebucht' : data.moved ? 'Termin verlegt' : 'Ihr Termin'}</h1>

		<div class="appointment">
			<p class="when">{data.slot}</p>
			<p>
				<strong>{data.title}</strong>{#if data.address}
					· {data.address}{/if}
			</p>
			{#if data.note}<p class="muted">Hinweis: {data.note}</p>{/if}
			{#if data.landlordName}<p class="muted">Vermieter: {data.landlordName}</p>{/if}
			{#if data.contact}<p class="muted">Bei Rückfragen: {data.contact}</p>{/if}
			<a class="button" href="{page.url.pathname}/termin.ics" download>In den Kalender</a>
		</div>

		<p class="keep">
			Über diese Seite können Sie den Termin später verlegen oder absagen. Speichern Sie sie als
			Lesezeichen oder kopieren Sie den Link.
		</p>
		<button type="button" class="secondary wide" onclick={copy}
			>{copied ? 'Link kopiert' : 'Link kopieren'}</button
		>

		{#if data.slots.length || (form && 'error' in form)}
			<h2>Termin verlegen</h2>
			{#if form && 'error' in form}<p class="error" role="alert">{form.error}</p>{/if}
			{#if data.slots.length}
				<form method="POST" action="?/move" class="move" use:enhance>
					<label>
						<span class="visually-hidden">Neuer Termin</span>
						<select name="slotId" required>
							<option value="">Anderen Termin wählen</option>
							{#each data.slots as slot (slot.id)}<option value={slot.id}>{slot.label}</option
								>{/each}
						</select>
					</label>
					<button type="submit" class="secondary">Verlegen</button>
				</form>
			{:else}
				<p class="muted">Im Moment ist kein anderer Termin frei.</p>
			{/if}
		{/if}

		<h2>Termin absagen</h2>
		<p class="muted">
			Sagen Sie bitte ab, wenn Sie den Termin nicht wahrnehmen können. Dann wird das Zeitfenster
			wieder frei.
		</p>
		<ConfirmButton
			action="?/cancel"
			label="Termin absagen"
			message="Den Termin wirklich absagen? Danach gilt dieser Link nicht mehr."
		/>

		<details class="notice">
			<summary>Datenschutzhinweis</summary>
			{#each data.notice as paragraph, index (index)}<p>{paragraph}</p>{/each}
		</details>
	{/if}
	<GuestFooter hosted={data.hosted} />
</div>

<style>
	.booking {
		max-width: 36rem;
		margin: 0 auto;
	}
	.appointment {
		padding: 1rem 1.25rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius);
		background: var(--color-surface);
	}
	.appointment p {
		margin: 0.15rem 0;
	}
	.appointment .button {
		margin-top: 0.75rem;
	}
	.when {
		font-size: 1.2rem;
		font-weight: 600;
	}
	.keep {
		margin: 1.25rem 0 0.5rem;
	}
	.wide {
		width: 100%;
	}
	h2 {
		margin-top: 2rem;
		font-size: 1.1rem;
	}
	.move {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
	}
	.move label {
		flex: 1 1 14rem;
		min-width: 0;
	}
	.move select {
		width: 100%;
	}
	.error {
		color: var(--color-danger);
	}
	.notice {
		margin-top: 2rem;
		font-size: 0.9rem;
	}
	.notice summary {
		cursor: pointer;
		color: var(--color-muted);
	}
</style>
