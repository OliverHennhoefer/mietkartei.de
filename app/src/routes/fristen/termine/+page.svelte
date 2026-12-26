<script lang="ts">
	import { page } from '$app/state';
	import Badge from '#lib/components/Badge.svelte';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import Field from '#lib/components/Field.svelte';
	import FormDialog from '#lib/components/FormDialog.svelte';
	import { formatDate } from '#lib/dates.ts';
	import { pluralize } from '#lib/format.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const open = $derived(data.appointments.filter((row) => !row.closedAt));
	const closed = $derived(data.appointments.filter((row) => row.closedAt));
	const viewer = $derived(data.role === 'viewer');
	const creating = $derived(!viewer && page.url.searchParams.has('neu'));
	const errors = $derived<Partial<Record<string, string>> | undefined>(
		form && 'errors' in form ? form.errors : undefined
	);
	const values = $derived<Record<string, string> | undefined>(
		form && 'values' in form ? form.values : undefined
	);

	function summary(row: (typeof data.appointments)[number]): string {
		if (row.slotCount === 0) return 'noch keine Zeitfenster';
		const parts = [pluralize(row.bookingCount, 'Buchung', 'Buchungen')];
		if (row.linkExpired) return parts[0];
		if (!row.closedAt) {
			parts.push(row.freeCount === 0 ? 'ausgebucht' : `${row.freeCount} frei`);
		}
		return parts.join(' · ');
	}
</script>

<h2 class="visually-hidden">Terminvergabe</h2>

{#if open.length === 0}
	<EmptyState
		title="Keine laufende Terminvergabe"
		text="Lege eine Terminvergabe an – zum Beispiel für die jährliche Rauchwarnmelderprüfung, eine Wartung oder Zählerablesung. Du bekommst einen Link und einen fertigen Aushang mit QR-Code zum Ausdrucken."
	/>
{:else}
	<div class="table-wrap">
		<table class="table" aria-label="Laufende Terminvergaben">
			<thead>
				<tr>
					<th>Anlass</th>
					<th>Objekt</th>
					<th>Termine</th>
					<th>Buchungslink</th>
				</tr>
			</thead>
			<tbody>
				{#each open as row (row.id)}
					<tr>
						<td><a href="/fristen/termine/{row.id}">{row.title}</a></td>
						<td>{row.property?.name ?? '–'}</td>
						<td>{summary(row)}</td>
						<td>
							{#if row.linkExpired}
								<Badge>Abgelaufen</Badge>
							{:else if row.linkActive}
								<Badge tone="success">Aktiv</Badge>
							{:else}
								<Badge>Gesperrt</Badge>
							{/if}
						</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
{/if}

{#if closed.length > 0}
	<h2>Abgeschlossen</h2>
	<div class="table-wrap">
		<table class="table" aria-label="Abgeschlossene Terminvergaben">
			<thead>
				<tr>
					<th>Anlass</th>
					<th>Objekt</th>
					<th>Buchungen</th>
					<th>Abgeschlossen</th>
				</tr>
			</thead>
			<tbody>
				{#each closed as row (row.id)}
					<tr>
						<td><a href="/fristen/termine/{row.id}">{row.title}</a></td>
						<td>{row.property?.name ?? '–'}</td>
						<td>{pluralize(row.bookingCount, 'Buchung', 'Buchungen')}</td>
						<td>{formatDate(row.closedAt!)}</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
{/if}

{#if creating}
	<FormDialog
		title="Terminvergabe anlegen"
		action="?/create"
		submitLabel="Terminvergabe anlegen"
		close="/fristen/termine"
	>
		<Field label="Titel" error={errors?.title}>
			<input
				name="title"
				maxlength="120"
				placeholder="z. B. Rauchwarnmelderprüfung"
				defaultValue={values?.title ?? (data.maintenancePropertyId ? 'Wartung' : '')}
				aria-invalid={errors?.title ? 'true' : undefined}
				required
			/>
		</Field>
		{#if data.properties.length > 0}
			<Field label="Objekt (optional)" error={errors?.propertyId}>
				<select
					name="propertyId"
					value={values?.propertyId ?? data.maintenancePropertyId ?? ''}
					aria-invalid={errors?.propertyId ? 'true' : undefined}
				>
					<option value="">Kein Objekt</option>
					{#each data.properties as property (property.id)}
						<option value={property.id}>{property.name}</option>
					{/each}
				</select>
			</Field>
		{/if}
		<Field
			label="Kontakt für Rückfragen (optional)"
			error={errors?.contact}
			hint="Erscheint auf dem Aushang und der Buchungsseite, z. B. deine E-Mail oder Telefonnummer."
		>
			<input
				name="contact"
				maxlength="150"
				placeholder="z. B. mail@beispiel.de oder 0170 …"
				defaultValue={values?.contact ?? data.defaultContact}
				aria-invalid={errors?.contact ? 'true' : undefined}
			/>
		</Field>
		<div class="form-wide">
			<Field label="Hinweis (optional)" error={errors?.note}>
				<textarea
					name="note"
					rows="3"
					maxlength="2000"
					placeholder="z. B. Bitte Zugang zu allen Schlafräumen und dem Flur ermöglichen."
					aria-invalid={errors?.note ? 'true' : undefined}>{values?.note ?? ''}</textarea
				>
			</Field>
		</div>
	</FormDialog>
{/if}
