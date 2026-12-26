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
		readHeating,
		type BillSplit,
		type HeatGenerator,
		type HeatingSystem,
		type HeatingBill
	} from '#lib/domain/heating.ts';
	import { isDelivery, stockSource } from '#lib/domain/heating-input.ts';
	import {
		billPhases,
		readingDates,
		spansPeriods,
		supplyMeters
	} from '#lib/domain/heating-periods.ts';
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
	function newSplit(id: string): BillSplit {
		const gas = input.items.find((item) => item.id === id)?.fuel === 'gas';
		const meters = input.meters.filter((m) => m.kind === 'gas');
		return {
			meterId: gas && meters.length === 1 ? meters[0].id : '',
			readings: {},
			unit: gas ? 'm³' : 'kWh',
			fixed: ''
		};
	}
	const billFor = (id: string): HeatingBill => {
		const item = input.items.find((candidate) => candidate.id === id);
		const category = categoryNumber(item?.categoryId);
		return {
			itemId: id,
			split: newSplit(id),
			generatorId: '',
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

	function initialSystems() {
		if (!data.systems.length) return [newSystem(true)];
		return data.systems.map((system) => ({
			...system,
			bills: system.bills.map((bill) => ({ ...bill, split: bill.split ?? newSplit(bill.itemId) }))
		}));
	}
	let systems = $state<HeatingSystem[]>(initialSystems());
	const raw = $derived(JSON.stringify(systems));
	const assigned = $derived(
		new Set(systems.flatMap((system) => system.bills.map((bill) => bill.itemId)))
	);
	const preview = $derived.by(() => {
		try {
			return { reports: prepareHeating(input, readHeating(raw, data.amountInput)).reports };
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
		next.source = system.source;
		next.heatingValue = system.heatingValue;
		next.meterId = system.meterId;
		next.generators = system.generators?.map((g) => ({ ...g, kwh: '' }));
		next.hybridBasis = system.hybridBasis;
		next.reason = system.reason;
		next.temperature = system.temperature;
		next.start = addDays(system.end, 1);
		systems.splice(index + 1, 0, next);
	}

	function generator(name: string, source: HeatGenerator['source']): HeatGenerator {
		// Local form keys also need to work on a self-hosted HTTP origin.
		const id = crypto.getRandomValues(new Uint32Array(2)).join('-');
		return { id, name, source, kwh: '', meterId: '' };
	}

	function sourceChanged(system: HeatingSystem, source: string) {
		if (source === 'hybrid') {
			system.generators ??= [generator('Kessel', 'gas'), generator('Wärmepumpe', 'pump')];
			system.hybridBasis ??= '';
		}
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
	<input type="hidden" name="systems" value={raw} />
	{#each systems as system, index (system)}
		{@const stock = stockSource(system)}
		{@const unit = stock === 'oil' ? 'l' : 'kg'}
		{@const carried = data.stocks.find((s) => s.circleId === system.circleId && s.source === stock)}
		{@const shared = systems.flatMap((other) =>
			other === system
				? []
				: other.bills
						.filter((bill) => {
							const item = input.items.find((item) => item.id === bill.itemId);
							return (
								item &&
								!isDelivery(other, bill) &&
								billPhases(item, systems).some((phase) => phase.system === system)
							);
						})
						.map((bill) => ({
							name: other.name,
							item: input.items.find((item) => item.id === bill.itemId)!
						}))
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
					description="Für getrennte Heizungen wähle je einen Abrechnungskreis. Speisen mehrere Wärmeerzeuger dieselben Wohnungen, wähle die Hybridanlage."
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
						{#if isIsoDate(system.end) && system.end < input.period.end && !systems.some((other) => other.circleId === system.circleId && other.start === addDays(system.end, 1))}
							<button
								type="button"
								class="secondary small"
								onclick={() => addSuccessor(system, index)}
								>Nachfolgekessel ab {formatDate(addDays(system.end, 1))} anlegen</button
							>
						{:else if system.end === input.period.end}
							Bei Kesseltausch gib hier den letzten Betriebstag des alten Kessels ein. Danach kannst
							du den Nachfolger ergänzen.
						{/if}
					</div>
				</FormSection>
				{#if system.source === 'hybrid'}
					<FormSection
						title="Gemeinsamer Heizkreis"
						description="Erfasse je Erzeuger die gemessene Wärme, die er in denselben Heizkreis einspeist. Der Stromverbrauch der Wärmepumpe ist dafür ungeeignet."
					>
						{#each system.generators ?? [] as g, i (g)}
							<div class="row between form-wide">
								<strong>Wärmeerzeuger {i + 1}</strong>
								{#if (system.generators?.length ?? 0) > 2}
									<button
										type="button"
										class="secondary small"
										onclick={() => system.generators?.splice(i, 1)}>Erzeuger entfernen</button
									>
								{/if}
							</div>
							<Field label="Name des Erzeugers"
								><input bind:value={g.name} required maxlength="80" /></Field
							>
							<Field label="Art des Erzeugers">
								<select
									bind:value={g.source}
									onchange={(e) => {
										if (e.currentTarget.value === 'oil' || e.currentTarget.value === 'pellets')
											sourceChanged(system, e.currentTarget.value);
									}}
								>
									{#each Object.entries(heatSources) as [value, label] (value)}
										{#if value !== 'hybrid'}<option {value}
												>{value === 'pump' ? 'Wärmepumpe' : label}</option
											>{/if}
									{/each}
								</select>
							</Field>
							{#if heatMeters.length || g.meterId}
								<Field label="Wärmezähler des Erzeugers" rowStart>
									<select bind:value={g.meterId}>
										<option value="">Wert selbst eintragen</option>
										{#each heatMeters as meter, j (meter.id)}<option value={meter.id}
												>{meter.serialNumber || 'Hauszähler ' + (j + 1)}</option
											>{/each}
									</select>
								</Field>
							{/if}
							{#if !g.meterId}
								<Field label="Abgegebene Wärme (kWh)"
									><input inputmode="decimal" bind:value={g.kwh} required /></Field
								>
							{/if}
						{/each}
						<div class="form-wide">
							<button
								type="button"
								class="secondary small"
								onclick={() => (system.generators ??= []).push(generator('', 'boiler'))}
								>Erzeuger hinzufügen</button
							>
						</div>
					</FormSection>
				{/if}
				<FormSection
					title="Belege"
					description="Wähle für separaten Betriebsstrom den Heizkostenbeleg. Bei einer gemeinsamen Stromrechnung kannst du den Beleg für Beleuchtung hier aufteilen."
				>
					{#each shared as entry (entry.item.id)}
						<p class="form-wide">
							„{entry.item.description}“ wird anhand der Ablesung anteilig übernommen. Du
							bearbeitest die Rechnung bei „{entry.name}“.
						</p>
					{/each}
					{#each system.bills as bill, i (bill)}
						{@const item = input.items.find((candidate) => candidate.id === bill.itemId)}
						{@const split =
							item && spansPeriods(item, system) && !isDelivery(system, bill)
								? bill.split
								: undefined}
						{@const lighting = categoryNumber(item?.categoryId) === 11}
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
						{#if lighting}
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
							{#if !bill.powerMeterId && !split}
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
						{#if system.source === 'hybrid' && bill.role === 'fuel'}
							<Field label="Wärmeerzeuger zum Beleg">
								<select bind:value={bill.generatorId} required>
									<option value="">Bitte wählen</option>
									{#each system.generators ?? [] as g (g)}<option value={g.id}>{g.name}</option
										>{/each}
								</select>
							</Field>
						{/if}
						{#if item && split}
							{@const meters = supplyMeters(input, item, system, bill)}
							{@const phases = billPhases(item, systems)}
							<div class="form-wide">
								<strong>Rechnung nach Ablesung aufteilen</strong>
								<p class="small muted">
									Die Rechnung gilt über den Anlagenzeitraum hinaus. Ordne sie nur einmal zu. Am
									Wechseltermin zählt derselbe Stand für beide Kessel.
								</p>
							</div>
							{#if !lighting && (meters.length || split.meterId)}
								<Field label="Hauszähler für die Rechnung">
									<select bind:value={split.meterId}>
										<option value="">Zählerstände selbst eintragen</option>
										{#each meters as meter, j (meter.id)}
											<option value={meter.id}
												>{meter.serialNumber || 'Hauszähler ' + (j + 1)} · {meter.unit}</option
											>
										{/each}
									</select>
								</Field>
							{/if}
							{#if !(lighting ? bill.powerMeterId : split.meterId)}
								{#if !lighting && bill.role !== 'power'}
									<Field label="Einheit der Zählerstände">
										<select bind:value={split.unit}><option>kWh</option><option>m³</option></select>
									</Field>
								{/if}
								{#each readingDates(item, phases) as day (day)}
									{@const label =
										day === item.periodStart
											? 'Anfangsstand'
											: day === item.periodEnd
												? 'Endstand'
												: 'Zwischenablesung'}
									<Field label={label + ' am ' + formatDate(day)}>
										<input inputmode="decimal" bind:value={split.readings[day]} required />
									</Field>
								{/each}
							{/if}
							{#if !lighting}
								{#if bill.role === 'fuel' && !item.fuelKwh && (meters.find((m) => m.id === split.meterId)?.unit ?? split.unit).toLowerCase() !== 'kwh'}
									<Field
										label="Energie laut Rechnung (kWh)"
										note="Bei Warmwasser einmal für die ganze Rechnung angeben. Die Verteilung erfolgt anhand der gemessenen Kubikmeter."
									>
										<input inputmode="decimal" bind:value={split.energyKwh} />
									</Field>
								{/if}
								<Field
									label="Enthaltener Grundpreis (€)"
									note="Optional. Verteile den Grundpreis nach Tagen und den Rest nach Verbrauch."
								>
									<input inputmode="decimal" bind:value={split.fixed} />
								</Field>
							{/if}
						{/if}
						{#if isDelivery(system, bill)}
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
					{:else if !system.bills.length && !shared.length}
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
					{#if system.method !== 'none' && system.source === 'hybrid'}
						<div class="form-wide">
							<Field
								label="Technische Grundlage der Aufteilung"
								note="Begründe anhand des Messkonzepts, weshalb der Warmwasseranteil an der gemeinsam abgegebenen Wärme hier geeignet ist. Die Angabe erscheint im Mieter-PDF."
							>
								<textarea bind:value={system.hybridBasis} maxlength="300" required></textarea>
							</Field>
						</div>
					{:else if system.method !== 'none' && !stock}
						<Field
							label={system.source === 'pump' || system.source === 'district'
								? 'Abgegebene Wärme (kWh)'
								: 'Gesamtverbrauch (kWh)'}
							note={system.source === 'pump'
								? 'Gib die erzeugte Wärme der Pumpe an.'
								: 'Leer lassen, wenn die Belege kWh enthalten. Sonst nur den Verbrauch dieses Anlagenzeitraums eintragen.'}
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
									: 'Nur wenn weder Wärme noch Volumen messbar sind. Die 32 kWh je m² versorgter Fläche und Jahr werden für Teilzeiträume tageweise berechnet.'}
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
