<script lang="ts">
	import { page } from '$app/state';
	import Field from '#lib/components/Field.svelte';
	import { enhance } from '$app/forms';
	import Badge from '#lib/components/Badge.svelte';
	import ConfirmButton from '#lib/components/ConfirmButton.svelte';
	import FormDialog from '#lib/components/FormDialog.svelte';
	import SortHeader from '#lib/components/SortHeader.svelte';
	import { formatDate } from '#lib/dates.ts';
	import { regularCalibration2021 } from '#lib/domain/meter-calibration.ts';
	import { defaultMeterUnit } from '#lib/domain/operating-costs.ts';
	import { formatNumber } from '#lib/format.ts';
	import { FreshForm } from '#lib/fresh-form.svelte.ts';
	import { meterKindLabels } from '#lib/labels.ts';
	import type { MeterKind } from '#lib/server/db/schema.ts';
	import { byDate, byNumber, byText, TableSort } from '#lib/table-sort.svelte.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	// ?neu opens the create dialog; it stays open while the server refuses the input.
	const writable = $derived(data.role !== 'viewer');
	const creating = $derived(writable && page.url.searchParams.has('neu'));
	// The reading form of a meter starts empty again once its entry is saved.
	const fresh = new FreshForm();

	// The kinds come from the labels: schema.ts is server-only code.
	const meterKinds = Object.keys(meterKindLabels) as MeterKind[];

	const meterForm = $derived(form?.form === 'meter' ? form : undefined);
	const editMeterForm = $derived(form?.form === 'editMeter' ? form : undefined);
	const readingForm = $derived(form?.form === 'reading' ? form : undefined);
	const removalForm = $derived(form?.form === 'removal' ? form : undefined);
	const editForm = $derived(form?.form === 'editReading' ? form : undefined);
	const editingMeter = $derived(
		Boolean(
			writable &&
			data.expanded &&
			(page.url.searchParams.has('zaehler-bearbeiten') || editMeterForm)
		)
	);
	// After a refused save the typed values win; otherwise the dialog shows the meter as stored.
	const editMeterValues = $derived(
		editMeterForm?.values ??
			(data.expanded && {
				unitId: data.expanded.unitId ?? '',
				kind: data.expanded.kind,
				serialNumber: data.expanded.serialNumber ?? '',
				unit: data.expanded.unit,
				location: data.expanded.location ?? '',
				installedAt: data.expanded.installedAt ?? '',
				calibrationYear: String(data.expanded.calibrationYear ?? ''),
				calibrationDueDate: data.expanded.calibrationDueDate ?? ''
			})
	);
	// After a refused save the typed values win; otherwise the dialog shows the reading as stored.
	const editValues = $derived(
		editForm?.values ??
			(data.editing && {
				readAt: data.editing.readAt,
				value: String(data.editing.value).replace('.', ','),
				note: data.editing.note ?? '',
				estimated: data.editing.estimated ? 'on' : ''
			})
	);

	// Building meters first, then one group per unit, in the order the server sorted them.
	const groups = $derived.by(() => {
		const list: { unitId: string | null; label: string; meters: typeof data.meters }[] = [];
		for (const meter of data.meters) {
			let group = list.find((candidate) => candidate.unitId === meter.unitId);
			if (!group) {
				group = { unitId: meter.unitId, label: meter.unitName ?? 'Gebäude', meters: [] };
				list.push(group);
			}
			group.meters.push(meter);
		}
		return list;
	});

	const base = $derived(`/objekte/${data.property.id}/zaehler`);
	// One order for the meters of all groups.
	const meterSort = new TableSort<(typeof data.meters)[number]>({
		kind: byText((meter) => meterKindLabels[meter.kind]),
		serial: byText((meter) => meter.serialNumber),
		unit: byText((meter) => meter.unit),
		location: byText((meter) => meter.location),
		installed: byDate((meter) => meter.installedAt),
		removed: byDate((meter) => meter.removedAt),
		lastReading: byDate((meter) => meter.lastReading?.readAt)
	});
	const readingSort = new TableSort<(typeof data.readings)[number]>({
		date: byDate((reading) => reading.readAt),
		value: byNumber((reading) => reading.value),
		note: byText((reading) => reading.note)
	});
	/** The tab's URL with the unit filter kept and, optionally, a meter expanded. */
	const withUnit = (meterId?: string) => {
		const parts = [];
		if (data.filterUnit) parts.push(`unit=${encodeURIComponent(data.filterUnit.id)}`);
		if (meterId) parts.push(`meter=${encodeURIComponent(meterId)}`);
		return parts.length > 0 ? `${base}?${parts.join('&')}` : base;
	};
	/**
	 * A form action that keeps the filter and the expanded meter in the URL: a failed submission
	 * re-renders the page at the action's URL, so the query has to be part of it.
	 */
	const actionOn = (name: string, meterId?: string) => {
		const href = withUnit(meterId);
		return `${href}${href.includes('?') ? '&' : '?'}/${name}`;
	};

	// svelte-ignore state_referenced_locally
	let newMeterKind: MeterKind = $state((meterForm?.values.kind as MeterKind | undefined) ?? 'heat');
	const meterValue = (name: string, fallback = '') => meterForm?.values[name] ?? fallback;
</script>

<!-- The heading and tab bar come from the layout; this page is the "Zähler" tab. -->
<h2 class="visually-hidden">Zähler</h2>
<p class="muted">
	Zähler des Gebäudes und der Einheiten mit ihren Zählerständen. Ein ausgetauschter Zähler wird
	ausgebaut und der neue angelegt; die Abrechnung rechnet den Verbrauch je Einheit zusammen.
</p>

<div class="toolbar">
	<span class="muted">Einheit:</span>
	<a href={base} aria-current={data.filterUnit ? undefined : 'page'}>alle</a>
	{#each data.units as unit (unit.id)}
		<a
			href="{base}?unit={unit.id}"
			aria-current={data.filterUnit?.id === unit.id ? 'page' : undefined}
		>
			{unit.name}
		</a>
	{/each}
</div>

{#if data.meters.length === 0}
	<p>
		{data.filterUnit
			? `${data.filterUnit.name} hat noch keine Zähler.`
			: 'Dieses Objekt hat noch keine Zähler.'}
	</p>
{/if}

{#each groups as group (group.unitId ?? '')}
	<h3>{group.label}</h3>
	<div class="table-wrap">
		<table class="table" aria-label="Zähler {group.label}">
			<thead>
				<tr>
					<SortHeader sort={meterSort} key="kind">Art</SortHeader>
					<SortHeader sort={meterSort} key="serial">Zählernummer</SortHeader>
					<SortHeader sort={meterSort} key="unit">Einheit</SortHeader>
					<SortHeader sort={meterSort} key="location">Standort</SortHeader>
					<SortHeader sort={meterSort} key="installed">Eingebaut</SortHeader>
					<SortHeader sort={meterSort} key="removed">Ausgebaut</SortHeader>
					<SortHeader sort={meterSort} key="lastReading">Letzter Stand</SortHeader>
					<th class="actions">Aktionen</th>
				</tr>
			</thead>
			<tbody>
				{#each meterSort.rows(group.meters) as meter (meter.id)}
					<tr>
						<td>{meterKindLabels[meter.kind]}</td>
						<td>
							{meter.serialNumber ?? '–'}
							{#if meter.calibration?.active && !data.property.archivedAt}
								<br />
								<a href="{withUnit(meter.id)}#eichfrist" class="small">
									{meter.calibration.suggested ? 'Eichfrist (Vorschlag)' : 'Eichfrist'}
									{formatDate(meter.calibration.date)}
								</a>
							{/if}
						</td>
						<td>{meter.unit}</td>
						<td>{meter.location ?? '–'}</td>
						<td>{meter.installedAt ? formatDate(meter.installedAt) : '–'}</td>
						<td>{meter.removedAt ? formatDate(meter.removedAt) : '–'}</td>
						<td>
							{#if meter.lastReading}
								{formatNumber(meter.lastReading.value)}
								{meter.unit} am {formatDate(meter.lastReading.readAt)}
								{#if meter.lastReading.estimated}<Badge tone="warning">geschätzt</Badge>{/if}
							{:else}
								<span class="muted">noch kein Stand</span>
							{/if}
						</td>
						<td class="actions">
							<a class="button secondary small" href={withUnit(meter.id)}>Stände</a>
						</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
{/each}

{#if data.expanded}
	{@const meter = data.expanded}
	<section id="eichfrist" class="card stack" aria-label="Zählerstände">
		<div class="row between">
			<h3 class="no-margin">
				Zählerstände {meterKindLabels[meter.kind]}
				{meter.serialNumber ?? ''}
				<span class="muted">({meter.unitName ?? 'Gebäude'})</span>
			</h3>
			<div class="row">
				{#if writable}
					<a class="button secondary small" href="{withUnit(meter.id)}&zaehler-bearbeiten"
						>Bearbeiten</a
					>
				{/if}
				<a href={withUnit()}>Schließen</a>
			</div>
		</div>

		{#if meter.calibration}
			<p>
				<strong>
					{meter.calibration.suggested ? 'Eichfrist (Vorschlag)' : 'Eichfrist laut Nachweis'}
					bis {formatDate(meter.calibration.date)}
				</strong>
				{#if meter.calibration.suggested}
					· Regelfrist ab {meter.calibrationYear} (§ 34 MessEV). Bitte beim Messdienst prüfen.
				{/if}
				{#if !meter.calibration.active || data.property.archivedAt}
					<span class="muted">Für diesen Zähler entfällt die Erinnerung.</span>
				{:else if meter.calibration.date < data.today}
					<Badge tone="warning">Termin verstrichen</Badge>
				{/if}
			</p>
		{/if}

		{#if data.readings.length === 0}
			<p class="muted">Noch kein Zählerstand erfasst.</p>
		{:else}
			<div class="table-wrap">
				<table
					class="table"
					aria-label="Zählerstände von {meterKindLabels[meter.kind]} {meter.serialNumber ?? ''}"
				>
					<thead>
						<tr>
							<SortHeader sort={readingSort} key="date">Datum</SortHeader>
							<SortHeader sort={readingSort} key="value" class="num"
								>Stand ({meter.unit})</SortHeader
							>
							<th><span class="visually-hidden">Schätzung</span></th>
							<SortHeader sort={readingSort} key="note">Notiz</SortHeader>
						</tr>
					</thead>
					<tbody>
						{#each readingSort.rows(data.readings) as reading (reading.id)}
							<tr>
								<td>
									<a
										href="{withUnit(meter.id)}&bearbeiten={reading.id}"
										data-sveltekit-reset="false">{formatDate(reading.readAt)}</a
									>
								</td>
								<td class="num">{formatNumber(reading.value)}</td>
								<td
									>{#if reading.estimated}<Badge tone="warning">geschätzt</Badge>{/if}</td
								>
								<td>{reading.note ?? ''}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{/if}

		<h4 class="no-margin" id="ablesung">Zählerstand erfassen</h4>
		{#key fresh.visit}
			<form method="POST" action={actionOn('createReading', meter.id)} class="form" use:enhance>
				<input type="hidden" name="meterId" value={meter.id} />
				<input type="hidden" name="filterUnit" value={data.filterUnit?.id ?? ''} />
				{@render readingFields(
					meter.unit,
					readingForm?.values ?? { readAt: data.readAt },
					readingForm?.errors
				)}
				<div class="form-actions">
					<button type="submit">Zählerstand erfassen</button>
				</div>
			</form>
		{/key}

		<div class="row between">
			<form method="POST" action={actionOn('removeMeter', meter.id)} class="row" use:enhance>
				<input type="hidden" name="meterId" value={meter.id} />
				<input type="hidden" name="filterUnit" value={data.filterUnit?.id ?? ''} />
				<label>
					Ausgebaut am
					<input
						type="date"
						name="removedAt"
						defaultValue={removalForm?.values.removedAt ?? meter.removedAt ?? data.today}
						aria-invalid={removalForm?.errors.removedAt ? 'true' : undefined}
						required
					/>
					{#if removalForm?.errors.removedAt}<span class="error"
							>{removalForm.errors.removedAt}</span
						>{/if}
				</label>
				<button type="submit" class="secondary">Zähler ausbauen</button>
			</form>
			<ConfirmButton
				action={actionOn('deleteMeter', meter.id)}
				label="Zähler löschen"
				message="Zähler {meterKindLabels[meter.kind]} {meter.serialNumber ??
					''} mit allen Zählerständen wirklich löschen?"
			>
				<input type="hidden" name="meterId" value={meter.id} />
				<input type="hidden" name="filterUnit" value={data.filterUnit?.id ?? ''} />
			</ConfirmButton>
		</div>
		<p class="muted small">Beim Löschen werden alle Zählerstände des Zählers mit gelöscht.</p>
	</section>
{/if}

{#if creating}
	<FormDialog
		title="Zähler anlegen"
		action="?/createMeter"
		submitLabel="Zähler anlegen"
		close={withUnit()}
	>
		<input type="hidden" name="filterUnit" value={data.filterUnit?.id ?? ''} />
		<Field label="Einheit" error={meterForm?.errors.unitId}>
			<select name="unitId" aria-invalid={meterForm?.errors.unitId ? 'true' : undefined}>
				<option value="" selected={meterValue('unitId', data.filterUnit?.id ?? '') === ''}>
					Gebäude (keine Einheit)
				</option>
				{#each data.units as unit (unit.id)}
					<option
						value={unit.id}
						selected={meterValue('unitId', data.filterUnit?.id ?? '') === unit.id}
					>
						{unit.name}
					</option>
				{/each}
			</select>
		</Field>
		<Field
			label="Art"
			error={meterForm?.errors.kind}
			hint="Bei einem gemeinsamen Wasserzähler je Einheit „Kaltwasser“ wählen."
		>
			<select
				name="kind"
				bind:value={newMeterKind}
				aria-invalid={meterForm?.errors.kind ? 'true' : undefined}
				required
			>
				{#each meterKinds as kind (kind)}
					<option value={kind}>{meterKindLabels[kind]}</option>
				{/each}
			</select>
		</Field>
		<Field label="Zählernummer (optional)" error={meterForm?.errors.serialNumber}>
			<input
				name="serialNumber"
				defaultValue={meterValue('serialNumber')}
				aria-invalid={meterForm?.errors.serialNumber ? 'true' : undefined}
			/>
		</Field>
		<Field label="Einheit der Messung" error={meterForm?.errors.unit}>
			{#key newMeterKind}
				<input
					name="unit"
					defaultValue={meterForm?.values.unit ?? defaultMeterUnit(newMeterKind)}
					aria-invalid={meterForm?.errors.unit ? 'true' : undefined}
					required
				/>
			{/key}
		</Field>
		<Field label="Standort (optional)" error={meterForm?.errors.location}>
			<input
				name="location"
				defaultValue={meterValue('location')}
				placeholder="z. B. Keller, Flur"
				aria-invalid={meterForm?.errors.location ? 'true' : undefined}
			/>
		</Field>
		<Field label="Eingebaut am (optional)" error={meterForm?.errors.installedAt}>
			<input
				type="date"
				name="installedAt"
				defaultValue={meterValue('installedAt')}
				aria-invalid={meterForm?.errors.installedAt ? 'true' : undefined}
			/>
		</Field>
		{@render calibrationFields('neu', meterForm?.values, meterForm?.errors)}
	</FormDialog>
{/if}

{#if editingMeter && data.expanded && editMeterValues}
	{#key data.expanded.id}
		<FormDialog
			title="Zähler bearbeiten"
			action={actionOn('updateMeter', data.expanded.id)}
			close={withUnit(data.expanded.id)}
		>
			<input type="hidden" name="meterId" value={data.expanded.id} />
			<input type="hidden" name="filterUnit" value={data.filterUnit?.id ?? ''} />
			<Field label="Einheit" error={editMeterForm?.errors.unitId}>
				<select name="unitId" aria-invalid={editMeterForm?.errors.unitId ? 'true' : undefined}>
					<option value="" selected={editMeterValues.unitId === ''}>
						Gebäude (keine Einheit)
					</option>
					{#each data.units as unit (unit.id)}
						<option value={unit.id} selected={editMeterValues.unitId === unit.id}>
							{unit.name}
						</option>
					{/each}
				</select>
			</Field>
			<Field
				label="Art"
				error={editMeterForm?.errors.kind}
				hint="Bei einem gemeinsamen Wasserzähler je Einheit „Kaltwasser“ wählen."
			>
				<select name="kind" aria-invalid={editMeterForm?.errors.kind ? 'true' : undefined} required>
					{#each meterKinds as kind (kind)}
						<option value={kind} selected={editMeterValues.kind === kind}>
							{meterKindLabels[kind]}
						</option>
					{/each}
				</select>
			</Field>
			<Field label="Zählernummer (optional)" error={editMeterForm?.errors.serialNumber}>
				<input
					name="serialNumber"
					defaultValue={editMeterValues.serialNumber}
					aria-invalid={editMeterForm?.errors.serialNumber ? 'true' : undefined}
				/>
			</Field>
			<Field label="Einheit der Messung" error={editMeterForm?.errors.unit}>
				<input
					name="unit"
					defaultValue={editMeterValues.unit}
					aria-invalid={editMeterForm?.errors.unit ? 'true' : undefined}
					required
				/>
			</Field>
			<Field label="Standort (optional)" error={editMeterForm?.errors.location}>
				<input
					name="location"
					defaultValue={editMeterValues.location}
					placeholder="z. B. Keller, Flur"
					aria-invalid={editMeterForm?.errors.location ? 'true' : undefined}
				/>
			</Field>
			<Field label="Eingebaut am (optional)" error={editMeterForm?.errors.installedAt}>
				<input
					type="date"
					name="installedAt"
					defaultValue={editMeterValues.installedAt}
					aria-invalid={editMeterForm?.errors.installedAt ? 'true' : undefined}
				/>
			</Field>
			{@render calibrationFields('bearbeiten', editMeterValues, editMeterForm?.errors)}
		</FormDialog>
	{/key}
{/if}

{#snippet calibrationFields(
	scope: string,
	values: Record<string, string> | undefined,
	errors: Partial<Record<string, string>> | undefined
)}
	<Field label="Eichfrist laut Nachweis bis (optional)" error={errors?.calibrationDueDate}>
		<input
			type="date"
			name="calibrationDueDate"
			defaultValue={values?.calibrationDueDate ?? ''}
			aria-describedby="eichhinweis-{scope}"
			aria-invalid={errors?.calibrationDueDate ? 'true' : undefined}
		/>
	</Field>
	<Field label="Regelfrist ab (Jahr) (optional)" error={errors?.calibrationYear}>
		<input
			name="calibrationYear"
			inputmode="numeric"
			maxlength="4"
			defaultValue={values?.calibrationYear ?? ''}
			aria-describedby="eichhinweis-{scope}"
			aria-invalid={errors?.calibrationYear ? 'true' : undefined}
		/>
	</Field>
	<p id="eichhinweis-{scope}" class="form-wide muted small">
		Das Datum laut Nachweis hat Vorrang. Für einen Vorschlag von {regularCalibration2021.years} Jahren
		bis Jahresende trage nur den bestätigten Fristbeginn ab {regularCalibration2021.firstYear} ein (Kennzeichnung,
		Inverkehrbringen oder Eichung). Das Einbaujahr genügt nicht. Das gilt nur für übliche Kalt- und Warmwasserzähler
		in m³ und Wärmezähler in kWh oder MWh. Bei Heizkostenverteilern, Sonderfällen oder Unsicherheit lass
		das Jahr leer.
	</p>
{/snippet}

{#snippet readingFields(
	unit: string,
	values: Record<string, string>,
	errors: Partial<Record<string, string>> | undefined
)}
	<Field label="Abgelesen am" error={errors?.readAt}>
		<input
			type="date"
			name="readAt"
			defaultValue={values.readAt ?? ''}
			aria-invalid={errors?.readAt ? 'true' : undefined}
			required
		/>
	</Field>
	<Field label={`Stand in ${unit}`} error={errors?.value}>
		<input
			name="value"
			inputmode="decimal"
			defaultValue={values.value ?? ''}
			aria-invalid={errors?.value ? 'true' : undefined}
			required
		/>
	</Field>
	<Field label="Notiz (optional)" error={errors?.note}>
		<input
			name="note"
			defaultValue={values.note ?? ''}
			aria-invalid={errors?.note ? 'true' : undefined}
		/>
	</Field>
	<label class="inline">
		<input type="checkbox" name="estimated" checked={values.estimated === 'on'} />
		geschätzt (§ 9a HeizKV)
	</label>
{/snippet}

{#if data.editing && data.expanded && editValues}
	{#key data.editing.id}
		<FormDialog
			title="Zählerstand bearbeiten"
			action="?/updateReading"
			deleteAction="?/deleteReading"
			deleteMessage="Zählerstand vom {formatDate(data.editing.readAt)} wirklich löschen?"
			close={withUnit(data.expanded.id)}
		>
			<input type="hidden" name="meterId" value={data.expanded.id} />
			<input type="hidden" name="readingId" value={data.editing.id} />
			<input type="hidden" name="filterUnit" value={data.filterUnit?.id ?? ''} />
			{@render readingFields(data.expanded.unit, editValues, editForm?.errors)}
		</FormDialog>
	{/key}
{/if}

<style>
	#eichfrist {
		scroll-margin-top: 1rem;
		overflow-wrap: anywhere;
	}
	.no-margin {
		margin: 0;
	}
	.toolbar a[aria-current='page'] {
		font-weight: 600;
	}
</style>
