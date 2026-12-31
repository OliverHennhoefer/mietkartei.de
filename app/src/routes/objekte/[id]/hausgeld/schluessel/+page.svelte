<script lang="ts">
	import { page } from '$app/state';
	import Field from '#lib/components/Field.svelte';
	import FormDialog from '#lib/components/FormDialog.svelte';
	import { MIN_YEAR, MAX_YEAR, today } from '#lib/dates.ts';
	import { decimal, type AssociationKeyVersion } from '#lib/domain/association-keys.ts';
	import { yearOf } from '#lib/domain/operating-costs.ts';
	import type { FieldErrors } from '#lib/forms/fields.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const editable = $derived(data.role !== 'viewer');
	const errors: FieldErrors<AssociationKeyVersion> | undefined = $derived(form?.errors);
	const editing = $derived(
		data.versions.find((key) => key.id === page.url.searchParams.get('bearbeiten'))
	);
	const source = $derived(
		editing ?? data.versions.find((key) => key.id === page.url.searchParams.get('vorlage'))
	);
	const defaultYear = yearOf(today()) - 1;
</script>

<div class="toolbar">
	<a href="/objekte/{data.property.id}/hausgeld">← Hausgeld</a>
	{#if editable}
		<a class="button" href="?neu">Schlüssel anlegen</a>
	{/if}
</div>
<h2>Schlüssel der WEG</h2>
<p class="muted">
	Diese Vorlagen kannst du in Belegen und beim Import der Hausgeldabrechnung einsetzen. Ändert die
	WEG den Schlüssel, lege für den gleichen Namen eine neue Fassung an. Es gilt die letzte Fassung
	zum Beginn des Belegzeitraums. Gespeicherte Belege bleiben unverändert.
</p>
{#if data.property.ownershipShare != null && data.property.ownershipShareTotal}
	<p>
		Für MEA gelten {decimal(data.property.ownershipShare)} von {decimal(
			data.property.ownershipShareTotal
		)}
		aus den Objektdaten, bis eine eigene Fassung für MEA gilt.
	</p>
{/if}
{#if data.versions.length}
	<ul class="list" aria-label="Schlüssel der WEG">
		{#each data.versions as key (key.id)}
			<li class="card">
				<div>
					<strong>{key.name}</strong> · ab {key.fromYear}
					<div>{decimal(key.share)} von {decimal(key.total)}</div>
				</div>
				{#if editable}
					<div class="form-actions">
						<a href="?bearbeiten={key.id}">Bearbeiten</a>
						<a href="?neu&vorlage={key.id}">Neue Fassung</a>
					</div>
				{/if}
			</li>
		{/each}
	</ul>
{:else}
	<p>Du kannst zum Beispiel die Zahl der Rauchmelder oder die Wohnfläche hinterlegen.</p>
{/if}

{#if editable && (editing || page.url.searchParams.has('neu'))}
	<FormDialog
		title={editing ? 'Schlüssel bearbeiten' : source ? 'Neue Fassung' : 'Schlüssel anlegen'}
		action="?/save"
		deleteAction={editing ? '?/delete' : undefined}
		deleteMessage={editing
			? '„' +
				editing.name +
				'“ ab ' +
				editing.fromYear +
				' löschen? Eine frühere Fassung gilt dann weiter. Gespeicherte Belege bleiben unverändert.'
			: undefined}
		close={page.url.pathname}
	>
		{#if editing}<input type="hidden" name="id" value={editing.id} />{/if}
		<Field label="Name" error={errors?.name}>
			<input
				name="name"
				maxlength="50"
				defaultValue={form?.values.name ?? source?.name ?? ''}
				required
			/>
		</Field>
		<Field label="Gültig ab Jahr" error={errors?.fromYear}>
			<input
				name="fromYear"
				type="number"
				min={MIN_YEAR}
				max={MAX_YEAR}
				defaultValue={form?.values.fromYear ??
					editing?.fromYear ??
					(source ? source.fromYear + 1 : defaultYear)}
				required
			/>
		</Field>
		<Field label="Anteil der Wohnung" error={errors?.share}>
			<input
				name="share"
				inputmode="decimal"
				defaultValue={form?.values.share ?? decimal(source?.share)}
				required
			/>
		</Field>
		<Field label="Summe des Schlüssels" error={errors?.total}>
			<input
				name="total"
				inputmode="decimal"
				defaultValue={form?.values.total ?? decimal(source?.total)}
				required
			/>
		</Field>
	</FormDialog>
{/if}
