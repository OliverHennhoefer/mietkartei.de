<script lang="ts">
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import Alert from '#lib/components/Alert.svelte';
	import Badge from '#lib/components/Badge.svelte';
	import CreateButton from '#lib/components/CreateButton.svelte';
	import ConfirmButton from '#lib/components/ConfirmButton.svelte';
	import FormDialog from '#lib/components/FormDialog.svelte';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import Field from '#lib/components/Field.svelte';
	import LettingFields from '#lib/components/LettingFields.svelte';
	import Money from '#lib/components/Money.svelte';
	import PageHeader from '#lib/components/PageHeader.svelte';
	import PreviewLink from '#lib/components/PreviewLink.svelte';
	import SortHeader from '#lib/components/SortHeader.svelte';
	import { formatDate } from '#lib/dates.ts';
	import { burdenTone, RETENTION_MONTHS } from '#lib/domain/applicants.ts';
	import { formatNumber } from '#lib/format.ts';
	import { applicantStatusLabels } from '#lib/labels.ts';
	import { byDate, byNumber, bySeverity, byText, TableSort } from '#lib/table-sort.svelte.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const letting = $derived(data.letting);
	const base = $derived(`/vermietung/${letting.id}`);
	const open = $derived(!letting.closedAt);
	const viewer = $derived(data.role === 'viewer');
	// ?neu opens the dialog for a new applicant; it stays open while the server refuses the input.
	const creating = $derived(
		open && !viewer && page.url.searchParams.has('neu') && !(form && 'added' in form)
	);
	// Whom the dialog added, confirmed above the list once it has closed.
	let added = $state<{ added: string; viewing: string | null }>();
	$effect(() => {
		if (creating) added = undefined;
	});
	const addedShown = $derived(
		creating
			? undefined
			: (added ??
					(form && 'added' in form ? { added: form.added, viewing: form.viewing } : undefined))
	);
	const editRefused = $derived(form && 'edit' in form ? form : undefined);
	const slotsRefused = $derived(
		form && 'slotsRefused' in form
			? (form as {
					errors: Partial<Record<string, string>>;
					values: Record<string, string>;
				})
			: undefined
	);
	const errors = $derived<Partial<Record<string, string>> | undefined>(
		form && 'errors' in form && !editRefused && !slotsRefused ? form.errors : undefined
	);
	const values = $derived<Record<string, string> | undefined>(
		form && 'values' in form && !editRefused && !slotsRefused ? form.values : undefined
	);

	// ?termine opens the dialog for new viewing slots; it stays open while the server refuses them.
	const addingSlots = $derived(
		open && !viewer && page.url.searchParams.has('termine') && !(form && 'slotsAdded' in form)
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
	const bookingUrl = $derived(form && 'bookingUrl' in form ? (form.bookingUrl ?? '') : '');
	// A reply to paste into the listing portal's message, with the link.
	const bookingReply = $derived(
		`Guten Tag,\n\nvielen Dank für Ihr Interesse an der Wohnung ${letting.unit.name}. Bitte wählen Sie über diesen Link selbst einen Termin für die Besichtigung:\n\n${bookingUrl}\n\nÜber die Seite nach der Buchung können Sie den Termin auch verlegen oder absagen.\n\nMit freundlichen Grüßen\n${data.landlordName}`
	);
	let copied = $state<'link' | 'reply'>();
	async function copy(what: 'link' | 'reply') {
		await navigator.clipboard.writeText(what === 'link' ? bookingUrl : bookingReply);
		copied = what;
	}

	type Row = PageProps['data']['applicants'][number];
	const statusOrder = [
		'accepted',
		'shortlisted',
		'applied',
		'viewing',
		'new',
		'withdrawn',
		'rejected'
	];
	const sort = new TableSort<Row>({
		name: byText((row) => row.name),
		status: bySeverity((row) => statusOrder.length - statusOrder.indexOf(row.status)),
		viewing: byDate((row) => row.viewingAt),
		household: byNumber((row) => row.household),
		income: byNumber((row) => row.netIncome),
		burden: byNumber((row) => row.burden),
		moveIn: byDate((row) => row.moveInDate),
		proofs: byNumber((row) => row.proofs.shown),
		rating: byNumber((row) => row.rating)
	});

	const statusTone = (status: Row['status']) =>
		status === 'accepted'
			? 'success'
			: status === 'shortlisted'
				? 'info'
				: status === 'rejected' || status === 'withdrawn'
					? 'neutral'
					: 'warning';

	function viewingLabel(viewingAt: string): string {
		return `${formatDate(viewingAt.slice(0, 10))}, ${viewingAt.slice(11)} Uhr`;
	}

	const percent = (share: number) => `${formatNumber(share * 100, 0)} %`;
</script>

<PageHeader
	title="Neuvermietung {letting.unit.name}"
	back={{ href: '/vermietung', label: 'Neuvermietung' }}
>
	{#snippet actions()}
		{#if open && !viewer}<a
				class="button secondary"
				href="?bearbeiten=1"
				data-sveltekit-reset="false">Bearbeiten</a
			>{/if}
	{/snippet}
</PageHeader>

{#if form && 'closed' in form}
	<Alert tone="success">
		<p>
			Die Neuvermietung ist abgeschlossen. Alle offenen Interessenten haben den Status Absage; ihre
			Angaben werden in {RETENTION_MONTHS} Monaten gelöscht.
		</p>
	</Alert>
{/if}
{#if !data.landlordComplete && open}
	<Alert tone="warning">
		<p>
			Auf der Selbstauskunft steht ein Datenschutzhinweis mit dir als Verantwortlichem. Trage dafür
			unter <a href="/einstellungen/profil">Profil</a> deinen Namen und deine Anschrift als Vermieter
			ein.
		</p>
	</Alert>
{/if}

<div class="card">
	<dl class="details">
		<dt>Einheit</dt>
		<dd>
			<a href="/objekte/{letting.property.id}/einheiten/{letting.unit.id}">{letting.unit.name}</a>
			· {letting.property.name}
		</dd>
		<dt>Frei ab</dt>
		<dd>{letting.availableFrom ? formatDate(letting.availableFrom) : 'nach Absprache'}</dd>
		<dt>Kaltmiete</dt>
		<dd><Money cents={letting.baseRent} /></dd>
		<dt>Warmmiete</dt>
		<dd>
			<Money cents={data.warmRent} />
			<span class="muted small">mit Vorauszahlungen für Betriebs- und Heizkosten</span>
		</dd>
		<dt>Kaution</dt>
		<dd><Money cents={letting.securityDeposit} /></dd>
		{#if letting.requiresWbs}
			<dt>Förderung</dt>
			<dd>Wohnberechtigungsschein nötig</dd>
		{/if}
		{#if letting.notes}
			<dt>Notizen</dt>
			<dd class="notes">{letting.notes}</dd>
		{/if}
		<dt>Status</dt>
		<dd>
			{#if open}<Badge tone="info">Läuft</Badge>{:else}<Badge
					>Abgeschlossen am {formatDate(letting.closedAt!)}</Badge
				>
				<span class="muted small"
					>wird am {formatDate(data.deletesOn!)} mit allen Interessenten gelöscht</span
				>{/if}
		</dd>
	</dl>
</div>

<div class="heading-row">
	<h2>Besichtigungstermine</h2>
	{#if open && !viewer}
		<CreateButton href="?termine" label="Termine anlegen" data-sveltekit-reset={false} />
	{/if}
</div>
{#if form && 'slotsAdded' in form}
	<p role="status">
		{form.slotsAdded === 0
			? `Am ${form.slotsDay} gibt es diese Termine schon.`
			: `${form.slotsAdded === 1 ? 'Ein Termin' : `${form.slotsAdded} Termine`} am ${form.slotsDay} angelegt.`}
	</p>
{/if}
{#if form && 'slotMessage' in form}
	<Alert tone="warning"><p>{form.slotMessage}</p></Alert>
{/if}
{#if data.slots.length === 0}
	<p class="muted">
		Biete Zeitfenster für Besichtigungen an, zum Beispiel einen Abend in 20-Minuten-Terminen oder
		eine Sammelbesichtigung. Über einen Link wählen Interessenten dann selbst einen freien Termin
		und stehen gleich mit Name und Kontakt in der Liste unten.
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
							<span class="slot-booked">
								{#each slot.booked as person, index (person.id)}{index ? ', ' : ''}<a
										href="{base}/interessenten/{person.id}"
										class:muted={!person.open}>{person.name}</a
									>{/each}
								{#if open && slot.free > 0}
									<span class="muted"
										>{slot.booked.length ? ' · ' : ''}{slot.capacity === 1
											? 'frei'
											: `${slot.free} von ${slot.capacity} Plätzen frei`}</span
									>
								{/if}
							</span>
							{#if open && !viewer && slot.free === slot.capacity}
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
{#if open && (data.slots.length > 0 || data.bookingLinkActive)}
	<div class="card">
		<p>
			<strong>Link zur Terminbuchung</strong>: Schick ihn Interessenten, etwa in deiner Antwort auf
			dem Immobilienportal. Sie sehen die Wohnung, die freien Termine und buchen mit Name und E-Mail
			oder Telefon, ohne Konto. Wer schon gebucht hat, sehen sie nicht.
		</p>
		{#if bookingUrl}
			<Alert tone="success">
				<p>Der Link wird nur jetzt angezeigt; kopiere ihn gleich, etwa in deine Antwortvorlage.</p>
				<p>
					<input class="link" readonly value={bookingUrl} aria-label="Link zur Terminbuchung" />
				</p>
				<div class="toolbar">
					<button type="button" class="secondary" onclick={() => copy('link')}
						>{copied === 'link' ? 'Kopiert' : 'Link kopieren'}</button
					>
					<button type="button" class="secondary" onclick={() => copy('reply')}
						>{copied === 'reply' ? 'Kopiert' : 'Antworttext kopieren'}</button
					>
				</div>
			</Alert>
		{:else if form && 'bookingRevoked' in form}
			<p class="muted">Der Link ist gesperrt. Gebuchte Termine bleiben bestehen.</p>
		{:else if data.bookingLinkActive}
			<p class="muted">
				Ein Link ist aktiv. Er gilt, bis du ihn sperrst oder die Neuvermietung endet.
			</p>
		{/if}
		{#if !viewer}
			<div class="toolbar">
				<form method="POST" action="?/bookingLink" use:enhance>
					<button type="submit" class={data.bookingLinkActive ? 'secondary' : ''}
						>{data.bookingLinkActive ? 'Neuen Link erstellen' : 'Link erstellen'}</button
					>
				</form>
				{#if data.bookingLinkActive}
					<form method="POST" action="?/revokeBookingLink" use:enhance>
						<button type="submit" class="secondary">Link sperren</button>
					</form>
				{/if}
			</div>
		{/if}
	</div>
{/if}

<div class="toolbar pdf-link">
	<PreviewLink href="{base}/selbstauskunft" title="Mieterselbstauskunft {letting.unit.name}"
		>Selbstauskunft als PDF zum Ausdrucken</PreviewLink
	>
</div>

<div class="heading-row">
	<h2>Interessenten</h2>
	{#if open && !viewer}
		<CreateButton href="?neu" label="Interessent eintragen" data-sveltekit-reset={false} />
	{/if}
</div>
{#if addedShown}
	<p role="status">
		{addedShown.added} wurde eingetragen{addedShown.viewing
			? `, Besichtigung am ${addedShown.viewing} Uhr`
			: ''}.
	</p>
{/if}
{#if data.applicants.length === 0}
	<EmptyState
		title="Noch keine Interessenten"
		text="Trage Interessenten ein, sobald sie sich melden. Für jeden kannst du einen Link zur Selbstauskunft erstellen, die er dann selbst ausfüllt."
	/>
{:else}
	<p class="muted">
		Die Mietbelastung ist der Anteil der Warmmiete am Nettoeinkommen des Haushalts. Bis 30 % gilt
		als gut tragbar, über 40 % wird es eng.
	</p>
	<div class="table-wrap">
		<table class="table compare" aria-label="Interessenten">
			<thead>
				<tr>
					<SortHeader {sort} key="name">Name</SortHeader>
					<SortHeader {sort} key="status">Status</SortHeader>
					<SortHeader {sort} key="viewing">Besichtigung</SortHeader>
					<SortHeader {sort} key="household" class="num">Personen</SortHeader>
					<SortHeader {sort} key="income" class="num">Nettoeinkommen</SortHeader>
					<SortHeader {sort} key="burden" class="num">Mietbelastung</SortHeader>
					<th>Haustiere</th>
					<SortHeader {sort} key="moveIn">Einzug ab</SortHeader>
					<SortHeader {sort} key="proofs">Nachweise</SortHeader>
					<SortHeader {sort} key="rating">Bewertung</SortHeader>
				</tr>
			</thead>
			<tbody>
				{#each sort.rows(data.applicants) as row (row.id)}
					<tr class:decided={row.status === 'rejected' || row.status === 'withdrawn'}>
						<td>
							<a href="{base}/interessenten/{row.id}">{row.name}</a>
							{#if row.coName}<span class="muted small">mit {row.coName}</span>{/if}
						</td>
						<td>
							<Badge tone={statusTone(row.status)} icon={false}
								>{applicantStatusLabels[row.status]}</Badge
							>
							{#if row.insolvency}<Badge tone="danger" icon={false}>Insolvenz</Badge>{/if}
							{#if row.deletesOn}<span class="muted small"
									>gelöscht am {formatDate(row.deletesOn)}</span
								>{/if}
						</td>
						<td>
							{row.viewingAt ? viewingLabel(row.viewingAt) : '–'}
							{#if row.bookedViaLink}<span class="muted small">selbst gebucht</span>{/if}
						</td>
						<td class="num">
							{row.household ?? '–'}{#if row.children}<span class="muted small">
									({row.children} {row.children === 1 ? 'Kind' : 'Kinder'})</span
								>{/if}
						</td>
						<td class="num"
							>{#if row.netIncome !== null}<Money cents={row.netIncome} />{:else}–{/if}</td
						>
						<td class="num">
							{#if row.burden !== null}<Badge tone={burdenTone(row.burden)} icon={false}
									>{percent(row.burden)}</Badge
								>{:else}–{/if}
						</td>
						<td>{row.pets ?? '–'}</td>
						<td>{row.moveInDate ? formatDate(row.moveInDate) : '–'}</td>
						<td>
							<Badge
								tone={row.proofs.shown === row.proofs.total ? 'success' : 'neutral'}
								icon={false}>{row.proofs.shown} von {row.proofs.total}</Badge
							>
						</td>
						<td aria-label={row.rating ? `${row.rating} von 5 Sternen` : 'keine Bewertung'}
							>{row.rating ? '★'.repeat(row.rating) + '☆'.repeat(5 - row.rating) : '–'}</td
						>
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
{/if}

{#if creating}
	<FormDialog
		title="Interessent eintragen"
		action="?/addApplicant"
		submitLabel="Interessent eintragen"
		close={base}
		onsaved={(saved) =>
			(added = { added: String(saved?.added ?? ''), viewing: (saved?.viewing as string) ?? null })}
	>
		<Field label="Vorname" error={errors?.firstName}>
			<input name="firstName" defaultValue={values?.firstName ?? ''} required />
		</Field>
		<Field label="Nachname" error={errors?.lastName}>
			<input name="lastName" defaultValue={values?.lastName ?? ''} required />
		</Field>
		<Field label="E-Mail (optional)" error={errors?.email}>
			<input name="email" type="email" defaultValue={values?.email ?? ''} />
		</Field>
		<Field label="Telefon (optional)" error={errors?.phone}>
			<input name="phone" type="tel" defaultValue={values?.phone ?? ''} />
		</Field>
		<Field label="Besichtigung (optional)" error={errors?.viewingAt}>
			<input name="viewingAt" type="datetime-local" defaultValue={values?.viewingAt ?? ''} />
		</Field>
		<Field label="Notiz (optional)" error={errors?.notes}>
			<input name="notes" defaultValue={values?.notes ?? ''} placeholder="z. B. über Inserat" />
		</Field>
	</FormDialog>
{/if}

{#if !viewer}
	<h2>{open ? 'Neuvermietung beenden' : 'Neuvermietung löschen'}</h2>
	{#if open}
		<p class="muted">
			Hast du einen Mieter gefunden, gib ihm auf seiner Seite die Zusage; dann wird er mit einem
			Klick zum Mieter mit Mietvertrag. Ohne Zusage beenden: Alle offenen Interessenten bekommen den
			Status Absage, und ihre Angaben werden nach {RETENTION_MONTHS} Monaten gelöscht.
		</p>
		<div class="toolbar">
			<ConfirmButton
				action="?/close"
				label="Ohne Zusage beenden"
				tone="secondary"
				message="Neuvermietung beenden? Alle offenen Interessenten bekommen den Status Absage."
			/>
		</div>
	{/if}
	<p class="muted">
		Löschen entfernt die Neuvermietung mit allen Interessenten und Selbstauskünften sofort.
	</p>
	<ConfirmButton
		action="?/delete"
		label="Neuvermietung löschen"
		message="Neuvermietung mit allen Interessenten und Selbstauskünften endgültig löschen?"
	/>
{/if}

{#if addingSlots}
	<FormDialog
		title="Besichtigungstermine anlegen"
		action="?/addSlots"
		submitLabel="Termine anlegen"
		close={base}
	>
		<Field label="Tag" error={slotsRefused?.errors?.date}>
			<input name="date" type="date" defaultValue={slotsRefused?.values?.date ?? ''} required />
		</Field>
		<Field label="Von" error={slotsRefused?.errors?.from}>
			<input
				name="from"
				type="time"
				defaultValue={slotsRefused?.values?.from ?? '17:00'}
				required
			/>
		</Field>
		<Field label="Bis" error={slotsRefused?.errors?.to}>
			<input name="to" type="time" defaultValue={slotsRefused?.values?.to ?? '18:00'} required />
		</Field>
		<Field
			label="Minuten je Termin"
			error={slotsRefused?.errors?.minutes}
			hint="Für eine Sammelbesichtigung wählst du die ganze Zeit als einen Termin und mehrere Personen."
		>
			<input
				name="minutes"
				type="number"
				min="5"
				max="240"
				step="5"
				defaultValue={slotsRefused?.values?.minutes ?? '20'}
				required
			/>
		</Field>
		<Field label="Personen je Termin" error={slotsRefused?.errors?.capacity}>
			<input
				name="capacity"
				type="number"
				min="1"
				max="50"
				defaultValue={slotsRefused?.values?.capacity ?? '1'}
				required
			/>
		</Field>
	</FormDialog>
{/if}

{#if data.editing}
	<FormDialog title="Neuvermietung bearbeiten" action="?/update" close={base}>
		<LettingFields values={editRefused?.values ?? data.editing} errors={editRefused?.errors} />
	</FormDialog>
{/if}

<style>
	.notes {
		white-space: pre-line;
	}
	.decided td {
		color: var(--color-muted);
	}
	.pdf-link {
		margin-top: 1rem;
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
	.slot-list li {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 0.25rem 1rem;
		padding: 0.35rem 0;
	}
	.slot-list li + li {
		border-top: 1px solid var(--color-border);
	}
	.slot-list li.past {
		color: var(--color-muted);
	}
	.slot-time {
		min-width: min(7.5rem, 100%);
		font-variant-numeric: tabular-nums;
	}
	.slot-booked {
		flex: 1;
	}
	.link {
		width: 100%;
		font-family: var(--font-mono, monospace);
	}
</style>
