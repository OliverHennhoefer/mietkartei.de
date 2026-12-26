<script lang="ts">
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import Alert from '#lib/components/Alert.svelte';
	import Badge from '#lib/components/Badge.svelte';
	import ConfirmButton from '#lib/components/ConfirmButton.svelte';
	import CreateButton from '#lib/components/CreateButton.svelte';
	import Field from '#lib/components/Field.svelte';
	import FormDialog from '#lib/components/FormDialog.svelte';
	import PageHeader from '#lib/components/PageHeader.svelte';
	import PreviewLink from '#lib/components/PreviewLink.svelte';
	import { formatDate, today } from '#lib/dates.ts';
	import { slotEnd } from '#lib/domain/appointments.ts';
	import { qrPath } from '#lib/domain/qr.ts';
	import { pluralize } from '#lib/format.ts';
	import { MAX_SLOTS_PER_BLOCK, slotStarts } from '#lib/forms/appointments.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const appointment = $derived(data.appointment);
	const base = $derived(`/fristen/termine/${appointment.id}`);
	const open = $derived(!appointment.closedAt);
	const viewer = $derived(data.role === 'viewer');

	const editRefused = $derived(
		form && 'edit' in form
			? (form as {
					errors: Partial<Record<string, string>>;
					values: Record<string, string>;
				})
			: undefined
	);
	const slotsRefused = $derived(
		form && 'slotsRefused' in form
			? (form as {
					errors: Partial<Record<string, string>>;
					values: Record<string, string>;
				})
			: undefined
	);
	const addingSlots = $derived(
		open && !viewer && page.url.searchParams.has('termine') && !(form && 'slotsAdded' in form)
	);
	let slotFrom = $derived(addingSlots ? (slotsRefused?.values?.from ?? '09:00') : '09:00');
	let slotTo = $derived(addingSlots ? (slotsRefused?.values?.to ?? '12:00') : '12:00');
	let slotMinutes = $derived<string | number | null>(
		addingSlots ? (slotsRefused?.values?.minutes ?? '15') : '15'
	);
	let slotCapacity = $derived<string | number | null>(
		addingSlots ? (slotsRefused?.values?.capacity ?? '1') : '1'
	);
	const clock = /^([01]\d|2[0-3]):[0-5]\d$/;
	const slotPreview = $derived.by(() => {
		if (!clock.test(slotFrom) || !clock.test(slotTo)) return undefined;
		const minutes = Number(slotMinutes);
		const capacity = Number(slotCapacity);
		if (!Number.isInteger(minutes) || minutes < 5 || minutes > 240) return undefined;
		if (slotTo <= slotFrom) return 'Das Ende muss nach dem Beginn liegen.';
		const starts = slotStarts({ from: slotFrom, to: slotTo, minutes });
		if (starts.length === 0) return 'In diese Zeit passt kein Termin dieser Länge.';
		if (starts.length > MAX_SLOTS_PER_BLOCK) {
			return `Höchstens ${MAX_SLOTS_PER_BLOCK} Termine an einem Tag möglich.`;
		}
		const end = slotEnd({ startsAt: `2000-01-01T${starts.at(-1)}`, minutes });
		const places =
			Number.isInteger(capacity) && capacity >= 1 && capacity <= 50
				? `, ${starts.length === 1 ? '' : 'je '}${pluralize(capacity, 'Platz', 'Plätze')}`
				: '';
		return `${pluralize(starts.length, 'Termin', 'Termine')} (${starts[0]}–${end} Uhr${places})`;
	});
	let slotsFeedback = $state<{ slotsAdded: number; slotsDay: string; linkRotated?: boolean }>();
	$effect(() => {
		if (addingSlots) slotsFeedback = undefined;
	});
	const slotsShown = $derived(
		addingSlots
			? undefined
			: (slotsFeedback ??
					(form && 'slotsAdded' in form
						? {
								slotsAdded: form.slotsAdded,
								slotsDay: form.slotsDay,
								linkRotated: 'linkRotated' in form && form.linkRotated === true
							}
						: undefined))
	);
	const linkRotated = $derived(
		Boolean(
			data.bookingUrl &&
			((form && 'linkRotated' in form && form.linkRotated === true) || slotsShown?.linkRotated)
		)
	);
	const slotDays = $derived.by(() => {
		const groups: { day: string; slots: PageProps['data']['slots'] }[] = [];
		for (const slot of data.slots) {
			const group = groups.at(-1);
			if (group?.day === slot.day) group.slots.push(slot);
			else groups.push({ day: slot.day, slots: [slot] });
		}
		return groups;
	});
	const qr = $derived(data.bookingUrl ? qrPath(data.bookingUrl) : undefined);

	let copied = $state(false);
	$effect(() => {
		void data.bookingUrl;
		copied = false;
	});
	async function copyLink(url: string) {
		try {
			await navigator.clipboard.writeText(url);
			copied = true;
		} catch {
			copied = false;
		}
	}
</script>

<PageHeader title={appointment.title} back={{ href: '/fristen/termine', label: 'Terminvergabe' }}>
	{#snippet actions()}
		{#if open && !viewer}
			<a class="button secondary" href="?bearbeiten=1" data-sveltekit-reset="false">Bearbeiten</a>
		{/if}
	{/snippet}
</PageHeader>

{#if form && 'closed' in form}
	<Alert tone="success">
		<p>Die Terminvergabe ist abgeschlossen. Der Buchungslink gilt nicht mehr.</p>
	</Alert>
{/if}
{#if !data.landlordComplete && open}
	<Alert tone="warning">
		<p>
			Auf dem Aushang und im Datenschutzhinweis stehen dein Name und deine Anschrift. Trage sie
			unter <a href="/einstellungen/profil">Profil</a> ein.
		</p>
	</Alert>
{/if}

<div class="card">
	<dl class="details">
		{#if appointment.property}
			<dt>Objekt</dt>
			<dd>
				<a href="/objekte/{appointment.property.id}">{appointment.property.name}</a>
				<span class="muted small">
					· {appointment.property.street}, {appointment.property.postalCode}
					{appointment.property.city}
				</span>
			</dd>
		{/if}
		{#if appointment.contact}
			<dt>Kontakt</dt>
			<dd>{appointment.contact}</dd>
		{/if}
		{#if appointment.note}
			<dt>Hinweis</dt>
			<dd class="notes">{appointment.note}</dd>
		{/if}
		<dt>Status</dt>
		<dd>
			{#if !open}
				<Badge>Abgeschlossen am {formatDate(appointment.closedAt!)}</Badge>
			{:else if data.linkExpired}
				<Badge>Alle Zeitfenster beendet</Badge>
			{:else}
				<Badge tone="info">Läuft</Badge>
			{/if}
		</dd>
	</dl>
</div>

<div class="heading-row">
	<h2>Zeitfenster</h2>
	{#if open && !viewer}
		<CreateButton href="?termine" label="Termine anlegen" data-sveltekit-reset={false} />
	{/if}
</div>
{#if slotsShown}
	<p role="status">
		{slotsShown.slotsAdded === 0
			? `Am ${slotsShown.slotsDay} gibt es diese Termine schon.`
			: `${slotsShown.slotsAdded === 1 ? 'Ein Termin' : `${slotsShown.slotsAdded} Termine`} am ${slotsShown.slotsDay} angelegt.${slotsShown.linkRotated && data.bookingUrl ? ' Ein neuer Buchungslink ist aktiv; frühere Links und QR-Codes gelten nicht mehr.' : ''}`}
	</p>
{/if}
{#if form && 'bookingCancelled' in form}
	<p role="status">Die Buchung wurde storniert; der Platz ist wieder frei.</p>
{/if}
{#if form && 'slotMessage' in form}
	<Alert tone="warning"><p>{form.slotMessage}</p></Alert>
{/if}
{#if data.slots.length === 0}
	<p class="muted">
		Lege Zeitfenster an, aus denen die Bewohner oder Gäste selbst wählen können – zum Beispiel einen
		Vormittag in 15-Minuten-Schritten.
	</p>
{:else}
	<div class="card slot-days">
		{#each slotDays as group (group.day)}
			<div class="slot-day">
				<h3>{group.slots[0].label.split(', ').slice(0, 2).join(', ')}</h3>
				<ul class="slot-list">
					{#each group.slots as slot (slot.id)}
						<li class:past={slot.past}>
							<span class="slot-time">{slot.label.split(', ')[2]}</span>
							<div class="slot-booked">
								{#if slot.booked.length > 0}
									<ul class="bookings">
										{#each slot.booked as person (person.id)}
											<li>
												<span>
													<strong>{person.name}</strong>{#if person.note}
														· {person.note}{/if}
													{#if person.phone || person.email}
														<span class="muted small">
															({[person.phone, person.email].filter(Boolean).join(', ')})
														</span>
													{/if}
												</span>
												{#if open && !viewer}
													<ConfirmButton
														action="?/cancelBooking"
														label="Stornieren"
														tone="secondary"
														small
														message="Buchung von {person.name} wirklich stornieren? Es wird keine E-Mail verschickt."
													>
														<input type="hidden" name="bookingId" value={person.id} />
													</ConfirmButton>
												{/if}
											</li>
										{/each}
									</ul>
								{/if}
								{#if open && !slot.past && slot.free > 0}
									<span class="muted">
										{slot.capacity === 1
											? 'frei'
											: `${slot.free} von ${slot.capacity} Plätzen frei`}
									</span>
								{/if}
							</div>
							{#if open && !viewer && slot.booked.length === 0}
								<form method="POST" action="?/deleteSlot" use:enhance>
									<input type="hidden" name="slotId" value={slot.id} />
									<button
										type="submit"
										class="secondary small"
										aria-label="Termin {slot.label} löschen">Löschen</button
									>
								</form>
							{/if}
						</li>
					{/each}
				</ul>
			</div>
		{/each}
	</div>
{/if}

{#if open}
	<h2>Link &amp; Aushang</h2>
	<div class="card">
		{#if data.linkExpired}
			<p>
				Der Buchungslink ist mit dem letzten Zeitfenster abgelaufen. Alle Buchungen bleiben
				erhalten. Wenn du neue Zeitfenster anlegst, bleiben frühere Links und QR-Codes ungültig.
			</p>
		{:else}
			<p>
				Hänge den Aushang mit QR-Code im Treppenhaus aus oder teile den Link. Gäste buchen ohne
				Konto. Der Link läuft automatisch am Ende des letzten Zeitfensters ab. Im PDF-Dialog kannst
				du den Text vor dem Drucken direkt anpassen.
			</p>
		{/if}
		{#if linkRotated}
			<Alert tone="success">
				<p>
					Ein neuer Buchungslink ist aktiv; der alte Link und frühere QR-Codes gelten nicht mehr.
				</p>
			</Alert>
		{:else if form && 'linkRevoked' in form && !data.linkExpired}
			<p class="muted">Der Buchungslink ist gesperrt. Bestehende Buchungen bleiben erhalten.</p>
		{:else if form && 'noticeReset' in form}
			<p role="status">Der Aushang-Text wurde auf den Standardtext zurückgesetzt.</p>
		{/if}
		{#if data.bookingUrl}
			{#if !data.hosted && !data.demo && data.localBookingLink}
				<Alert tone="warning" role="note">
					<p>
						Der Link ist möglicherweise nur in deinem Netzwerk erreichbar. Teste den QR-Code vor dem
						Drucken über mobile Daten.
					</p>
				</Alert>
			{/if}
			<div class="share">
				{#if qr}
					<svg viewBox="0 0 {qr.size} {qr.size}" role="img" aria-label="QR-Code des Buchungslinks">
						<path d={qr.path} />
					</svg>
				{/if}
				<div>
					<p>
						<input
							class="link"
							readonly
							value={data.bookingUrl}
							aria-label="Link zur Terminbuchung"
						/>
					</p>
					{#if data.bookingUrl.includes('/t/')}
						<p class="muted">
							Der Code funktioniert auch ohne Bindestriche und mit Großbuchstaben.
						</p>
					{/if}
					<div class="toolbar">
						<PreviewLink
							href="{base}/aushang"
							text={viewer ? undefined : `${base}/aushang/text`}
							title="Aushang {appointment.title}"
							class="button">Aushang als PDF</PreviewLink
						>
						<button type="button" class="secondary" onclick={() => copyLink(data.bookingUrl!)}
							>{copied ? 'Kopiert' : 'Link kopieren'}</button
						>
					</div>
				</div>
			</div>
		{:else if !data.linkExpired}
			<p class="muted">Der Buchungslink ist gesperrt.</p>
		{/if}
		{#if !viewer && !data.linkExpired}
			<div class="toolbar link-actions">
				{#if data.bookingUrl}
					<ConfirmButton
						action="?/rotateLink"
						label="Neuen Link erstellen"
						tone="secondary"
						message="Neuen Buchungslink erstellen? Der bisherige Link und bereits gedruckte QR-Codes gelten danach nicht mehr."
					/>
					<form method="POST" action="?/revokeLink" use:enhance>
						<button type="submit" class="secondary">Link sperren</button>
					</form>
				{:else}
					<form method="POST" action="?/rotateLink" use:enhance>
						<button type="submit" class="secondary">Link wieder aktivieren</button>
					</form>
				{/if}
				{#if appointment.hasCustomNotice}
					<ConfirmButton
						action="?/resetNotice"
						label="Aushang-Text zurücksetzen"
						tone="secondary"
						message="Den angepassten Aushang-Text verwerfen und wieder den Standardtext verwenden?"
					/>
				{/if}
			</div>
		{/if}
	</div>
{/if}

{#if !viewer}
	<h2>{open ? 'Terminvergabe beenden' : 'Terminvergabe löschen'}</h2>
	{#if open}
		<p class="muted">
			Abschließen sperrt den Buchungslink und verschiebt die Terminvergabe nach unten in die
			abgeschlossenen Einträge. Die gebuchten Termine bleiben dokumentiert.
		</p>
		<div class="toolbar">
			<ConfirmButton
				action="?/close"
				label="Terminvergabe abschließen"
				tone="secondary"
				message="Terminvergabe abschließen? Der Buchungslink gilt danach nicht mehr."
			/>
		</div>
	{/if}
	<p class="muted">
		Löschen entfernt die Terminvergabe mit allen Zeitfenstern und Buchungen sofort.
	</p>
	<ConfirmButton
		action="?/delete"
		label="Terminvergabe löschen"
		message="Terminvergabe mit allen Zeitfenstern und Buchungen endgültig löschen?"
	/>
{/if}

{#if addingSlots}
	<FormDialog
		title="Zeitfenster anlegen"
		action="?/addSlots"
		submitLabel="Termine anlegen"
		close={base}
		onsaved={(saved) => {
			if (typeof saved?.slotsAdded === 'number' && typeof saved?.slotsDay === 'string') {
				slotsFeedback = {
					slotsAdded: saved.slotsAdded,
					slotsDay: saved.slotsDay,
					linkRotated: saved.linkRotated === true
				};
			}
		}}
	>
		<Field label="Tag" error={slotsRefused?.errors?.date}>
			<input
				name="date"
				type="date"
				min={today()}
				defaultValue={slotsRefused?.values?.date ?? ''}
				aria-invalid={slotsRefused?.errors?.date ? 'true' : undefined}
				required
			/>
		</Field>
		<Field label="Von" error={slotsRefused?.errors?.from}>
			<input
				name="from"
				type="time"
				bind:value={slotFrom}
				aria-invalid={slotsRefused?.errors?.from ? 'true' : undefined}
				required
			/>
		</Field>
		<Field label="Bis" error={slotsRefused?.errors?.to}>
			<input
				name="to"
				type="time"
				bind:value={slotTo}
				aria-invalid={slotsRefused?.errors?.to ? 'true' : undefined}
				required
			/>
		</Field>
		<Field
			label="Minuten je Termin"
			error={slotsRefused?.errors?.minutes}
			hint="Die Zeit von–bis wird in gleich lange Termine aufgeteilt."
		>
			<input
				name="minutes"
				type="number"
				min="5"
				max="240"
				step="5"
				bind:value={slotMinutes}
				aria-invalid={slotsRefused?.errors?.minutes ? 'true' : undefined}
				required
			/>
		</Field>
		<Field label="Plätze je Termin" error={slotsRefused?.errors?.capacity}>
			<input
				name="capacity"
				type="number"
				min="1"
				max="50"
				bind:value={slotCapacity}
				aria-invalid={slotsRefused?.errors?.capacity ? 'true' : undefined}
				required
			/>
		</Field>
		{#if slotPreview}
			<p class="preview form-wide muted small" aria-live="polite">{slotPreview}</p>
		{/if}
	</FormDialog>
{/if}

{#if data.editing && !viewer}
	<FormDialog title="Terminvergabe bearbeiten" action="?/update" close={base}>
		<Field label="Titel" error={editRefused?.errors?.title}>
			<input
				name="title"
				maxlength="120"
				placeholder="z. B. Rauchwarnmelderprüfung"
				defaultValue={editRefused?.values?.title ?? data.editing.title}
				aria-invalid={editRefused?.errors?.title ? 'true' : undefined}
				required
			/>
		</Field>
		{#if data.properties.length > 0}
			<Field label="Objekt (optional)" error={editRefused?.errors?.propertyId}>
				<select
					name="propertyId"
					value={editRefused?.values?.propertyId ?? data.editing.propertyId}
					aria-invalid={editRefused?.errors?.propertyId ? 'true' : undefined}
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
			error={editRefused?.errors?.contact}
			hint="Erscheint auf dem Aushang und der Buchungsseite, z. B. deine E-Mail oder Telefonnummer."
		>
			<input
				name="contact"
				maxlength="150"
				placeholder="z. B. mail@beispiel.de oder 0170 …"
				defaultValue={editRefused?.values?.contact ?? data.editing.contact}
				aria-invalid={editRefused?.errors?.contact ? 'true' : undefined}
			/>
		</Field>
		<div class="form-wide">
			<Field label="Hinweis (optional)" error={editRefused?.errors?.note}>
				<textarea
					name="note"
					rows="3"
					maxlength="2000"
					placeholder="z. B. Bitte Zugang zu allen Schlafräumen und dem Flur ermöglichen."
					aria-invalid={editRefused?.errors?.note ? 'true' : undefined}
					>{editRefused?.values?.note ?? data.editing.note}</textarea
				>
			</Field>
		</div>
	</FormDialog>
{/if}

<style>
	.notes {
		white-space: pre-line;
	}
	.preview {
		margin: 0;
	}
	.slot-day + .slot-day {
		margin-top: 1rem;
	}
	.slot-day h3 {
		margin: 0 0 0.25rem;
		font-size: 1rem;
	}
	.slot-list {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	.slot-list > li {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 0.25rem 1rem;
		padding: 0.35rem 0;
	}
	.slot-list > li + li {
		border-top: 1px solid var(--color-border);
	}
	.slot-list > li.past {
		color: var(--color-muted);
	}
	.slot-time {
		min-width: min(7.5rem, 100%);
		font-variant-numeric: tabular-nums;
	}
	.slot-booked {
		flex: 1;
		min-width: min(12rem, 100%);
	}
	.bookings {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: 0.25rem;
	}
	.bookings li {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.35rem 0.75rem;
	}
	.share {
		display: flex;
		flex-wrap: wrap;
		gap: 1rem;
		align-items: center;
	}
	.share svg {
		flex: none;
		width: min(8rem, 100%);
		aspect-ratio: 1;
		padding: 0.5rem;
		background: #fff;
		fill: #000;
		shape-rendering: crispEdges;
	}
	.share > div {
		flex: 1 1 16rem;
		min-width: 0;
	}
	.link {
		width: 100%;
		font-family: var(--font-mono, monospace);
	}
	.link-actions {
		margin-top: 0.75rem;
	}
</style>
