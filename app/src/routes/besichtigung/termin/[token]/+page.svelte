<script lang="ts">
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import Alert from '#lib/components/Alert.svelte';
	import ConfirmButton from '#lib/components/ConfirmButton.svelte';
	import GuestFooter from '#lib/components/GuestFooter.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const cancelled = $derived(Boolean(form && 'cancelled' in form));
	const invalid = $derived(data.state === 'invalid' || Boolean(form && 'invalid' in form));
	// The page's own address without ?gebucht, to keep for later.
	const own = $derived(`${page.url.origin}${page.url.pathname}`);
</script>

<svelte:head>
	<title>Ihre Besichtigung | mietkartei</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<div class="narrow">
	<h1>Ihre Besichtigung</h1>

	{#if cancelled}
		<p>Ihr Termin ist abgesagt. Der Vermieter sieht das. Sie können diese Seite schließen.</p>
	{:else if invalid || data.state !== 'open'}
		<p>
			Dieser Link gilt nicht mehr. Der Termin wurde abgesagt oder die Wohnung ist vergeben. Bitte
			wenden Sie sich an den Vermieter.
		</p>
	{:else}
		{#if data.booked}
			<Alert tone="success">
				<p>Ihr Termin ist gebucht. Vielen Dank, {data.name}!</p>
			</Alert>
		{/if}
		<div class="card">
			<dl class="details">
				<dt>Termin</dt>
				<dd><strong>{data.slot ?? 'Der Vermieter meldet sich mit einem Termin.'}</strong></dd>
				<dt>Wohnung</dt>
				<dd>{data.unit}</dd>
				<dt>Adresse</dt>
				<dd>{data.address}</dd>
				<dt>Vermieter</dt>
				<dd>{data.landlordName}</dd>
			</dl>
			{#if data.slot}
				<p>
					<a class="button secondary" href="{page.url.pathname}/termin.ics" download
						>In den Kalender eintragen</a
					>
				</p>
			{/if}
		</div>

		<p>
			Bewahren Sie diesen Link auf, etwa als Lesezeichen. Darüber können Sie den Termin verlegen
			oder absagen:
		</p>
		<p class="link"><code>{own}</code></p>

		{#if data.slots.length}
			<h2>Termin verlegen</h2>
			{#if form && 'error' in form}<p class="error" role="alert">{form.error}</p>{/if}
			<form method="POST" action="?/move" class="move" use:enhance>
				<label>
					<span class="visually-hidden">Neuer Termin</span>
					<select name="slotId" required>
						<option value="">Anderen Termin wählen</option>
						{#each data.slots as slot (slot.id)}<option value={slot.id}>{slot.label}</option>{/each}
					</select>
				</label>
				<button type="submit" class="secondary">Verlegen</button>
			</form>
		{/if}

		<h2>Termin absagen</h2>
		<p class="muted">
			Können Sie nicht kommen oder haben Sie kein Interesse mehr, sagen Sie bitte ab. Dann wird der
			Termin für andere frei.
		</p>
		<ConfirmButton
			action="?/cancel"
			label="Termin absagen"
			message="Den Termin wirklich absagen? Sie können ihn danach nicht mehr über diesen Link buchen."
		/>

		<section class="notice">
			<h2>Datenschutzhinweis</h2>
			{#each data.notice as paragraph, index (index)}<p>{paragraph}</p>{/each}
		</section>
	{/if}
	<GuestFooter hosted={data.hosted} />
</div>

<style>
	.link code {
		word-break: break-all;
		font-size: 0.85rem;
	}
	.move {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
		align-items: center;
	}
	.error {
		color: var(--color-danger);
	}
	.notice p {
		font-size: 0.9rem;
	}
</style>
