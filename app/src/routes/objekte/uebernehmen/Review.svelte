<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import Alert from '#lib/components/Alert.svelte';
	import Field from '#lib/components/Field.svelte';
	import FormSection from '#lib/components/FormSection.svelte';
	import MultiSelect from '#lib/components/MultiSelect.svelte';
	import { formatDate } from '#lib/dates.ts';
	import {
		fieldLabels,
		nameKey,
		sameAddress,
		sources,
		statementCheck,
		type FieldName,
		type SourceLine,
		type Suggestions
	} from '#lib/domain/portfolio-import.ts';
	import { personName, splitPersonName } from '#lib/format.ts';
	import {
		heatingCostModelLabels,
		heatingCostValueLabels,
		operatingCostModelLabels,
		operatingCostValueLabels,
		propertyKindLabels
	} from '#lib/labels.ts';
	import { formatCents, parseAmount } from '#lib/money.ts';
	import { newTenantLabel, newTenantValue } from '#lib/new-tenant.ts';
	import type { PageData } from './$types';

	let {
		data,
		draft,
		hasLease,
		hasStatement,
		show,
		discard,
		onedit
	}: {
		data: PageData;
		draft: Suggestions;
		hasLease: boolean;
		hasStatement: boolean;
		show: (line: SourceLine) => void;
		discard: () => void;
		onedit?: () => void;
	} = $props();

	let values = $state(untrack(() => ({ ...draft.values })));
	let withLease = $state(untrack(() => hasLease));
	let propertyName = $state(untrack(() => values.street ?? ''));
	let propertyKind = $state<keyof typeof propertyKindLabels>('building');
	let propertyId = $state('');
	let unitId = $state('');
	let operating = $state<keyof typeof operatingCostModelLabels>('prepayment');
	let heating = $state<keyof typeof heatingCostModelLabels>('prepayment');
	let errors = $state<Record<string, string>>({});
	let saving = $state(false);
	let errorBox = $state<HTMLDivElement>();
	const addressMatch = $derived(
		data.properties.filter((house) =>
			sameAddress(house, { street: values.street ?? '', postalCode: values.postalCode ?? '' })
		)
	);
	const units = $derived(data.units.filter((unit) => unit.propertyId === propertyId));
	const unitMatch = $derived(
		units.find((unit) => nameKey(unit.name) === nameKey(values.unitName ?? ''))
	);
	const existingUnit = $derived(
		withLease && unitId ? units.find((unit) => unit.id === unitId) : undefined
	);
	const start = $derived(
		values.startDate && values.startDate > data.monthStart ? values.startDate : data.monthStart
	);
	const names = $derived(values.tenantNames?.split('; ').filter(Boolean) ?? []);
	const known = $derived(
		names.filter((name) => data.tenants.some((row) => nameKey(row.label) === nameKey(name)))
	);
	// A name match is not proof of identity. Keep the whole group unselected in
	// that case so a new co-tenant doesn't silently become the main tenant.
	const newPeople = $derived(
		known.length
			? []
			: names.flatMap((name) => {
					const parsed = splitPersonName(name);
					return parsed ? [newTenantValue(parsed)] : [];
				})
	);

	function create(text: string) {
		const name = splitPersonName(text);
		if (!name) return { note: 'Für einen neuen Mieter Vor- und Nachnamen eintippen.' };
		return {
			value: newTenantValue(name),
			label: '„' + personName(name) + '“ als neuen Mieter anlegen'
		};
	}
	const amount = (key: FieldName) => parseAmount(values[key] || '0', data.amountInput) ?? 0;
	const rent = $derived(
		amount('baseRent') +
			(operating === 'inclusive' ? 0 : amount('operatingCostPrepayment')) +
			(heating === 'tenant_contract' ? 0 : amount('heatingCostPrepayment'))
	);
	const prior = $derived(statementCheck(values.notes ?? ''));
</script>

{#snippet evidence(name: FieldName)}
	{#if draft.evidence[name]}
		{@const conflict = draft.conflicts.includes(name)}
		{@const previousOnly =
			(name === 'tenantNames' || name === 'persons') &&
			draft.evidence[name]?.every((entry) => entry.source === 'statement')}
		<div class="sources" class:conflict>
			{#each draft.evidence[name] ?? [] as entry, index (index)}
				{@const display =
					name === 'endDate' || name === 'startDate' ? formatDate(entry.value) : entry.value}
				<div class="choice">
					{#if conflict && name !== 'tenantNames'}
						<button
							type="button"
							class="secondary small"
							aria-pressed={values[name] === entry.value}
							onclick={() => (values[name] = entry.value)}>{display} verwenden</button
						>
					{/if}
					<button
						type="button"
						class="link"
						onclick={() => show(entry)}
						aria-label="{fieldLabels[name]} im Original · {sources[
							entry.source
						]}, Seite {entry.page}{conflict ? ' · ' + display : ''}"
					>
						{previousOnly || (conflict && name === 'tenantNames') ? display + ' · ' : ''}{sources[
							entry.source
						]} S. {entry.page}
					</button>
				</div>
			{/each}
		</div>
	{/if}
{/snippet}

{#snippet field(
	name: FieldName,
	required = false,
	type = 'text',
	label: string = fieldLabels[name]
)}
	{@const needsValue = required || (type === 'decimal' && draft.conflicts.includes(name))}
	<div class="entry">
		<Field label={label + (needsValue ? '' : ' (optional)')} error={errors[name]}>
			<input
				{name}
				type={type === 'date' ? 'date' : 'text'}
				inputmode={type === 'decimal' ? 'decimal' : undefined}
				placeholder={name === 'persons' ? '1' : undefined}
				bind:value={values[name]}
				required={needsValue}
				aria-invalid={errors[name] ? 'true' : undefined}
			/>
		</Field>
		{@render evidence(name)}
	</div>
{/snippet}

{#if draft.conflicts.length}
	<Alert tone="warning"
		><p>
			Abweichende Angaben bei {draft.conflicts.map((name) => fieldLabels[name]).join(', ')}.
			Vergleiche die Fundstellen und wähle den passenden Wert oder trage ihn selbst ein.
		</p></Alert
	>
{/if}
{#if Object.keys(errors).length}
	<div tabindex="-1" bind:this={errorBox}>
		<Alert tone="danger"
			><p>Es wurde nichts gespeichert.</p>
			{#each Object.values(errors) as message, i (i)}<p>{message}</p>{/each}</Alert
		>
	</div>
{/if}
<form
	class="card"
	method="POST"
	oninput={() => onedit?.()}
	onchange={() => onedit?.()}
	use:enhance={() => {
		saving = true;
		return async ({ result, update }) => {
			saving = false;
			if (result.type === 'failure') {
				errors = result.data?.errors as Record<string, string>;
				await tick();
				errorBox?.focus();
			} else await update();
		};
	}}
>
	<FormSection
		title="Objekt"
		description="Wähle ein vorhandenes Objekt oder lege eines an. Vorhandene Daten bleiben unverändert."
	>
		{#if data.properties.length}
			<div class="form-wide">
				<Field label="Objekt auswählen" error={errors.propertyId}>
					<select name="propertyId" bind:value={propertyId} onchange={() => (unitId = '')}>
						<option value="">Neues Objekt anlegen</option>
						{#each data.properties as house (house.id)}
							<option value={house.id}
								>{house.name} · {house.street}, {house.postalCode} {house.city}</option
							>
						{/each}
					</select>
				</Field>
			</div>
		{/if}
		{#if !propertyId}
			{#if addressMatch.length}
				<div class="form-wide">
					<p>Diese Adresse ist bereits erfasst.</p>
					{#each addressMatch as house (house.id)}
						<button type="button" class="secondary small" onclick={() => (propertyId = house.id)}
							>{house.name} verwenden</button
						>
					{/each}
					{#if addressMatch.every((house) => house.kind === 'condominium')}
						{#if propertyKind === 'condominium'}
							<label class="inline">
								<input type="checkbox" name="separateCondominium" required />
								Ich lege eine weitere Eigentumswohnung mit eigenem Objektnamen und eigener Hausgeldabrechnung
								an.
							</label>
						{:else}
							<p>
								Für eine weitere Wohnung mit eigener Hausgeldabrechnung wähle die Objektart
								„Eigentumswohnung in einer WEG“.
							</p>
						{/if}
					{/if}
				</div>
			{/if}
			<Field label="Objektname" error={errors.propertyName}>
				<input name="propertyName" bind:value={propertyName} required maxlength="100" />
			</Field>
			<Field label="Objektart" error={errors.propertyKind}>
				<select name="propertyKind" bind:value={propertyKind}>
					{#each Object.entries(propertyKindLabels) as [kind, label] (kind)}<option value={kind}
							>{label}</option
						>{/each}
				</select>
			</Field>
			{@render field('street', true)}
			{@render field('postalCode', true)}
			{@render field('city', true)}
		{:else if values.street && values.postalCode && !addressMatch.some((item) => item.id === propertyId)}
			<p class="form-wide error">
				Die Adresse im Dokument weicht vom gewählten Objekt ab. Prüfe die Zuordnung.
			</p>
		{/if}
	</FormSection>
	<FormSection title="Wohnung">
		<input type="hidden" name="mode" value={withLease ? 'lease' : 'unit'} />
		<label class="inline form-wide"
			><input type="checkbox" bind:checked={withLease} />Mieter und Mietvertrag übernehmen</label
		>
		{#if withLease && units.length}
			<div class="form-wide">
				<Field label="Wohnung auswählen" error={errors.unitId}>
					<select name="unitId" bind:value={unitId}>
						<option value="">Neue Wohnung anlegen</option>
						{#each units as unit (unit.id)}
							<option value={unit.id}
								>{unit.name}{unit.floorArea ? ' · ' + unit.floorArea + ' m²' : ''}</option
							>
						{/each}
					</select>
				</Field>
			</div>
		{/if}
		{#if !existingUnit}
			{@render field('unitName', true)}
			{@render field('floorArea', false, 'decimal')}
			{#if unitMatch}
				<div class="form-wide">
					Diese Wohnung gibt es schon.
					{#if withLease}<button type="button" class="link" onclick={() => (unitId = unitMatch.id)}
							>{unitMatch.name} verwenden</button
						>{/if}
				</div>
			{/if}
		{:else if values.unitName && nameKey(existingUnit.name) !== nameKey(values.unitName)}
			<p class="form-wide error">
				Im Dokument steht „{values.unitName}“. Prüfe die gewählte Wohnung.
			</p>
		{/if}
	</FormSection>

	{#if withLease}
		<FormSection
			title="Mietvertrag"
			description="Wohnraum mit fester Miete. Der erste Name ist der Hauptmieter. Ergänze weitere Vertragspartner bei Bedarf."
		>
			{#if draft.evidence.tenantNames?.every((entry) => entry.source === 'statement') || draft.evidence.persons?.every((entry) => entry.source === 'statement')}
				<p class="form-wide">
					Prüfe, wer den Vertrag unterschrieben hat und wie viele Personen beim Einzug in der
					Wohnung lebten.
				</p>
			{/if}
			{#if known.length}
				<p class="form-wide">
					Bereits erfasst oder namensgleich mit {known.join(', ')}. Wähle alle Vertragspartner in
					der gewünschten Reihenfolge aus.
				</p>
			{/if}
			<MultiSelect
				name="tenantIds"
				label="Mieter"
				options={data.tenants}
				selected={newPeople}
				placeholder="Mieter suchen oder neu eintippen …"
				empty="Kein Mieter gefunden."
				error={errors.tenantIds}
				{create}
				labelOf={newTenantLabel}
			/>
			<div class="form-wide">{@render evidence('tenantNames')}</div>
			{@render field('startDate', true, 'date')}
			{@render field('endDate', false, 'date')}
			{@render field('persons')}
		</FormSection>
		<FormSection
			title="Miete"
			description="Gib die monatlichen Beträge bei Vertragsbeginn und die gesamte vereinbarte Kaution an. Spätere Änderungen von Miete und Vorauszahlungen trägst du nach der Übernahme unter „Miethöhe“ mit Datum ein."
		>
			{@render field('baseRent', true, 'decimal')}
			{@render field('securityDeposit', false, 'decimal')}
			{#if amount('securityDeposit') > amount('baseRent') * 3}
				<p class="error form-wide">Die Kaution übersteigt drei Nettokaltmieten (§ 551 BGB).</p>
			{/if}
			<Field label="Betriebskostenart" error={errors.operatingCostModel} rowStart>
				<select name="operatingCostModel" bind:value={operating}>
					{#each Object.entries(operatingCostModelLabels) as [model, label] (model)}<option
							value={model}>{label}</option
						>{/each}
				</select>
			</Field>
			{#if operating !== 'inclusive'}
				{@render field(
					'operatingCostPrepayment',
					false,
					'decimal',
					operatingCostValueLabels[operating]
				)}
			{/if}
			<Field label="Heizkostenart" error={errors.heatingCostModel} rowStart>
				<select name="heatingCostModel" bind:value={heating}>
					{#each Object.entries(heatingCostModelLabels) as [model, label] (model)}<option
							value={model}>{label}</option
						>{/each}
				</select>
			</Field>
			{#if heating !== 'tenant_contract'}
				{@render field('heatingCostPrepayment', false, 'decimal', heatingCostValueLabels[heating])}
			{/if}
			<p class="form-wide">
				<strong>Monatlich {formatCents(rent)}</strong> · Mietkonto ab {formatDate(start)}. Frühere
				Monate bleiben ohne Sollstellung.
			</p>
		</FormSection>
	{/if}

	{#if hasStatement}
		<FormSection
			title="Vorjahr"
			description="Nur als Notiz {withLease
				? 'im Mietvertrag'
				: 'an der Wohnung'}. Aus der Abrechnung entstehen keine Buchungen oder Belege. Entferne Zeilen, die du nicht brauchst."
		>
			<div class="form-wide">
				{#if prior}
					<Alert tone={prior.matches ? 'success' : 'warning'}>
						<p>
							{prior.text}
							{prior.matches
								? 'Die Beträge stimmen überein.'
								: 'Das Ergebnis weicht von der Notiz ab. Vergleiche die Beträge mit dem Original.'}
						</p>
					</Alert>
				{/if}
				<Field label="Notiz zur Vorjahresabrechnung (optional)" error={errors.notes}>
					<textarea name="notes" rows="5" maxlength="2000" bind:value={values.notes}></textarea>
				</Field>
				<div class="sources">
					{#each [...new Set(draft.evidence.notes?.map((row) => row.page))] as page (page)}
						<button
							type="button"
							class="link"
							onclick={() => show(draft.evidence.notes!.find((item) => item.page === page)!)}
							>Vorjahresabrechnung S. {page}</button
						>
					{/each}
				</div>
			</div>
		</FormSection>
	{/if}
	<div class="form-actions">
		<label class="inline"
			><input name="confirmed" type="checkbox" required />Ich habe die Angaben und Zuordnungen
			geprüft.</label
		>
	</div>
	<div class="form-actions">
		<button type="submit" disabled={saving}
			>{withLease ? 'Mietvertrag übernehmen' : 'Wohnung übernehmen'}</button
		>
		<button type="button" class="secondary" disabled={saving} onclick={discard}
			>Entwurf verwerfen</button
		>
	</div>
</form>

<style>
	.entry {
		min-width: 0;
	}
	.sources {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem 1rem;
		margin-top: 0.5rem;
		color: var(--color-muted);
	}
	.sources.conflict {
		flex-direction: column;
	}
	.choice {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 0.4rem;
	}
	.sources button {
		font-size: var(--text-xs);
		text-align: left;
		overflow-wrap: anywhere;
	}
	.choice button[aria-pressed='true'] {
		border-color: var(--color-text);
	}
	.form-actions + .form-actions {
		margin-top: 1rem;
	}
</style>
