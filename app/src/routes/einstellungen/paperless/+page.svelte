<script lang="ts">
	import { enhance } from '$app/forms';
	import Alert from '#lib/components/Alert.svelte';
	import DocumentCategoryField from '#lib/components/DocumentCategoryField.svelte';
	import PageHeader from '#lib/components/PageHeader.svelte';
	import Field from '#lib/components/Field.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	let busy = $state(false);
	let message = $derived(form?.message);
	const summary = $derived(form?.summary);
	let tagId = $derived(
		summary?.tagId ?? form?.tags?.find((tag) => tag.id === data.tagId)?.id ?? form?.tags?.[0]?.id
	);
</script>

<svelte:head><title>Paperless-ngx | mietkartei</title></svelte:head>
<PageHeader title="Paperless-ngx" />
<p>
	Übernimm PDFs mit einem bestimmten Tag aus Paperless-ngx. Originale und Tags bleiben dort
	unverändert.
</p>

{#if message}<Alert tone="danger"><p>{message}</p></Alert>{/if}
{#if form?.tested}<Alert tone="success"><p>Verbindung erfolgreich. Die Tags sind geladen.</p></Alert
	>{/if}
{#if form?.disconnected}<p role="status">
		Die Verbindung wurde getrennt. Importierte Dateien bleiben erhalten.
	</p>{/if}

{#if !data.available}
	<p>
		Der Betreiber muss die Paperless-Adresse freigeben und einen Schlüssel für die sichere
		Speicherung des API-Tokens hinterlegen.
		<a href="https://docs.mietkartei.de/selbst-hosten/#paperless-ngx">Anleitung für Selbsthoster</a>
	</p>
{:else}
	<form method="POST" action="?/connect" class="card" use:enhance>
		<Field
			label="Adresse der Paperless-Instanz"
			hint="Die freigegebene Adresse ohne /api, zum Beispiel https://papier.example.org"
		>
			<input name="url" type="url" defaultValue={data.baseUrl} required />
		</Field>
		<Field
			label="API-Token"
			hint={data.connected
				? 'Leer lassen, um das gespeicherte Token weiterzuverwenden.'
				: 'Ein Paperless-Benutzer mit Leserechten für die gewünschten Dokumente und Tags genügt.'}
		>
			<input
				type="password"
				name="token"
				autocomplete="off"
				maxlength="512"
				required={!data.connected}
			/>
		</Field>
		<div class="form-actions">
			<button type="submit"
				>{data.connected
					? 'Verbindung testen und Tags laden'
					: 'Verbindung testen und speichern'}</button
			>
		</div>
	</form>

	{#if summary}
		<p role="status">
			Seite {summary.page} · {summary.imported} neu übernommen · {summary.skipped} bereits vorhanden ·
			{summary.failed.length} fehlgeschlagen
		</p>
		{#if summary.failed.length}
			<Alert tone="warning">
				<ul>
					{#each summary.failed as failure, index (index)}<li>{failure}</li>{/each}
				</ul>
			</Alert>
		{/if}
		<a href={form?.destination ? '/dokumente' : '/dokumente?unassigned=1'}>Dokumente öffnen</a>
	{/if}

	{#if form?.tags?.length}
		<h2>Dokumente holen</h2>
		<form
			method="POST"
			action="?/import"
			class="card"
			use:enhance={() => {
				busy = true;
				return async ({ result, update }) => {
					try {
						// Keep the tag, destination and current page available for a retry.
						if (result.type === 'failure' && typeof result.data?.message === 'string') {
							message = result.data.message;
							return;
						}
						await update({ reset: false });
					} finally {
						busy = false;
					}
				};
			}}
		>
			<input type="hidden" name="url" value={data.baseUrl} />
			<Field label="Paperless-Tag">
				<select name="tagId" bind:value={tagId} required>
					{#each form.tags as tag (tag.id)}<option value={tag.id}>{tag.name}</option>{/each}
				</select>
			</Field>
			{#key tagId}
				<DocumentCategoryField
					value={summary?.tagId === tagId ? form?.category : null}
					hint="Gilt für alle neuen PDFs dieser Auswahl. Bei gemischten Dokumenten kannst du die Art später unter Dokumente einzeln eintragen."
				/>
			{/key}
			<Field label="Neue Dokumente ablegen unter">
				<select name="destination">
					<option value="">Posteingang</option>
					{#each data.destinations as item (item.value)}
						<option value={item.value} selected={form?.destination === item.value}
							>{item.label}</option
						>
					{/each}
				</select>
			</Field>
			<p class="muted form-wide">
				Bis zu zehn PDFs je Seite, höchstens 10 MB je Datei. Bereits importierte Dokumente und ihre
				Zuordnungen bleiben erhalten.
			</p>
			<div class="form-actions">
				<button type="submit" name="page" value="1" disabled={busy}
					>{busy ? 'Lade Dokumente …' : 'Dokumente holen'}</button
				>
				{#if summary && summary.tagId === tagId}
					{#if summary.failed.length && summary.page > 1}
						<button type="submit" name="page" value={summary.page} class="secondary" disabled={busy}
							>Seite erneut versuchen</button
						>
					{/if}
					{#if summary.more}
						<button type="submit" name="page" value={summary.page + 1} disabled={busy}
							>Nächste Seite holen</button
						>
					{/if}
				{/if}
			</div>
		</form>
	{:else if form?.tested}
		<p>Für diesen Zugang sind in Paperless keine Tags sichtbar.</p>
	{/if}
{/if}
{#if data.connected}
	<form method="POST" action="?/disconnect" use:enhance>
		<p class="muted">
			Beim Trennen wird das gespeicherte Token entfernt. Die Dateien bleiben erhalten.
		</p>
		<button type="submit" class="secondary" disabled={busy}>Verbindung trennen</button>
	</form>
{/if}
