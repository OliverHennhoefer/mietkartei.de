<script lang="ts">
	import { enhance } from '$app/forms';
	import { untrack } from 'svelte';
	import {
		heatingCostModelLabels,
		heatingCostValueLabels,
		leaseKindLabels,
		letterLanguageLabels,
		operatingCostModelLabels,
		operatingCostValueLabels,
		rentModelLabels,
		terminatedByLabels
	} from '../labels';
	import { personName, splitPersonName } from '../format';
	import { newTenantLabel, newTenantValue } from '../new-tenant';
	import type {
		HeatingCostModel,
		LeaseKind,
		LetterLanguage,
		OperatingCostModel,
		RentModel,
		TerminatedBy
	} from '../server/db/schema';
	import type { LeaseSummary, Property, Tenant, Unit } from '../server/leases';
	import Field from './Field.svelte';
	import FormSection from './FormSection.svelte';
	import MultiSelect from './MultiSelect.svelte';

	// The lease form, shared by /vertraege/neu (mode create: units and amounts included) and
	// /vertraege/[id]/bearbeiten (mode edit: the units are shown, not edited; the amounts, deposit
	// and persons at the start of the lease and the notice fields are edited). Values are the
	// strings of the last submit or the defaults of the page.
	let {
		mode,
		action,
		values,
		errors,
		tenants,
		units = [],
		rooms = [],
		lease,
		depositWarning,
		submitLabel,
		nextLabel = null,
		cancelHref
	}: {
		mode: 'create' | 'edit';
		action: string;
		values: Record<string, string>;
		errors: Partial<Record<string, string>>;
		tenants: Tenant[];
		rooms?: { id: string; unitId: string; name: string }[];
		units?: { unit: Unit; property: Property }[];
		lease?: LeaseSummary;
		depositWarning?: string;
		submitLabel: string;
		/** A second button that saves and starts the next one (name="next"), when set. */
		nextLabel?: string | null;
		cancelHref: string;
	} = $props();

	// The enum values come from the label tables: a component must not import the server schema.
	const leaseKinds = Object.keys(leaseKindLabels) as LeaseKind[];
	const rentModels = Object.keys(rentModelLabels) as RentModel[];
	const operatingCostModels = Object.keys(operatingCostModelLabels) as OperatingCostModel[];
	const heatingCostModels = Object.keys(heatingCostModelLabels) as HeatingCostModel[];
	const letterLanguages = Object.keys(letterLanguageLabels) as LetterLanguage[];
	const terminatedByParties = Object.keys(terminatedByLabels) as TerminatedBy[];

	const tenantOptions = $derived(
		tenants.map((tenant) => ({
			value: tenant.id,
			label: personName(tenant),
			hint: tenant.email ?? undefined
		}))
	);
	const tenantName = (id: string) =>
		tenantOptions.find((option) => option.value === id)?.label ??
		(mode === 'create' ? newTenantLabel(id) : undefined);
	const initial = untrack(() => {
		const ids = [
			...new Set((values.tenantIds ?? '').split(',').filter((id) => id && tenantName(id)))
		];
		const named = mode === 'create' || values.named === 'on';
		const mainIds = values.named ? (values.mainTenantIds ?? '').split(',').filter(Boolean) : ids;
		return {
			ids,
			named,
			mainIds,
			contact: values.contactTenantId ?? '',
			persons: values.persons ? Number(values.persons) : ids.length || 1,
			fixedPersons: mode === 'edit' || !!values.persons
		};
	});
	let selectedIds = $state(initial.ids);
	let named = $state(initial.named);
	let mainIds = $state(initial.mainIds);
	let contact = $state(initial.contact);
	let persons = $state(initial.persons);
	let fixedPersons = initial.fixedPersons;

	function changeTenants(ids: string[]) {
		mainIds = ids.filter(
			(id) => ids.length === 1 || mainIds.includes(id) || !selectedIds.includes(id)
		);
		selectedIds = ids;
		if (!ids.includes(contact)) contact = '';
		if (!fixedPersons) persons = ids.length || 1;
	}

	let selectedUnit = $state<string>();
	const choices = $derived(rooms.filter((r) => r.unitId === (selectedUnit ?? values.unitId)));
	const unitOptions = $derived(
		units.map(({ unit, property }) => ({
			value: unit.id,
			label: `${unit.name} · ${property.name}`
		}))
	);
	/** A name typed into the tenant select that matches nobody: created with the lease. */
	function newTenantOption(text: string) {
		const name = splitPersonName(text);
		if (!name) return { note: 'Für einen neuen Mieter Vor- und Nachnamen eintippen.' };
		return { value: newTenantValue(name), label: `„${personName(name)}“ als neuen Mieter anlegen` };
	}
	const invalid = (name: string) => (errors[name] ? 'true' : undefined);
	// The index section shows while the rent model is an indexed rent.
	// svelte-ignore state_referenced_locally
	let rentModel = $state(values.rentModel || 'fixed');
	let leaseKind = $state(untrack(() => values.kind || 'residential'));
	// Follows the select, so the heating prepayment field disappears for a tenant's own contract.
	// svelte-ignore state_referenced_locally
	let heatingCostModel = $state((values.heatingCostModel || 'prepayment') as HeatingCostModel);
	// Follows the select, so the amount fields are named after the chosen models.
	// svelte-ignore state_referenced_locally
	let operatingCostModel = $state(
		(values.operatingCostModel || 'prepayment') as OperatingCostModel
	);
	// Keep the field visible only when editing a legacy inclusive lease that already stored a
	// non-zero amount, so saving an unrelated edit does not silently drop it to 0.
	const keepLegacyInclusiveOperatingCost = $derived(
		mode === 'edit' &&
			lease?.operatingCostModel === 'inclusive' &&
			lease.operatingCostPrepayment !== 0
	);
</script>

<form method="POST" {action} class="card" use:enhance>
	<FormSection
		title="Mieter und Laufzeit"
		description="Wer die Einheit mietet, ab wann und nach welchem Modell."
	>
		{#if mode === 'create'}
			<div class="form-wide">
				<Field label="Einheit" error={errors.unitId}>
					<select
						onchange={(event) => (selectedUnit = event.currentTarget.value)}
						name="unitId"
						aria-invalid={invalid('unitId')}
						required
					>
						<option value="" selected={!values.unitId}>Bitte wählen</option>
						{#each units as { unit, property } (unit.id)}
							<option value={unit.id} selected={values.unitId === unit.id}>
								{unit.name} · {property.name}
							</option>
						{/each}
					</select>
				</Field>
			</div>
			{#if choices.length}
				{#key selectedUnit ?? values.unitId}
					<Field label="Mietgegenstand" error={errors.roomId}>
						<select name="roomId">
							<option value="">Ganze Wohnung</option>
							{#each choices as room (room.id)}
								<option value={room.id} selected={room.id === values.roomId}>{room.name}</option>
							{/each}
						</select>
					</Field>
				{/key}
			{/if}
			<MultiSelect
				name="extraUnitIds"
				label="Weitere Einheiten (optional)"
				options={unitOptions}
				selected={(values.extraUnitIds ?? '').split(',').filter(Boolean)}
				placeholder="Einheit suchen …"
				empty="Keine Einheit gefunden."
				hint="Eine Garage oder ein Stellplatz, die mit der Wohnung vermietet werden, gehören in denselben Mietvertrag: eine Miete, eine Zahlung, ein Mietkonto. Ihre Miete trägst du unten bei „Miete Garage/Stellplatz“ ein."
				error={errors.extraUnitIds}
			/>
		{:else if lease}
			<div class="form-wide">
				<p>
					<strong>Einheiten:</strong>
					{lease.unit.name} · {lease.property.name}{#each lease.extraUnits as unit (unit.id)}, {unit.name}{/each}
				</p>
				<p class="muted small">
					Die Einheiten eines laufenden Vertrags lassen sich nicht ändern. Beende den Vertrag und
					lege einen neuen an.
				</p>
			</div>
		{/if}
		<MultiSelect
			name="tenantIds"
			label="Mieter"
			options={tenantOptions}
			selected={initial.ids}
			onchange={changeTenants}
			placeholder={mode === 'create' ? 'Mieter suchen oder neu eintippen …' : 'Mieter suchen …'}
			empty="Kein Mieter gefunden."
			hint={mode === 'create'
				? 'Du kannst mehrere Personen auswählen. Neue Mieter legst du mit Vor- und Nachnamen direkt hier an.'
				: 'Entferne nur versehentlich eingetragene Personen. Ein- und Austritte erfasst du in der Vertragsübersicht.'}
			error={errors.tenantIds}
			create={mode === 'create' ? newTenantOption : undefined}
			labelOf={mode === 'create' ? newTenantLabel : undefined}
		/>
		{#if selectedIds.length > 1}
			<div class="form-wide roles">
				{#if !initial.named}
					<label class="inline">
						<input type="checkbox" bind:checked={named} />
						Hauptmieter selbst festlegen und namentlich anschreiben
					</label>
				{/if}
				{#if named}
					<fieldset>
						<legend>Hauptmieter</legend>
						<p class="muted small">
							Briefe und Abrechnungen nennen alle ausgewählten Personen, solange sie Vertragspartei
							sind. Auch bei gleichem Nachnamen steht jeder Name einzeln im Schreiben.
						</p>
						{#each selectedIds as id (id)}
							<label class="inline">
								<input type="checkbox" name="mainTenantIds" value={id} bind:group={mainIds} />
								{tenantName(id)}
							</label>
						{/each}
						{#if errors.mainTenantIds}<span class="error">{errors.mainTenantIds}</span>{/if}
					</fieldset>
				{:else}
					<p class="muted small">
						Die bisherige Anrede bleibt erhalten. Bei gleichem Nachnamen schreibt mietkartei die
						Familie an, sonst den bisherigen Hauptmieter.
					</p>
				{/if}
				<Field
					label="Ansprechpartner (optional)"
					error={errors.contactTenantId}
					hint="Die Postanschrift und die E-Mail-Adresse für die Einladung ins Mieterportal haben Vorrang. Die Auswahl ändert nicht, wer im Brief genannt wird."
				>
					<select name="contactTenantId" bind:value={contact}>
						<option value="">Kein Ansprechpartner</option>
						{#each selectedIds as id (id)}
							<option value={id}>{tenantName(id)}</option>
						{/each}
					</select>
				</Field>
			</div>
		{:else}
			{#if named && selectedIds.length}<input
					type="hidden"
					name="mainTenantIds"
					value={selectedIds[0]}
				/>{/if}
			<input type="hidden" name="contactTenantId" value={contact} />
		{/if}
		{#if named}<input type="hidden" name="named" value="on" />{/if}
		<Field label="Beginn" error={errors.startDate}>
			<input
				name="startDate"
				type="date"
				defaultValue={values.startDate ?? ''}
				aria-invalid={invalid('startDate')}
				required
			/>
		</Field>
		<Field
			label="Vertragsende (optional)"
			error={errors.endDate}
			hint="Leer bei unbefristeten Verträgen."
		>
			<input
				name="endDate"
				type="date"
				defaultValue={values.endDate ?? ''}
				aria-invalid={invalid('endDate')}
			/>
		</Field>
		<Field
			label="Art des Mietverhältnisses"
			error={errors.kind}
			hint="Vorbelegt mit Wohnraum; für einen Stellplatz oder ein Gewerbe bitte anpassen. Die Regeln zu Kaution, Staffel und Index gelten nur für Wohnraum, die Kündigungsfristen richten sich nach der Art."
		>
			<select name="kind" bind:value={leaseKind} aria-invalid={invalid('kind')} required>
				{#each leaseKinds as kind (kind)}
					<option value={kind}>
						{leaseKindLabels[kind]}
					</option>
				{/each}
			</select>
		</Field>
		<Field label="Mietmodell" error={errors.rentModel}>
			<select name="rentModel" bind:value={rentModel} aria-invalid={invalid('rentModel')} required>
				{#each rentModels as model (model)}
					<option value={model}>
						{rentModelLabels[model]}
					</option>
				{/each}
			</select>
		</Field>
		<Field
			label="Personen bei Einzug"
			error={errors.persons}
			hint="Für die Betriebskosten zählt die tatsächliche Belegung. Passe den Vorschlag an, wenn mehr oder weniger Personen einziehen."
		>
			<input
				name="persons"
				type="number"
				min="0"
				max="20"
				bind:value={persons}
				oninput={() => (fixedPersons = true)}
				aria-invalid={invalid('persons')}
			/>
		</Field>
	</FormSection>

	<FormSection title="Miete">
		{#snippet about()}
			{#if mode === 'edit' && lease}
				Die Beträge bei Vertragsbeginn. Spätere Änderungen pflegst du im Reiter
				<a href="/vertraege/{lease.id}/miethoehe">Miethöhe</a>; eine Korrektur hier gilt auch für
				spätere Mietänderungen, die den bisherigen Betrag übernommen hatten.
			{:else}
				Die Beträge zu Beginn des Vertrags. Spätere Änderungen pflegst du im Reiter Miethöhe.
			{/if}
		{/snippet}
		<Field
			label="Kaltmiete"
			error={errors.baseRent}
			hint="Ohne eine mitvermietete Garage oder einen Stellplatz; deren Miete steht im nächsten Feld."
		>
			<input
				name="baseRent"
				defaultValue={values.baseRent ?? ''}
				inputmode="decimal"
				placeholder="z. B. 650"
				aria-invalid={invalid('baseRent')}
				required
			/>
		</Field>
		<Field
			label="Miete Garage/Stellplatz (optional)"
			error={errors.parkingRent}
			hint="Die Miete für eine Garage oder einen Stellplatz, die mit der Einheit vermietet werden. Sie kommt zur Kaltmiete hinzu, zählt nicht zur Kaltmiete je m² für den Mietspiegel und steht in der Steuerübersicht bei den Garagen."
		>
			<input
				name="parkingRent"
				defaultValue={values.parkingRent ?? ''}
				inputmode="decimal"
				placeholder="0"
				aria-invalid={invalid('parkingRent')}
			/>
		</Field>
		<Field
			label="Kaution"
			error={errors.securityDeposit}
			hint="Bei Wohnraum höchstens drei Nettokaltmieten (§ 551 BGB)."
			note={depositWarning}
		>
			<input
				name="securityDeposit"
				defaultValue={values.securityDeposit ?? ''}
				inputmode="decimal"
				placeholder="0"
				aria-invalid={invalid('securityDeposit')}
			/>
		</Field>
		<Field
			label="Betriebskostenart"
			error={errors.operatingCostModel}
			hint={operatingCostModel === 'inclusive'
				? 'Die Betriebskosten sind in der Kaltmiete enthalten; es fällt kein gesonderter Betrag an und es wird keine Betriebskostenabrechnung erstellt.'
				: undefined}
			rowStart
		>
			<select
				name="operatingCostModel"
				bind:value={operatingCostModel}
				aria-invalid={invalid('operatingCostModel')}
				required
			>
				{#each operatingCostModels as model (model)}
					<option value={model}>
						{operatingCostModelLabels[model]}
					</option>
				{/each}
			</select>
		</Field>
		{#if operatingCostModel !== 'inclusive' || keepLegacyInclusiveOperatingCost}
			<Field
				label={operatingCostValueLabels[operatingCostModel]}
				error={errors.operatingCostPrepayment}
			>
				<input
					name="operatingCostPrepayment"
					defaultValue={values.operatingCostPrepayment ?? ''}
					inputmode="decimal"
					placeholder="0"
					aria-invalid={invalid('operatingCostPrepayment')}
				/>
			</Field>
		{/if}
		<Field
			label="Heizkostenart"
			error={errors.heatingCostModel}
			hint={heatingCostModel === 'tenant_contract'
				? 'Etwa bei einer Etagenheizung mit eigenem Gasvertrag: Der Mieter zahlt dir keine Heizkostenvorauszahlung. Wartung und Abgasmessung der Heizung legst du mit den Betriebskosten um.'
				: undefined}
			rowStart
		>
			<select
				name="heatingCostModel"
				bind:value={heatingCostModel}
				aria-invalid={invalid('heatingCostModel')}
				required
			>
				{#each heatingCostModels as model (model)}
					<option value={model}>
						{heatingCostModelLabels[model]}
					</option>
				{/each}
			</select>
		</Field>
		{#if heatingCostModel !== 'tenant_contract'}
			<Field label={heatingCostValueLabels[heatingCostModel]} error={errors.heatingCostPrepayment}>
				<input
					name="heatingCostPrepayment"
					defaultValue={values.heatingCostPrepayment ?? ''}
					inputmode="decimal"
					placeholder="0"
					aria-invalid={invalid('heatingCostPrepayment')}
				/>
			</Field>
		{/if}
	</FormSection>

	<FormSection
		title="Mietkonto"
		description="Wann die Miete fällig ist und ab wann mietkartei Soll und Zahlungen führt."
	>
		<Field
			label="Fälligkeit (Werktag des Monats)"
			error={errors.rentDueDay}
			hint="Die Miete ist am n-ten Werktag fällig, nach § 556b BGB am dritten. Samstage und bundesweite Feiertage zählen nicht."
		>
			<input
				name="rentDueDay"
				type="number"
				min="1"
				max="20"
				defaultValue={values.rentDueDay || '3'}
				aria-invalid={invalid('rentDueDay')}
			/>
		</Field>
		<Field
			label="Mietkonto führen ab (optional)"
			error={errors.ledgerStart}
			hint={mode === 'create'
				? 'Für Verträge, die schon länger laufen: Sollstellungen und Fristen ab diesem Tag. Was davor fällig war, etwa die Kautionsraten, gilt als erledigt. Leer = der erste Tag des laufenden Monats, wenn der Vertrag vor diesem Monat begonnen hat.'
				: 'Sollstellungen und Fristen ab diesem Tag; was davor fällig war, gilt als erledigt. Leer = ab Vertragsbeginn.'}
		>
			<input
				name="ledgerStart"
				type="date"
				defaultValue={values.ledgerStart ?? ''}
				aria-invalid={invalid('ledgerStart')}
			/>
		</Field>
		{#if mode === 'create'}
			<Field
				label="Anfangssaldo (optional)"
				error={errors.openingBalance}
				hint="Der Stand des Mietkontos am Tag „Mietkonto führen ab“, ohne Vorzeichen."
			>
				<input
					name="openingBalance"
					defaultValue={values.openingBalance ?? ''}
					inputmode="decimal"
					placeholder="0"
					aria-invalid={invalid('openingBalance')}
				/>
			</Field>
			<Field label="Anfangssaldo ist" error={errors.openingBalanceSide}>
				<select name="openingBalanceSide">
					<option value="arrears" selected={values.openingBalanceSide !== 'credit'}
						>Rückstand (Soll)</option
					>
					<option value="credit" selected={values.openingBalanceSide === 'credit'}
						>Guthaben (Haben)</option
					>
				</select>
			</Field>
		{/if}
	</FormSection>

	{#if rentModel === 'indexed'}
		<FormSection
			title="Indexmiete"
			description="Der Verbraucherpreisindex, auf dem die Miete beruht (§ 557b BGB)."
		>
			<Field
				label="Basismonat des Index"
				error={errors.indexBaseMonth}
				hint="Der Monat des Verbraucherpreisindex, auf dem die Miete beruht."
			>
				<input
					name="indexBaseMonth"
					type="month"
					defaultValue={values.indexBaseMonth ?? ''}
					aria-invalid={invalid('indexBaseMonth')}
				/>
			</Field>
			<Field
				label="Indexwert"
				error={errors.indexBaseValue}
				hint="Der Indexwert dieses Monats, z. B. 121,4."
			>
				<input
					name="indexBaseValue"
					defaultValue={values.indexBaseValue ?? ''}
					inputmode="decimal"
					aria-invalid={invalid('indexBaseValue')}
				/>
			</Field>
			<Field
				label="Basisjahr des Index"
				error={errors.indexBaseYear}
				hint="Das Basisjahr (= 100), auf das sich der Indexwert bezieht."
			>
				<input
					name="indexBaseYear"
					defaultValue={values.indexBaseYear ?? '2020'}
					inputmode="numeric"
					aria-invalid={invalid('indexBaseYear')}
				/>
			</Field>
			{#if leaseKind === 'residential'}
				<Field
					label="Mindeststeigerung in % (optional)"
					error={errors.indexThresholdPercent}
					hint="Ab dieser Steigerung des Verbraucherpreisindex erinnert dich mietkartei nach der Wartefrist, z. B. ab 2,5 %. Leer lassen für die Erinnerung zum frühestmöglichen Termin."
				>
					<input
						name="indexThresholdPercent"
						defaultValue={values.indexThresholdPercent ?? ''}
						inputmode="decimal"
						aria-invalid={invalid('indexThresholdPercent')}
					/>
				</Field>
			{/if}
		</FormSection>
	{/if}

	{#if mode === 'edit'}
		<FormSection title="Kündigung" description="Erst ausfüllen, wenn eine Kündigung vorliegt.">
			<Field label="Kündigung erhalten am (optional)" error={errors.terminatedAt}>
				<input
					name="terminatedAt"
					type="date"
					defaultValue={values.terminatedAt ?? ''}
					aria-invalid={invalid('terminatedAt')}
				/>
			</Field>
			<Field label="Gekündigt durch (optional)" error={errors.terminatedBy}>
				<select name="terminatedBy" aria-invalid={invalid('terminatedBy')}>
					<option value="" selected={!values.terminatedBy}>Keine Kündigung</option>
					{#each terminatedByParties as party (party)}
						<option value={party} selected={values.terminatedBy === party}>
							{terminatedByLabels[party]}
						</option>
					{/each}
				</select>
			</Field>
		</FormSection>
	{/if}

	<FormSection title="Schreiben und Notizen">
		<Field
			label="Sprache für Schreiben"
			error={errors.letterLanguage}
			hint="Auf Wunsch enthält die Betriebskostenabrechnung eine englische Übersetzung als Anlage. Die deutsche Fassung bleibt immer enthalten und maßgeblich."
		>
			<select name="letterLanguage" aria-invalid={invalid('letterLanguage')}>
				{#each letterLanguages as lang (lang)}
					<option value={lang} selected={(values.letterLanguage || 'de') === lang}>
						{letterLanguageLabels[lang]}
					</option>
				{/each}
			</select>
		</Field>
		<div class="form-wide">
			<Field label="Notizen (optional)" error={errors.notes}>
				<textarea name="notes" aria-invalid={invalid('notes')}>{values.notes ?? ''}</textarea>
			</Field>
		</div>
	</FormSection>

	<div class="form-actions">
		<button type="submit">{submitLabel}</button>
		{#if nextLabel}
			<button type="submit" name="next" value="1" class="secondary">{nextLabel}</button>
		{/if}
		<a href={cancelHref} class="button secondary">Abbrechen</a>
	</div>
</form>

<style>
	.roles,
	.roles fieldset {
		display: grid;
		gap: 0.75rem;
		min-width: 0;
	}
	.roles fieldset {
		border: 0;
		padding: 0;
		margin: 0;
	}
	.roles legend {
		font-weight: 600;
		padding: 0;
		margin-bottom: 0.25rem;
	}
	.roles label {
		overflow-wrap: anywhere;
	}
</style>
