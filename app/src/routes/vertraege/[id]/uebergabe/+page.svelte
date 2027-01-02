<script lang="ts">
	import { page } from '$app/state';
	import Alert from '#lib/components/Alert.svelte';
	import ConfirmButton from '#lib/components/ConfirmButton.svelte';
	import Field from '#lib/components/Field.svelte';
	import FormDialog from '#lib/components/FormDialog.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import PreviewLink from '#lib/components/PreviewLink.svelte';
	import SignaturePad from '#lib/components/SignaturePad.svelte';
	import VoiceInputButton from '#lib/components/VoiceInputButton.svelte';
	import { formatDate } from '#lib/dates.ts';
	import {
		HANDOVER_SIGNATURE_CATEGORIES,
		protocolTitle,
		type HandoverSignatureRole
	} from '#lib/domain/handover.ts';
	import { formatNumber } from '#lib/format.ts';
	import { roomConditionLabels } from '#lib/labels.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const slugs = { move_in: 'einzug', move_out: 'auszug' } as const;
	const signatureRoles: { role: HandoverSignatureRole; label: string }[] = [
		{ role: 'landlord', label: HANDOVER_SIGNATURE_CATEGORIES.landlord },
		{ role: 'tenant', label: HANDOVER_SIGNATURE_CATEGORIES.tenant }
	];
	const base = $derived(`/vertraege/${data.lease.id}/uebergabe`);
	const errors = $derived<Partial<Record<string, string>>>(form?.errors ?? {});
	const sent = $derived<Record<string, string> | undefined>(form?.values);

	// The rows sent, up to the last with anything in it, so each keeps its number and its error.
	function sentRows(max: number, fields: string[]): number[] {
		const rows = Array.from({ length: max }, (_, index) => index + 1);
		const last = rows.findLast((row) => fields.some((field) => sent?.[`${field}${row}`])) ?? 0;
		return rows.slice(0, last);
	}

	// The rows of the form: as sent back after a refusal, else as prefilled by the server.
	const startRooms = $derived(
		sent
			? sentRows(data.maxRooms, ['room', 'roomNote']).map((row) => ({
					name: sent[`room${row}`] ?? '',
					condition: sent[`condition${row}`] || 'good',
					note: sent[`roomNote${row}`] ?? ''
				}))
			: (data.form?.rooms ?? []).map((room) => ({ ...room, note: room.note ?? '' }))
	);
	const startKeys = $derived(
		sent
			? sentRows(data.maxKeys, ['key', 'keyCount']).map((row) => ({
					label: sent[`key${row}`] ?? '',
					count: sent[`keyCount${row}`] ?? ''
				}))
			: (data.form?.keys ?? []).map((key) => ({ ...key, count: String(key.count) }))
	);
	let addedRooms = $state(0);
	let addedKeys = $state(0);
	const roomRows = $derived(Math.min(data.maxRooms, Math.max(1, startRooms.length) + addedRooms));
	const keyRows = $derived(Math.min(data.maxKeys, startKeys.length + addedKeys));
	const rowNumbers = (count: number) => Array.from({ length: count }, (_, index) => index + 1);
	const value = (name: string, fallback: string | number | undefined) =>
		sent ? (sent[name] ?? '') : fallback === undefined ? '' : String(fallback);

	// The meters in use on the date as typed; a reading of another would be refused.
	let typedDate = $state<string>();
	const shownDate = $derived(typedDate ?? value('date', data.form?.date));
	const shownMeters = $derived(
		data.meters.filter(
			(meter) =>
				(!meter.installedAt || meter.installedAt <= shownDate) &&
				(!meter.removedAt || meter.removedAt >= shownDate)
		)
	);

	function appendDictation(elementId: string, text: string) {
		const el = document.getElementById(elementId) as HTMLInputElement | HTMLTextAreaElement | null;
		if (!el) return;
		el.value = el.value.trim() ? `${el.value.trim()} ${text}` : text;
		el.dispatchEvent(new Event('input', { bubbles: true }));
	}

	const signatureRoleParam = $derived(page.url.searchParams.get('rolle'));
	const activeSignatureRole = $derived<HandoverSignatureRole | null>(
		signatureRoleParam === 'landlord' || signatureRoleParam === 'tenant' ? signatureRoleParam : null
	);
	const canEdit = $derived(data.role !== 'viewer');
	let signatureReady = $state(false);
	const timestampFormatter = new Intl.DateTimeFormat('de-DE', {
		dateStyle: 'medium',
		timeStyle: 'short',
		timeZone: 'Europe/Berlin'
	});
</script>

<!-- The heading and tab bar come from +layout.svelte; this page is the "Übergabe" tab. -->
<h2 class="visually-hidden">Übergabe</h2>

{#if form?.message}
	<Alert tone="danger"><p>{form.message}</p></Alert>
{/if}

<p class="muted small">
	Halte beim Einzug und beim Auszug fest, in welchem Zustand die Räume sind, welche Schlüssel
	übergeben wurden und was die Zähler zeigen. Du kannst Fotos anhängen und das Protokoll direkt auf
	dem Gerät oder ausgedruckt unterschreiben. Die Zählerstände kommen auch zu den Zählern.
</p>

{#each ['move_in', 'move_out'] as const as kind (kind)}
	{@const protocol = data.protocols[kind]}
	<h2 id={slugs[kind]}>{protocolTitle(kind)}</h2>
	{#if canEdit && data.editing === kind && data.form}
		{const editingSigned = $derived(
			Boolean(protocol && data.signatures.some((sig) => sig.handoverId === protocol.id))
		)}
		<!-- The query stays, so a refusal shows the form again. -->
		<form method="POST" action="?/save&{page.url.searchParams}" class="card form">
			{#if editingSigned}
				<div class="form-wide">
					<Alert tone="warning">
						<p>
							Beim Speichern von Änderungen werden vorhandene digitale Unterschriften entfernt und
							müssen neu geleistet werden.
						</p>
					</Alert>
				</div>
			{/if}
			<input type="hidden" name="art" value={slugs[kind]} />
			<Field label="Datum der Übergabe" error={errors.date}>
				<input
					name="date"
					type="date"
					defaultValue={value('date', data.form.date)}
					max={data.today}
					oninput={(event) => (typedDate = event.currentTarget.value)}
					aria-invalid={errors.date ? 'true' : undefined}
					required
				/>
			</Field>
			<Field label="Anwesend (optional)" error={errors.attendees}>
				<input
					name="attendees"
					defaultValue={value('attendees', data.form.attendees)}
					placeholder="z. B. Vermieterin, Mieter, Hausmeister"
				/>
			</Field>

			<fieldset class="rows form-wide">
				<legend>Räume</legend>
				{#each rowNumbers(roomRows) as row (row)}
					{@const room = startRooms[row - 1]}
					{const noteId = $derived(`handover-room-note-${slugs[kind]}-${row}`)}
					<div class="room">
						<Field label="Raum" error={errors[`room${row}`]}>
							<input name="room{row}" defaultValue={room?.name ?? ''} />
						</Field>
						<Field label="Zustand" error={errors[`condition${row}`]}>
							<select name="condition{row}">
								{#each Object.entries(roomConditionLabels) as [condition, label] (condition)}
									<option value={condition} selected={(room?.condition ?? 'good') === condition}
										>{label}</option
									>
								{/each}
							</select>
						</Field>
						<div class="room-note">
							<div class="notes-header">
								<label for={noteId}>Bemerkung</label>
								<VoiceInputButton
									compact
									targetId={noteId}
									ariaLabel="Bemerkung für Raum {row} diktieren"
									onTranscript={(text) => appendDictation(noteId, text)}
								/>
							</div>
							<input
								id={noteId}
								name="roomNote{row}"
								defaultValue={room?.note ?? ''}
								placeholder="z. B. Kratzer im Parkett am Fenster"
							/>
							{#if errors[`roomNote${row}`]}<span class="error">{errors[`roomNote${row}`]}</span
								>{/if}
						</div>
					</div>
				{/each}
				{#if roomRows < data.maxRooms}
					<button type="button" class="secondary small" onclick={() => (addedRooms += 1)}
						>Weiterer Raum</button
					>
				{/if}
			</fieldset>

			<fieldset class="rows form-wide">
				<legend>Schlüssel</legend>
				{#each rowNumbers(keyRows) as row (row)}
					{@const key = startKeys[row - 1]}
					<div class="key">
						<Field label="Schlüssel" error={errors[`key${row}`]}>
							<input name="key{row}" defaultValue={key?.label ?? ''} />
						</Field>
						<Field label="Anzahl" error={errors[`keyCount${row}`]}>
							<input name="keyCount{row}" inputmode="numeric" defaultValue={key?.count ?? ''} />
						</Field>
					</div>
				{/each}
				{#if keyRows < data.maxKeys}
					<button type="button" class="secondary small" onclick={() => (addedKeys += 1)}
						>Weiterer Schlüssel</button
					>
				{/if}
			</fieldset>

			{#if shownMeters.length > 0}
				<fieldset class="rows form-wide">
					<legend>Zählerstände</legend>
					{#each shownMeters as meter (meter.id)}
						{@const previous = data.nearby[meter.id]}
						{@const suggest =
							!sent &&
							!protocol &&
							previous &&
							!previous.estimated &&
							previous.readAt === shownDate}
						<Field
							label="{meter.label} ({meter.unit})"
							error={errors[`reading-${meter.id}`]}
							note={previous
								? `Erfasst am ${formatDate(previous.readAt)}: ${formatNumber(previous.value, 6)} ${meter.unit}${previous.estimated ? ' (geschätzt)' : ''}.`
								: undefined}
						>
							<input
								name="reading-{meter.id}"
								inputmode="decimal"
								defaultValue={value(
									`reading-${meter.id}`,
									suggest ? previous.value : data.form.readings[meter.id]
								)}
							/>
						</Field>
					{/each}
				</fieldset>
			{/if}

			<div class="form-wide notes-field">
				<div class="notes-header">
					<label for="handover-notes-{slugs[kind]}">Bemerkungen und Vereinbarungen (optional)</label
					>
					<VoiceInputButton
						targetId="handover-notes-{slugs[kind]}"
						ariaLabel="Bemerkungen und Vereinbarungen diktieren"
						onTranscript={(text) => appendDictation(`handover-notes-${slugs[kind]}`, text)}
					/>
				</div>
				<textarea
					id="handover-notes-{slugs[kind]}"
					name="notes"
					rows="3"
					defaultValue={value('notes', data.form.notes)}></textarea>
				{#if errors.notes}<span class="error">{errors.notes}</span>{/if}
			</div>
			<div class="form-actions">
				<button type="submit">Protokoll speichern</button>
				<a class="button secondary" href={base} data-sveltekit-reset="false">Abbrechen</a>
			</div>
		</form>
	{:else if protocol}
		{@const photos = data.photos.filter((photo) => photo.handoverId === protocol.id)}
		{const protocolSignatures = $derived(
			data.signatures.filter((sig) => sig.handoverId === protocol.id)
		)}
		<div class="card protocol">
			{#if data.conflicts[kind].length}
				<Alert tone="warning">
					<p>
						Die Ablesung vom {formatDate(protocol.date)} weicht vom Protokoll ab. Bitte prüfe {data.conflicts[
							kind
						].join(', ')}. Das Protokoll blieb unverändert.
					</p>
				</Alert>
			{/if}
			<p>
				Übergabe am {formatDate(protocol.date)}: {protocol.rooms.length}
				{protocol.rooms.length === 1
					? 'Raum'
					: 'Räume'}{#if protocol.rooms.some((room) => room.condition === 'damaged')}, Mängel in {protocol.rooms
						.filter((room) => room.condition === 'damaged')
						.map((room) => room.name)
						.join(', ')}{/if}{#if protocol.readings.length > 0}, Zählerstände {protocol.readings
						.map((reading) => `${formatNumber(reading.value, 6)} ${reading.unit}`)
						.join(', ')}{/if}.
			</p>
			{#if photos.length}
				<ul class="photos" aria-label="Fotos zum {kind === 'move_in' ? 'Einzug' : 'Auszug'}">
					{#each photos as photo (photo.id)}
						{@const file = `/dokumente/${photo.id}/herunterladen`}
						<li>
							<PreviewLink href="{file}?inline=1" download={file} title={photo.name} image>
								<img src="{file}?inline=1" alt="" loading="lazy" />
								{photo.name}
							</PreviewLink>
						</li>
					{/each}
				</ul>
				<p class="muted small">
					JPEG- und PNG-Fotos erscheinen automatisch im Anhang des Protokoll-PDFs (bis 20 Fotos, je
					4 MB, insgesamt 16 MB; WebP und größere Dateien werden als Hinweis aufgeführt). Du
					verwaltest sie unter
					<a href="/vertraege/{data.lease.id}/dokumente">Dokumente</a>.
				</p>
			{/if}
			<section class="signatures" aria-label="Unterschriften">
				<h3>Unterschriften</h3>
				<div class="signature-grid">
					{#each signatureRoles as entry (entry.role)}
						{const saved = $derived(protocolSignatures.findLast((sig) => sig.role === entry.role))}
						<div class="signature-card">
							<span class="signature-role">{entry.label}</span>
							{#if saved}
								<img
									src="/dokumente/{saved.id}/herunterladen?inline=1"
									alt={entry.label}
									class="signature-preview"
								/>
								<span class="muted small">
									{timestampFormatter.format(saved.createdAt)} Uhr
								</span>
								{#if canEdit}
									<div class="signature-actions">
										<a
											class="button secondary small"
											href="?unterschrift={slugs[kind]}&rolle={entry.role}"
											data-sveltekit-reset="false">Ersetzen</a
										>
										<ConfirmButton
											small
											action="?/deleteSignature"
											label="Entfernen"
											message="{entry.label} wirklich entfernen?"
										>
											<input type="hidden" name="art" value={slugs[kind]} />
											<input type="hidden" name="rolle" value={entry.role} />
										</ConfirmButton>
									</div>
								{/if}
							{:else}
								<p class="muted small">Noch nicht digital unterschrieben.</p>
								{#if canEdit}
									<a
										class="button secondary small"
										href="?unterschrift={slugs[kind]}&rolle={entry.role}"
										data-sveltekit-reset="false">Digital unterschreiben</a
									>
								{/if}
							{/if}
						</div>
					{/each}
				</div>
				<p class="muted small">
					Gespeicherte Unterschriften erscheinen direkt über den Unterschriftszeilen im PDF. Ohne
					digitale Unterschrift bleiben die Linien zum Ausdrucken leer.
				</p>
			</section>
			<div class="actions">
				<PreviewLink
					href="{base}/{slugs[kind]}"
					title="{protocolTitle(kind)} vom {formatDate(protocol.date)}"
					class="button secondary"><Icon name="file" size={14} /> Protokoll ansehen</PreviewLink
				>
				{#if canEdit}
					<a class="button secondary" href="?protokoll={slugs[kind]}">Bearbeiten</a>
					<a class="button secondary" href="?foto={slugs[kind]}" data-sveltekit-reset="false"
						>Foto hinzufügen</a
					>
					<ConfirmButton
						action="?/delete"
						label="Löschen"
						message="{protocolTitle(kind)} vom {formatDate(
							protocol.date
						)} löschen? Die Zählerstände bleiben bei den Zählern. Fotos bleiben unter Dokumente, gespeicherte Unterschriften werden entfernt."
					>
						<input type="hidden" name="art" value={slugs[kind]} />
					</ConfirmButton>
				{/if}
			</div>
		</div>
		{#if canEdit && page.url.searchParams.get('foto') === slugs[kind]}
			<FormDialog
				title="Foto zum {protocolTitle(kind)}"
				upload
				action="?/photo"
				submitLabel="Foto hochladen"
				close={base}
				error={form?.photoError}
			>
				<input type="hidden" name="handoverId" value={protocol.id} />
				<label class="form-wide">
					Foto
					<input type="file" name="file" accept="image/jpeg,image/png,image/webp" required />
					<span class="muted small">JPEG, PNG oder WebP bis 10 MB.</span>
				</label>
				<div class="form-wide">
					<Field label="Name (optional)">
						<input name="name" maxlength="200" placeholder="z. B. Küche, Kratzer im Parkett" />
					</Field>
				</div>
				<p class="form-wide muted small">
					Das Foto bleibt beim Mietvertrag. Es erscheint nur im Mieterportal, wenn du es dort
					freigibst.
				</p>
			</FormDialog>
		{/if}
		{#if canEdit && page.url.searchParams.get('unterschrift') === slugs[kind] && activeSignatureRole}
			{#key `${kind}-${activeSignatureRole}`}
				<FormDialog
					title="{HANDOVER_SIGNATURE_CATEGORIES[activeSignatureRole]} – {protocolTitle(kind)}"
					upload
					action="?/signature"
					submitLabel="Unterschrift speichern"
					submitDisabled={!signatureReady}
					close={base}
					error={form?.signatureError}
				>
					<input type="hidden" name="art" value={slugs[kind]} />
					<input type="hidden" name="rolle" value={activeSignatureRole} />
					<div class="form-wide">
						<SignaturePad
							bind:hasSignature={signatureReady}
							label={HANDOVER_SIGNATURE_CATEGORIES[activeSignatureRole]}
						/>
					</div>
				</FormDialog>
			{/key}
		{/if}
	{:else if canEdit}
		<p>
			<a class="button secondary" href="?protokoll={slugs[kind]}">Protokoll anlegen</a>
		</p>
	{:else}
		<p class="muted small">Noch kein Protokoll erfasst.</p>
	{/if}
{/each}

<style>
	.photos {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(min(9rem, 100%), 1fr));
		gap: 1rem;
		padding: 0;
		list-style: none;
		font-size: var(--text-sm);
		overflow-wrap: anywhere;
	}
	.photos img {
		display: block;
		width: 100%;
		aspect-ratio: 4 / 3;
		object-fit: cover;
		border-radius: var(--radius);
		margin-bottom: 0.35rem;
	}
	.room-note,
	.notes-field {
		display: grid;
		gap: 0.35rem;
		align-content: end;
		min-width: 0;
	}
	.notes-header {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
	}
	.notes-header label {
		font-weight: 500;
		font-size: var(--text-sm);
	}
	.signatures {
		margin-top: 1rem;
		padding-top: 1rem;
		border-top: 1px solid var(--color-border);
	}
	.signatures h3 {
		margin: 0 0 0.6rem;
		font-size: var(--text-sm);
		font-weight: 600;
	}
	.signature-grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(15rem, 100%), 1fr));
		gap: 0.75rem;
		margin-bottom: 0.5rem;
	}
	.signature-card {
		display: grid;
		gap: 0.45rem;
		align-content: start;
		padding: 0.75rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius);
		background: var(--color-surface);
	}
	.signature-card p {
		margin: 0;
	}
	.signature-role {
		font-weight: 600;
		font-size: var(--text-sm);
	}
	.signature-preview {
		display: block;
		max-width: 100%;
		height: 3.5rem;
		object-fit: contain;
		object-position: left center;
		background: #fff;
		border: 1px solid var(--color-border);
		border-radius: var(--radius);
		padding: 0.25rem;
	}
	.signature-actions {
		display: flex;
		flex-wrap: wrap;
		gap: 0.4rem;
		align-items: center;
	}
	.rows {
		border: 0;
		margin: 0;
		padding: 0;
	}
	.rows legend {
		padding: 0;
		font-weight: 600;
	}
	.room {
		display: grid;
		grid-template-columns: minmax(0, 2fr) minmax(0, 2fr) minmax(0, 4fr);
		gap: 0.75rem;
		align-items: end;
	}
	.key {
		display: grid;
		grid-template-columns: minmax(0, 3fr) minmax(0, 1fr);
		gap: 0.75rem;
	}
	@media (max-width: 40rem) {
		.room,
		.key {
			grid-template-columns: minmax(0, 1fr);
		}
		/* Stacked, the fields of one room or key need a line to the next. */
		.room + .room,
		.key + .key {
			margin-top: 1rem;
			padding-top: 1rem;
			border-top: 1px solid var(--color-border);
		}
	}
	.protocol .actions {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
		align-items: center;
	}
</style>
