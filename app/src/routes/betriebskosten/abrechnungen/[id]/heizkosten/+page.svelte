<script lang="ts">
	import { enhance } from '$app/forms';
	import Alert from '#lib/components/Alert.svelte';
	import Field from '#lib/components/Field.svelte';
	import FormSection from '#lib/components/FormSection.svelte';
	import { addDays, formatDate, isIsoDate } from '#lib/dates.ts';
	import { formatNumber } from '#lib/format.ts';
	import {
		HeatingError,
		heatSources,
		heatingRoles,
		heatingKeys,
		prepareHeating,
		usesStock,
		type HeatingSystem,
		type HeatingBill
	} from '#lib/domain/heating.ts';
	import { formatCents } from '#lib/money.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	const input = $derived(data.input);
	const heatKeys = $derived(heatingKeys(input.keys, 'heat'));
	const waterKeys = $derived(heatingKeys(input.keys, 'hot_water'));
	const heatMeters = $derived(input.meters.filter((m) => m.kind === 'heat'));
	const powerMeters = $derived(input.meters.filter((m) => m.kind === 'electricity'));
	const categoryNumber = (categoryId?: string) =>
		input.categories.find((category) => category.id === categoryId)?.betrkvItem;
	const billFor = (id: string): HeatingBill => {
		const item = input.items.find((candidate) => candidate.id === id);
		const category = categoryNumber(item?.categoryId);
		return {
			itemId: id,
			role: category === 11 ? 'power' : category === 5 ? 'water' : 'fuel',
			powerMeterId: '',
			electricityKwh: '',
			powerKwh: '',
			quantity: '',
			date: item?.invoiceDate ?? item?.periodStart ?? ''
		};
	};

	function newSystem(first = false): HeatingSystem {
		const fuels = input.items.filter((item) => {
			const category = categoryNumber(item.categoryId);
			return category !== 11 && category !== 5;
		});
		const single = first && fuels.length === 1 ? fuels[0] : undefined;
		const keyFor = (kind: 'heat' | 'hot_water', defaultId?: string) => {
			const keys = kind === 'heat' ? heatKeys : waterKeys;
			return (
				(
					keys.find((key) => key.id === defaultId) ??
					keys.find((key) => key.consumptionPercent === 70) ??
					keys[0]
				)?.id ?? ''
			);
		};
		return {
			...input.period,
			name: first ? 'Zentralheizung' : '',
			circleId: single?.billingCircleId ?? '',
			source:
				single?.fuel === 'oil'
					? 'oil'
					: single?.fuel === 'district_heating'
						? 'district'
						: 'boiler',
			method: 'meter',
			meterId: '',
			waterKwh: '',
			totalKwh: '',
			volume: '',
			temperature: '',
			reason: '',
			heatKey: keyFor('heat', single?.allocationKeyId),
			waterKey: keyFor('hot_water'),
			heatingValue: single?.fuel === 'oil' ? '10' : '',
			opening: [],
			closing: '',
			bills: single ? [billFor(single.id)] : []
		};
	}

	// svelte-ignore state_referenced_locally
	let systems = $state<HeatingSystem[]>(data.systems.length ? data.systems : [newSystem(true)]);
	const assigned = $derived(
		new Set(systems.flatMap((system) => system.bills.map((bill) => bill.itemId)))
	);
	const preview = $derived.by(() => {
		try {
			return { reports: prepareHeating(input, systems).reports };
		} catch (error) {
			if (!(error instanceof HeatingError)) throw error;
			return { message: error.message };
		}
	});

	function addSuccessor(system: HeatingSystem, index: number) {
		const next = newSystem();
		next.name = 'Neuer Kessel';
		next.circleId = system.circleId;
		next.heatKey = system.heatKey;
		next.waterKey = system.waterKey;
		next.method = system.method;
		next.start = addDays(system.end, 1);
		systems.splice(index + 1, 0, next);
	}

	function sourceChanged(system: HeatingSystem, source: string) {
		system.heatingValue = source === 'oil' ? '10' : source === 'pellets' ? '5' : '';
	}
</script>

<div class="toolbar"><a href={data.back}>← Zur Abrechnung</a></div>
<h2>Heizkosten · {data.propertyName}</h2>
<p class="muted">{formatDate(input.period.start)} – {formatDate(input.period.end)}</p>
<p>
	Ordne die Belege jeder Anlage einmal zu. Die übrigen Belege behalten ihre bisherigen Schlüssel.
</p>

<form method="POST" use:enhance>
	<input type="hidden" name="previous" value={data.previous ?? ''} />
	<input type="hidden" name="systems" value={JSON.stringify(systems)} />
	{#each systems as system, index (system)}
		{@const stock = usesStock(system.source)}
		{@const unit = system.source === 'oil' ? 'l' : 'kg'}
		{@const carried = data.stocks.find(
			(s) => s.circleId === system.circleId && s.source === system.source
		)}
		{@const candidates = input.items.filter(
			(item) => (item.billingCircleId ?? '') === system.circleId && !assigned.has(item.id)
		)}
		<article class="card">
			<div class="row between">
				<h3>Anlage {index + 1}</h3>
				<button type="button" class="secondary small" onclick={() => systems.splice(index, 1)}
					>Anlage entfernen</button
				>
			</div>
			<div class="form">
				<FormSection
					title="Versorgung"
					description="Mehrere Anlagen im selben Zeitraum brauchen getrennte Abrechnungskreise."
				>
					<Field label="Name der Anlage">
						<input
							bind:value={system.name}
							required
							maxlength="80"
							placeholder="z. B. Heizung Vorderhaus"
						/>
					</Field>
					<Field label="Wärmeerzeugung">
						<select
							bind:value={system.source}
							onchange={(e) => sourceChanged(system, e.currentTarget.value)}
						>
							{#each Object.entries(heatSources) as [value, label] (value)}
								<option {value}>{label}</option>
							{/each}
						</select>
					</Field>
					{#if input.circles.length || system.circleId}
						<Field label="Abrechnungskreis">
							<select bind:value={system.circleId}>
								<option value="">Gesamtes Objekt</option>
								{#each input.circles as circle (circle.id)}<option value={circle.id}
										>{circle.name}</option
									>{/each}
							</select>
						</Field>
					{/if}
					<Field label="In Betrieb von" rowStart
						><input
							type="date"
							min={input.period.start}
							max={input.period.end}
							bind:value={system.start}
							required
						/></Field
					>
					<Field label="In Betrieb bis"
						><input
							type="date"
							min={system.start}
							max={input.period.end}
							bind:value={system.end}
							required
						/></Field
					>
					<div class="form-wide muted small">
						{#if isIsoDate(system.end) && system.end < input.period.end}
							<button
								type="button"
								class="secondary small"
								onclick={() => addSuccessor(system, index)}
								>Nachfolgekessel ab {formatDate(addDays(system.end, 1))} anlegen</button
							>
						{:else}
							Bei Kesseltausch gib hier den letzten Betriebstag des alten Kessels ein. Danach kannst
							du den Nachfolger ergänzen.
						{/if}
					</div>
				</FormSection>
				<FormSection
					title="Belege"
					description="Wähle für separaten Betriebsstrom den Heizkostenbeleg. Bei einer gemeinsamen Stromrechnung kannst du den Beleg für Beleuchtung hier aufteilen."
				>
					{#each system.bills as bill, i (bill)}
						{@const item = input.items.find((candidate) => candidate.id === bill.itemId)}
						<div class="form-wide row between">
							{#if item}
								<span
									><strong>{item.description}</strong> · {formatCents(item.amount)}<br />
									<span class="small muted"
										>{formatDate(item.periodStart)} – {formatDate(item.periodEnd)}{item.fuelKwh
											? ' · ' + formatNumber(item.fuelKwh, 3) + ' kWh'
											: ''}</span
									></span
								>
							{:else}<span>Beleg nicht mehr verfügbar</span>{/if}
							<button
								type="button"
								class="secondary small"
								onclick={() => system.bills.splice(i, 1)}>Zuordnung lösen</button
							>
						</div>
						{#if categoryNumber(item?.categoryId) === 11}
							<Field label="Stromverbrauch laut Rechnung (kWh)">
								<input inputmode="decimal" bind:value={bill.electricityKwh} required />
							</Field>
							{#if powerMeters.length || bill.powerMeterId}
								<Field label="Stromzähler der Heizung">
									<select bind:value={bill.powerMeterId}>
										<option value="">Wert selbst eintragen</option>
										{#each powerMeters as meter, j (meter.id)}
											<option value={meter.id}
												>{meter.serialNumber || 'Hauszähler ' + (j + 1)}</option
											>
										{/each}
									</select>
								</Field>
							{/if}
							{#if !bill.powerMeterId}
								<Field label="Davon Betriebsstrom (kWh)"
									><input inputmode="decimal" bind:value={bill.powerKwh} required /></Field
								>
							{/if}
						{:else}
							<Field label="Verwendung">
								<select bind:value={bill.role}>
									{#each Object.entries(heatingRoles) as [value, label] (value)}
										<option {value}>{label}</option>
									{/each}
								</select>
							</Field>
						{/if}
						{#if stock && bill.role === 'fuel'}
							<Field label="Lieferdatum" rowStart
								><input type="date" bind:value={bill.date} required /></Field
							>
							<Field label={'Liefermenge (' + unit + ')'}
								><input inputmode="decimal" bind:value={bill.quantity} required /></Field
							>
						{/if}
					{/each}
					{#if candidates.length}
						<div class="form-wide">
							<Field label="Beleg hinzufügen">
								<select
									onchange={(e) => {
										const select = e.currentTarget;
										if (select.value) system.bills.push(billFor(select.value));
										select.value = '';
									}}
								>
									<option value="">Beleg wählen …</option>
									{#each candidates as item (item.id)}
										<option value={item.id}
											>{item.description} · {formatCents(item.amount)} · {formatDate(
												item.periodStart
											)}</option
										>
									{/each}
								</select>
							</Field>
						</div>
					{:else if !system.bills.length}
						<p class="form-wide">
							Keine offenen Heizkostenbelege in diesem Abrechnungskreis. <a
								href="/betriebskosten/belege/neu">Beleg erfassen</a
							>
						</p>
					{/if}
				</FormSection>
				{#if stock}
					<FormSection
						title="Brennstoffvorrat"
						description="Älteste Lieferung zuerst. Erfasse für jeden Restposten aus dem Vorjahr seine Menge und seinen Wert. Ohne Anfangsbestand lässt du die Liste leer."
					>
						{#if carried && system.opening.length === 0 && system.start === input.period.start}
							<div class="form-wide">
								<button
									type="button"
									class="secondary"
									onclick={() => (system.opening = carried.closing.map((lot) => ({ ...lot })))}
									>Restbestand von {carried.name} aus dem Vorjahr übernehmen</button
								>
							</div>
						{/if}
						{#each system.opening as lot, i (lot)}
							<div class="form-wide row between">
								<strong>Anfangsbestand {i + 1}</strong>
								<button
									type="button"
									class="secondary small"
									onclick={() => system.opening.splice(i, 1)}>Posten entfernen</button
								>
							</div>
							<Field label={'Menge (' + unit + ')'}
								><input inputmode="decimal" required bind:value={lot.quantity} /></Field
							>
							<Field label="Wert (€)"
								><input inputmode="decimal" required bind:value={lot.cost} /></Field
							>
							<Field label="CO₂-Menge (kg)"
								><input inputmode="decimal" bind:value={lot.co2Kg} /></Field
							>
							<Field label="Enthaltene CO₂-Kosten (€)"
								><input inputmode="decimal" bind:value={lot.co2Cost} /></Field
							>
						{/each}
						<div class="form-wide">
							<button
								type="button"
								class="secondary small"
								onclick={() =>
									system.opening.push({ quantity: '', cost: '', co2Kg: '', co2Cost: '' })}
								>Anfangsbestand hinzufügen</button
							>
						</div>
						<Field label={'Endbestand (' + unit + ')'}
							><input inputmode="decimal" bind:value={system.closing} required /></Field
						>
						<Field
							label={'Heizwert (kWh/' + unit + ')'}
							note="Der Wert vom Lieferanten geht vor. Die Vorgabe gilt nur, wenn er fehlt."
						>
							<input inputmode="decimal" required bind:value={system.heatingValue} />
						</Field>
					</FormSection>
				{/if}
				<FormSection
					title="Warmwasser"
					description="Erwärmt die Anlage auch Wasser, trenne die gemeinsamen Kosten nach § 9 HeizkostenV. Nutze vorrangig den Wärmezähler."
				>
					<div class="form-wide">
						<Field label="Wärme für Warmwasser bestimmen">
							<select bind:value={system.method}>
								<option value="meter">Gemessene Wärmemenge</option>
								<option value="volume">Ersatzberechnung aus gemessenem Volumen</option>
								<option value="area">Ausnahmefall ohne Wärme- und Volumenmessung</option>
								<option value="none">Nur Heizung, kein gemeinsames Warmwasser</option>
							</select>
						</Field>
					</div>
					{#if system.method !== 'none' && !stock}
						<Field
							label={system.source === 'pump' || system.source === 'district'
								? 'Abgegebene Wärme (kWh)'
								: 'Gesamtverbrauch (kWh)'}
							note={system.source === 'pump'
								? 'Gib die erzeugte Wärme der Pumpe an.'
								: 'Leer lassen, wenn alle Brennstoff- oder Wärmebelege kWh enthalten.'}
						>
							<input
								inputmode="decimal"
								bind:value={system.totalKwh}
								required={system.source === 'pump'}
							/>
						</Field>
					{/if}
					{#if system.method === 'meter'}
						{#if heatMeters.length || system.meterId}
							<Field label="Wärmezähler für Warmwasser">
								<select bind:value={system.meterId}>
									<option value="">Wert selbst eintragen</option>
									{#each heatMeters as meter, i (meter.id)}
										<option value={meter.id}>{meter.serialNumber || 'Hauszähler ' + (i + 1)}</option
										>
									{/each}
								</select>
							</Field>
						{/if}
						{#if !system.meterId}
							<Field label="Wärme für Warmwasser (kWh)"
								><input inputmode="decimal" bind:value={system.waterKwh} required /></Field
							>
						{/if}
					{:else if system.method !== 'none'}
						{#if system.method === 'volume'}
							<Field label="Gemessenes Warmwasservolumen (m³)" rowStart
								><input inputmode="decimal" required bind:value={system.volume} /></Field
							>
							<Field label="Mittlere Warmwassertemperatur (°C)"
								><input inputmode="decimal" required bind:value={system.temperature} /></Field
							>
						{/if}
						<div class="form-wide">
							<Field
								label="Begründung für die Abrechnung"
								note={system.method === 'volume'
									? 'Erkläre, weshalb die Wärmemessung unzumutbar aufwendig ist.'
									: 'Nur für volle Jahre, wenn weder Wärme noch Volumen messbar sind. Es zählen 32 kWh je m² versorgter Wohn- oder Nutzfläche.'}
							>
								<textarea bind:value={system.reason} maxlength="300" required></textarea>
							</Field>
						</div>
					{/if}
				</FormSection>
				<FormSection
					title="Verteilung"
					description="Die Schlüssel dieser Anlage gelten für alle zugeordneten Belege. Prüfe, ob § 7 HeizkostenV für dein Gebäude 70 % Verbrauch vorschreibt."
				>
					<Field label="Schlüssel für Heizung">
						<select bind:value={system.heatKey} required>
							<option value="" disabled>Bitte wählen</option>
							{#each heatKeys as key (key.id)}<option value={key.id}>{key.name}</option>{/each}
						</select>
					</Field>
					{#if system.method !== 'none'}
						<Field label="Schlüssel für Warmwasser">
							<select bind:value={system.waterKey} required>
								<option value="" disabled>Bitte wählen</option>
								{#each waterKeys as key (key.id)}<option value={key.id}>{key.name}</option>{/each}
							</select>
						</Field>
					{/if}
					{#if !heatKeys.length || (system.method !== 'none' && !waterKeys.length)}
						<p class="form-wide">
							<a href="/betriebskosten/schluessel"
								>Umlageschlüssel mit 50 bis 70 % Verbrauch anlegen</a
							>
						</p>
					{/if}
				</FormSection>
			</div>
		</article>
	{:else}
		<p>
			Ohne eigene Anlage gilt wieder der Schlüssel jedes Belegs. Gespeichert wird erst beim
			Übernehmen.
		</p>
	{/each}
	<button type="button" class="secondary" onclick={() => systems.push(newSystem())}
		>Anlage hinzufügen</button
	>
	{#if preview.reports?.length}
		<section class="card" aria-label="Vorschau">
			<h3>Rechenweg</h3>
			{#each preview.reports as report, index (index)}
				{#each report.explanation as line, i (i)}<p>{line}</p>{/each}
			{/each}
		</section>
	{:else if preview.message}
		<p class="muted" aria-live="polite">{preview.message}</p>
	{/if}
	{#if form?.message}<Alert tone="danger">{form.message}</Alert>{/if}
	<div class="form-actions">
		<button type="submit" disabled={!!preview.message}>In den Entwurf übernehmen</button>
		<a href={data.back}>Abbrechen</a>
	</div>
</form>

<style>
	.card {
		margin-block: 1.25rem;
		overflow-wrap: anywhere;
	}
	.card h3 {
		margin: 0;
	}
	article > .row {
		margin-bottom: 1.5rem;
	}
	.form-actions {
		margin-top: 1.5rem;
	}
</style>
