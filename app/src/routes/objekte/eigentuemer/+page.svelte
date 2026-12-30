<script lang="ts">
	import { page } from '$app/state';
	import CoOwnerFields from '#lib/components/CoOwnerFields.svelte';
	import CreateButton from '#lib/components/CreateButton.svelte';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import FormDialog from '#lib/components/FormDialog.svelte';
	import PageHeader from '#lib/components/PageHeader.svelte';
	import { percentOf } from '#lib/domain/ownership.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	const list = $derived(`/objekte/eigentuemer?jahr=${data.year}`);
	const editing = $derived(data.editing);
	const refused = $derived(form?.id === (editing?.id ?? null) ? form : null);
	const unused = $derived(
		data.profiles.find((profile) => profile.id === editing?.id)?.used === false
	);
</script>

<PageHeader
	title="Eigentümerprofile"
	back={{ href: '/objekte', label: 'Alle Objekte' }}
	lead="Hier verwaltest du die Profile für alle Objekte. Die Anteile legst du am jeweiligen Objekt unter „Eigentum“ fest."
>
	{#snippet actions()}
		<CreateButton href="{list}&neu" label="Profil anlegen" data-sveltekit-reset={false} />
	{/snippet}
</PageHeader>

{#if data.profiles.length === 0}
	<EmptyState
		title="Noch keine Eigentümerprofile"
		text="Du kannst schon vor dem ersten Objekt Profile anlegen und sie später den Objekten zuordnen."
	/>
{:else}
	<form method="GET" class="toolbar filters">
		<label class="inline"
			>Jahr
			<input type="number" name="jahr" min="1900" max="9999" value={data.year} required />
		</label>
		<button type="submit" class="secondary small">Anzeigen</button>
	</form>
	<h2>Eigentumsanteile {data.year}</h2>
	<ul class="list" aria-label="Eigentümerprofile">
		{#each data.profiles as profile (profile.id)}
			<li class="card">
				<h3>{profile.name}</h3>
				<a
					href="{list}&bearbeiten={encodeURIComponent(profile.id)}"
					data-sveltekit-reset="false"
					data-sveltekit-preload-data="false"
					class="button secondary small"
					aria-label="Profil von {profile.name} bearbeiten">Bearbeiten</a
				>
				{#if profile.shares.length}
					<ul class="properties">
						{#each profile.shares as share (share.propertyId)}
							{const id = $derived(encodeURIComponent(share.propertyId))}
							<li>
								<span>
									<a href="/objekte/{id}">{share.name}</a>
									{#if share.archived}<span class="muted">(archiviert)</span>{/if}
									· <strong>{percentOf(share.basisPoints)} %</strong>
									<span class="muted">ab {share.fromYear}</span>
								</span>
								<span class="links">
									<a href="/objekte/{id}/eigentum?jahr={data.year}">Eigentum</a>
									{#if data.year <= data.current}
										<a href="/objekte/{id}/steuer?jahr={data.year}">Steuerübersicht</a>
										<a href="/auswertung?objekt={id}&jahr={data.year}">Auswertung</a>
									{/if}
								</span>
							</li>
						{/each}
					</ul>
				{:else}
					<span class="muted empty">
						{profile.used
							? `Keine Anteile im Jahr ${data.year}.`
							: 'Noch keinem Objekt zugeordnet.'}
					</span>
				{/if}
			</li>
		{/each}
	</ul>
{/if}

{#if editing || page.url.searchParams.has('neu')}
	{#key editing?.id}
		<FormDialog
			title={editing ? 'Eigentümerprofil bearbeiten' : 'Eigentümerprofil anlegen'}
			action={editing ? '?/update' : '?/create'}
			submitLabel={editing ? 'Profil speichern' : 'Profil anlegen'}
			close={list}
			deleteAction={unused ? '?/delete' : undefined}
			deleteMessage={`Profil „${editing?.name}“ mit allen Bank- und Steuerdaten unwiderruflich löschen?`}
		>
			<p class="muted form-wide">
				Nur der Kontoinhaber sieht diese Angaben. Änderungen gelten für alle Objekte und Jahre. Das
				Profil vergibt keinen Zugang.
			</p>
			<CoOwnerFields
				profile={editing ?? undefined}
				errors={refused?.errors}
				values={refused?.values}
			/>
			{#if editing && !unused}
				<p class="muted form-wide">
					Du kannst das Profil erst löschen, wenn es in keinem Jahr mehr einem Objekt zugeordnet
					ist.
				</p>
			{/if}
		</FormDialog>
	{/key}
{/if}

<style>
	input[name='jahr'] {
		width: 7rem;
	}
	h3 {
		margin: 0;
		overflow-wrap: anywhere;
	}
	.empty,
	.properties {
		width: 100%;
	}
	.properties {
		list-style: none;
		padding: 0;
		margin: 0;
		overflow-wrap: anywhere;
	}
	.properties li,
	.links {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem 1rem;
	}
	.properties li {
		justify-content: space-between;
		align-items: baseline;
		padding-block: 0.65rem;
	}
	.properties li + li {
		border-top: 1px solid var(--color-border);
	}
	.properties a {
		text-decoration: underline;
	}
	.links {
		font-size: var(--text-sm);
	}
</style>
