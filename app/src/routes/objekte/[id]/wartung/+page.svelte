<script lang="ts">
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import Badge from '#lib/components/Badge.svelte';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import Field from '#lib/components/Field.svelte';
	import FormDialog from '#lib/components/FormDialog.svelte';
	import FormSection from '#lib/components/FormSection.svelte';
	import Money from '#lib/components/Money.svelte';
	import { dayOf, dueIn, formatDate } from '#lib/dates.ts';
	import { equipmentLabels, inspectionHint, maintenanceTemplate } from '#lib/domain/maintenance.ts';
	import type { EquipmentKind } from '#lib/server/db/schema.ts';
	import { repeatLabel, repeatOptions } from '#lib/task-templates.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	type Device = PageProps['data']['devices'][number];
	type Visit = Device['visits'][number];
	const writable = $derived(data.role !== 'viewer');
	const query = $derived(page.url.searchParams);
	const close = $derived(page.url.pathname);
	const errors = $derived<Record<string, string | undefined>>(form?.errors ?? {});
	const values = $derived<Record<string, string>>(form?.values ?? {});
	const device = $derived(data.devices.find((item) => item.id === query.get('geraet')));
	const visit = $derived(device?.visits.find((item) => item.id === query.get('aufgabe')));
	const creating = $derived(query.has('neu'));
	const editing = $derived(creating ? undefined : device);
	let kind = $derived((values.kind || editing?.kind || 'other') as EquipmentKind);
	const unitNames = $derived(new Map(data.units.map(({ id, name }) => [id, name])));
	const providerNames = $derived(new Map(data.providers.map(({ id, name }) => [id, name])));
	const locationOf = (item: Device) =>
		[item.unitId ? unitNames.get(item.unitId) : 'Gesamtes Objekt', item.location]
			.filter(Boolean)
			.join(' · ');
	const nextDate = (item: Device) =>
		item.visits.find((task) => !task.done && task.dueDate)?.dueDate ?? '9999-12-31';
	const devices = $derived(
		[...data.devices].sort((a, b) => nextDate(a).localeCompare(nextDate(b)))
	);
	const missingProof = (task: Visit) => task.done && !task.report && !task.proofs.length;
	const overdue = (item: Device) => nextDate(item) < data.today;
	let filter = $state('all');
	const shown = $derived(
		devices.filter((item) =>
			filter === 'overdue'
				? overdue(item)
				: filter === 'proof'
					? item.visits.some(missingProof)
					: true
		)
	);

	let copyResult = $state('');

	async function copyOrder(text: string) {
		try {
			await navigator.clipboard.writeText(text);
			copyResult = 'Auftragstext kopiert.';
		} catch {
			copyResult = 'Markiere den Text und kopiere ihn von Hand.';
		}
	}

	function orderText(item: Device, task: Visit) {
		const { street, postalCode, city } = data.property;
		return [
			'Guten Tag,',
			'',
			'bitte übernehmen Sie die folgenden Arbeiten für uns.',
			task.title,
			street + ', ' + postalCode + ' ' + city,
			item.name + ' · ' + locationOf(item),
			...(item.serialNumber ? ['Seriennummer ' + item.serialNumber] : []),
			...(task.dueDate ? ['Gewünschte Ausführung bis ' + formatDate(task.dueDate)] : []),
			'',
			'Bitte bestätigen Sie den Termin und senden Sie uns nach der Ausführung das Prüfprotokoll.',
			'',
			'Freundliche Grüße'
		].join('\n');
	}
</script>

{#snippet files(rows: Device['contracts'])}
	{#each rows as file (file.id)}
		<a href="/dokumente/{file.id}/herunterladen" class="file">{file.name}</a>
	{/each}
{/snippet}

{#snippet occurrence(item: Device, task: Visit)}
	{@const base = '?geraet=' + item.id + '&aufgabe=' + task.id}
	<div class="visit">
		<div class="row">
			<strong>{task.title}</strong>
			{#if task.done}
				<Badge tone="success"
					>Erledigt{task.doneAt ? ' am ' + formatDate(dayOf(task.doneAt)) : ''}</Badge
				>
			{:else if task.dueDate}
				<Badge tone={task.dueDate < data.today ? 'danger' : 'info'}
					>{formatDate(task.dueDate)} · {dueIn(data.today, task.dueDate)}</Badge
				>
			{/if}
			{#if !task.done && task.repeatMonths}<span class="muted small"
					>{repeatLabel(task.repeatMonths)}</span
				>{/if}
			{#if missingProof(task)}<Badge tone="warning">Nachweis fehlt</Badge>{/if}
		</div>
		{#if task.serviceProvider || task.orderedOn || task.performedOn || task.costs.count}
			<div class="row muted small">
				{#if task.serviceProvider}<span>{task.serviceProvider.name}</span>{/if}
				{#if task.orderedOn}<span>Beauftragt am {formatDate(task.orderedOn)}</span>{/if}
				{#if task.performedOn}<span>Ausgeführt am {formatDate(task.performedOn)}</span>{/if}
				{#if task.costs.count}<span>Kosten <Money cents={task.costs.total} /></span>{/if}
			</div>
		{/if}
		{#if task.report}<p class="note">{task.report}</p>{/if}
		{#if task.proofs.length}<div class="row">{@render files(task.proofs)}</div>{/if}
		{#if writable}
			<div class="row actions">
				<a class="button secondary small" href="{base}&auftrag" data-sveltekit-reset="false"
					>Auftrag & Protokoll</a
				>
				<a class="button secondary small" href="{base}&datei" data-sveltekit-reset="false"
					>Nachweis hochladen</a
				>
				<a href="/aufgaben?bearbeiten={task.id}">Aufgabe & Kosten</a>
				{#if !task.done}
					<a href="/fristen/termine?neu&wartung={task.id}">Terminvergabe</a>
				{/if}
				<form method="POST" action="?/done" use:enhance>
					<input type="hidden" name="id" value={item.id} />
					<input type="hidden" name="taskId" value={task.id} />
					<button class="small" class:secondary={task.done} name="done" value={String(!task.done)}>
						{task.done ? 'Wieder öffnen' : 'Erledigen'}
					</button>
				</form>
			</div>
		{/if}
	</div>
{/snippet}

<h2 class="visually-hidden">Wartung</h2>
{#if devices.length === 0}
	<EmptyState
		title="Noch keine Geräte erfasst"
		text="Lege zum Beispiel einen Rauchwarnmelder oder die Heizung an. Die nächste Prüfung erscheint in deinen Aufgaben. Verträge und Nachweise bleiben beim Gerät."
	/>
{:else}
	<div class="row toolbar">
		<h2>Geräte und Anlagen</h2>
		<label class="inline"
			>Anzeigen
			<select bind:value={filter}>
				<option value="all">Alle Geräte ({devices.length})</option>
				<option value="overdue">Überfällig ({devices.filter(overdue).length})</option>
				<option value="proof"
					>Nachweis fehlt ({devices.filter((item) => item.visits.some(missingProof))
						.length})</option
				>
			</select>
		</label>
	</div>
	<ul class="list" aria-label="Geräte und Anlagen">
		{#each shown as item (item.id)}
			{@const open = item.visits.filter((task) => !task.done)}
			{@const done = item.visits.filter((task) => task.done)}
			<li class="card device" id="geraet-{item.id}">
				<div class="row head">
					<div>
						<h3>{item.name}</h3>
						<span class="muted small">{equipmentLabels[item.kind]} · {locationOf(item)}</span>
					</div>
					{#if writable}
						<a
							class="button secondary small"
							href="?geraet={item.id}&bearbeiten"
							data-sveltekit-reset="false">Gerät bearbeiten</a
						>
					{/if}
				</div>
				{#if item.contractReviewOn}
					<div class="row">
						<Badge tone={item.contractReviewOn < data.today ? 'danger' : 'neutral'}
							>Vertrag prüfen bis {formatDate(item.contractReviewOn)}</Badge
						>
					</div>
				{/if}
				<details>
					<summary>Gerät, Prüfhinweise und Wartungsvertrag</summary>
					<div class="extra">
						{#if item.serialNumber}<p>Seriennummer {item.serialNumber}</p>{/if}
						{#if item.installedOn}<p>Einbau am {formatDate(item.installedOn)}</p>{/if}
						<p class="muted">{inspectionHint(item.kind, data.property.state)}</p>
						{#if item.serviceProviderId}<p>{providerNames.get(item.serviceProviderId)}</p>{/if}
						{#if item.contractNumber}<p>Vertrag {item.contractNumber}</p>{/if}
						{#if item.note}<p class="note">{item.note}</p>{/if}
						<div class="row">
							{@render files(item.contracts)}
							{#if writable}<a href="?geraet={item.id}&datei" data-sveltekit-reset="false"
									>Wartungsvertrag hochladen</a
								>{/if}
						</div>
					</div>
				</details>
				{#each open as task (task.id)}
					{@render occurrence(item, task)}
				{:else}
					<p class="muted small">Keine offene Wartung geplant.</p>
				{/each}
				<div class="row actions">
					{#if writable}
						<a href="?geraet={item.id}&plan" data-sveltekit-reset="false">Wartung planen</a>
						{#if data.unassigned.length}
							<a href="?geraet={item.id}&zuordnen" data-sveltekit-reset="false"
								>Vorhandene Aufgabe zuordnen</a
							>
						{/if}
					{/if}
				</div>
				{#if done.length}
					<details class="history" open={filter === 'proof'}>
						<summary
							>Verlauf ({done.length}){done.some(missingProof) ? ' · Nachweis fehlt' : ''}</summary
						>
						{#each done as task (task.id)}{@render occurrence(item, task)}{/each}
					</details>
				{/if}
			</li>
		{:else}
			<li class="muted">Keine Geräte für diese Auswahl.</li>
		{/each}
	</ul>
{/if}

{#snippet provider(selected: string | null | undefined)}
	<Field
		label="Dienstleister (optional)"
		error={errors.serviceProviderId}
		hint="Neue Betriebe legst du unter Bestand → Dienstleister an."
	>
		<select name="serviceProviderId" value={values.serviceProviderId ?? selected ?? ''}>
			<option value="">Kein Dienstleister</option>
			{#each data.providers as company (company.id)}<option value={company.id}
					>{company.name}</option
				>{/each}
		</select>
	</Field>
{/snippet}

{#snippet schedule(selected: EquipmentKind, optional: boolean)}
	{@const template = maintenanceTemplate(selected)}
	<Field label={optional ? 'Fällig am (optional)' : 'Fällig am'} error={errors.dueDate}>
		<input type="date" name="dueDate" defaultValue={values.dueDate ?? ''} required={!optional} />
	</Field>
	<Field label="Wiederholen" error={errors.repeatMonths}>
		<select name="repeatMonths" value={values.repeatMonths ?? ''}>
			<option value="">Nicht wiederholen</option>
			{#each repeatOptions as option (option.months)}
				<option value={String(option.months)}
					>{option.label}{template?.repeatMonths === option.months ? ' (Vorschlag)' : ''}</option
				>
			{/each}
		</select>
	</Field>
	<p class="muted small form-wide">{inspectionHint(selected, data.property.state)}</p>
{/snippet}

{#if writable && (creating || (editing && query.has('bearbeiten')))}
	<FormDialog
		title={creating ? 'Gerät anlegen' : 'Gerät bearbeiten'}
		action={creating ? '?/create' : '?/update'}
		submitLabel={creating ? 'Gerät anlegen' : 'Speichern'}
		deleteAction={editing ? '?/delete' : undefined}
		deleteMessage="Gerät und Wartungsverknüpfungen löschen? Aufgaben und Dokumente bleiben beim Objekt."
		{close}
	>
		{#if editing}<input name="id" type="hidden" value={editing.id} />{/if}
		<FormSection title="Gerät">
			<Field label="Geräteart" error={errors.kind}>
				<select name="kind" bind:value={kind}>
					{#each Object.entries(equipmentLabels) as [key, label] (key)}
						<option value={key}>{label}</option>
					{/each}
				</select>
			</Field>
			<Field label="Bezeichnung" error={errors.name}>
				<input
					name="name"
					required
					maxlength="120"
					placeholder="z. B. Therme im Keller"
					defaultValue={values.name ?? editing?.name ?? ''}
				/>
			</Field>
			<Field label="Einheit (optional)" error={errors.unitId}>
				<select name="unitId" value={values.unitId ?? editing?.unitId ?? ''}>
					<option value="">Gesamtes Objekt</option>
					{#each data.units as unit (unit.id)}<option value={unit.id}>{unit.name}</option>{/each}
				</select>
			</Field>
			<Field label="Standort (optional)" error={errors.location}
				><input name="location" defaultValue={values.location ?? editing?.location ?? ''} /></Field
			>
			<Field label="Seriennummer (optional)" error={errors.serialNumber}
				><input
					name="serialNumber"
					defaultValue={values.serialNumber ?? editing?.serialNumber ?? ''}
				/></Field
			>
			<Field label="Einbau am (optional)" error={errors.installedOn}
				><input
					type="date"
					name="installedOn"
					defaultValue={values.installedOn ?? editing?.installedOn ?? ''}
				/></Field
			>
		</FormSection>
		{#if creating}
			<FormSection
				title="Erste Wartung"
				description="Mit Datum entsteht eine Aufgabe. Hast du schon eine, kannst du sie nach dem Speichern zuordnen."
			>
				{@render schedule(kind, true)}
			</FormSection>
		{/if}
		<FormSection
			title="Wartungsvertrag"
			description="Alle Angaben sind freiwillig. Der Dienstleister wird bei neuen Aufgaben eingetragen. Bestehende Aufträge bleiben unverändert."
		>
			{@render provider(editing?.serviceProviderId)}
			<Field label="Vertragsnummer (optional)" error={errors.contractNumber}
				><input
					name="contractNumber"
					defaultValue={values.contractNumber ?? editing?.contractNumber ?? ''}
				/></Field
			>
			<Field
				label="Vertrag prüfen bis (optional)"
				hint="Der Termin erscheint unter Termine & Fristen. Setze ihn vor die Kündigungsfrist."
				error={errors.contractReviewOn}
			>
				<input
					type="date"
					name="contractReviewOn"
					defaultValue={values.contractReviewOn ?? editing?.contractReviewOn ?? ''}
				/>
			</Field>
			<Field label="Notiz (optional)" error={errors.note}
				><textarea name="note" maxlength="2000">{values.note ?? editing?.note ?? ''}</textarea
				></Field
			>
		</FormSection>
	</FormDialog>
{:else if writable && device}
	{#if query.has('plan')}
		<FormDialog title="Wartung planen" action="?/plan" submitLabel="Aufgabe anlegen" {close}>
			<input name="id" type="hidden" value={device.id} />
			<Field label="Aufgabe" error={errors.title}
				><input
					name="title"
					maxlength="200"
					required
					defaultValue={values.title ??
						(maintenanceTemplate(device.kind)?.title ?? 'Wartung') + ' · ' + device.name}
				/></Field
			>
			{@render schedule(device.kind, false)}
		</FormDialog>
	{:else if query.has('zuordnen')}
		<FormDialog title="Aufgabe zuordnen" action="?/link" submitLabel="Zuordnen" {close}>
			<input name="id" type="hidden" value={device.id} />
			<Field label="Offene Aufgabe für {device.name}" error={errors.taskId}>
				<select name="taskId" required value={values.taskId ?? ''}>
					<option value="">Bitte auswählen</option>
					{#each data.unassigned as task (task.id)}<option value={task.id}
							>{task.title}{task.dueDate ? ' · ' + formatDate(task.dueDate) : ''}</option
						>{/each}
				</select>
			</Field>
		</FormDialog>
	{:else if query.has('auftrag') && visit}
		<FormDialog title="Auftrag & Protokoll" action="?/visit" {close}>
			<input name="id" type="hidden" value={device.id} />
			<input name="taskId" type="hidden" value={visit.id} />
			<FormSection title="Handwerkerauftrag" description={visit.title}>
				{@render provider(visit.serviceProviderId)}
				<Field label="Beauftragt am (optional)" error={errors.orderedOn}
					><input
						type="date"
						name="orderedOn"
						max={data.today}
						defaultValue={values.orderedOn ?? visit.orderedOn ?? ''}
					/></Field
				>
				<details class="form-wide" ontoggle={() => (copyResult = '')}>
					<summary>Auftragstext zum Kopieren</summary>
					<p class="muted small">Du verschickst den Auftrag selbst.</p>
					<textarea aria-label="Auftragstext" rows="9" readonly value={orderText(device, visit)}
					></textarea>
					<button
						type="button"
						class="secondary small"
						onclick={() => copyOrder(orderText(device, visit))}>Text kopieren</button
					>
					<span class="small" role="status">{copyResult}</span>
				</details>
			</FormSection>
			<FormSection
				title="Prüfprotokoll"
				description="Bei offenen Mängeln kannst du die Aufgabe weiterführen. Schließe sie danach mit „Erledigen“ ab."
			>
				<Field label="Ausgeführt am (optional)" error={errors.performedOn}
					><input
						type="date"
						name="performedOn"
						max={data.today}
						defaultValue={values.performedOn ?? visit.performedOn ?? ''}
					/></Field
				>
				<Field label="Ergebnis (optional)" error={errors.report}
					><textarea name="report" maxlength="2000" placeholder="Befund und nächste Schritte"
						>{values.report ?? visit.report ?? ''}</textarea
					></Field
				>
			</FormSection>
		</FormDialog>
	{:else if query.has('datei') && (!query.has('aufgabe') || visit)}
		<FormDialog
			title={visit ? 'Nachweis hochladen' : 'Wartungsvertrag hochladen'}
			action="?/upload"
			upload
			submitLabel="Hochladen"
			{close}
		>
			<input name="id" type="hidden" value={device.id} />
			{#if visit}<input name="taskId" type="hidden" value={visit.id} />{/if}
			<p class="form-wide">{visit?.title ?? device.name}</p>
			<Field label="Datei" error={errors.file} hint="Höchstens 10 MB."
				><input type="file" name="file" required /></Field
			>
			<Field label="Dateiname (optional)" error={errors.name}
				><input name="name" defaultValue={values.name ?? ''} /></Field
			>
		</FormDialog>
	{/if}
{/if}

<style>
	.row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.6rem 1rem;
	}
	.toolbar,
	.head {
		justify-content: space-between;
	}
	.toolbar {
		margin-bottom: 1rem;
	}
	.toolbar label {
		white-space: nowrap;
	}
	.toolbar select {
		width: auto;
		min-width: 0;
	}
	h3,
	h2,
	.device p {
		margin: 0;
	}
	h3 {
		font-size: var(--text-lg);
	}
	.list > .device {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 0.9rem;
		overflow-wrap: anywhere;
		scroll-margin-top: 5rem;
	}
	.device:target {
		border-color: var(--color-text);
	}
	.head > div {
		min-width: 0;
	}
	.visit,
	.extra {
		display: grid;
		gap: 0.65rem;
	}
	.visit,
	.history {
		border-top: 1px solid var(--color-border);
		padding-top: 1rem;
	}
	.history .visit {
		margin-top: 0.75rem;
	}
	.extra {
		padding-top: 0.75rem;
	}
	.actions,
	details,
	.file {
		font-size: var(--text-sm);
	}
	.actions form {
		margin-left: auto;
	}
	.device a:not(.button),
	.device .file {
		text-decoration: underline;
	}
	.note {
		white-space: pre-line;
	}
	summary {
		cursor: pointer;
		font-weight: 500;
	}
	@media (max-width: 40rem) {
		.toolbar label {
			width: 100%;
		}
		.toolbar select {
			flex: 1;
		}
		.visit .actions {
			display: grid;
			grid-template-columns: repeat(2, minmax(0, 1fr));
			text-align: center;
		}
		.visit .actions form {
			grid-column: 1 / -1;
		}
		.visit .actions button {
			width: 100%;
		}
		.actions form {
			margin-left: 0;
		}
		.row {
			gap: 0.5rem 0.75rem;
		}
	}
</style>
