<script lang="ts">
	import Field from './Field.svelte';
	import FormSection from './FormSection.svelte';
	import { formatDate } from '../dates';
	import { cappingPercents, type CappingPercent } from '../domain/comparative-rent';
	import { formatShareOf, parseDecimal } from '../format';
	import {
		buildingUseLabels,
		cappingPercentLabels,
		propertyKindLabels,
		stateLabels
	} from '../labels';
	import type { CappingOrdinanceMatch } from '../server/municipalities';
	import type { BuildingUse, PropertyKind } from '../server/db/schema';
	import type { GermanState } from '../working-days';

	// The fields of the property form, shared by /objekte/neu and /objekte/[id]/bearbeiten.
	// `values` are the strings a failed submit sent back, `property` the saved row when editing;
	// fields use defaultValue, not value, so hydration keeps anything typed before it.
	let {
		values,
		errors,
		property,
		capping: initialCapping = null
	}: {
		values?: Record<string, string>;
		errors?: Partial<Record<string, string>>;
		property?: {
			name: string;
			street: string;
			postalCode: string;
			city: string;
			kind: PropertyKind;
			associationManager: string | null;
			ownershipShare: number | null;
			ownershipShareTotal: number | null;
			buildingUse: BuildingUse;
			state: GermanState | null;
			cappingPercent: CappingPercent;
			vacancyPersons: number;
			acquisitionDate: string | null;
			notes: string | null;
		};
		capping?: CappingOrdinanceMatch | null;
	} = $props();

	const buildingUses = Object.entries(buildingUseLabels) as [BuildingUse, string][];
	const kinds = Object.entries(propertyKindLabels) as [PropertyKind, string][];
	const states = Object.entries(stateLabels) as [GermanState, string][];

	function initial(name: string, saved: string | number | null | undefined): string {
		if (values && name in values) return values[name];
		return saved === null || saved === undefined ? '' : String(saved);
	}

	/** A decimal as typed in Germany, e.g. 85,5. */
	function decimal(saved: number | null | undefined): string | null {
		return saved === null || saved === undefined ? null : String(saved).replace('.', ',');
	}

	// The WEG fields show while the kind is "Eigentumswohnung in einer WEG".
	// svelte-ignore state_referenced_locally
	let kind = $state(initial('kind', property?.kind ?? 'building'));

	// The MEA as typed, for the share of the WEG shown under the fields.
	// svelte-ignore state_referenced_locally
	let share = $state(initial('ownershipShare', decimal(property?.ownershipShare)));
	// svelte-ignore state_referenced_locally
	let shareTotal = $state(initial('ownershipShareTotal', decimal(property?.ownershipShareTotal)));
	const percentage = $derived.by(() => {
		const part = parseDecimal(share);
		const whole = parseDecimal(shareTotal);
		if (part === null || whole === null || part <= 0 || part > whole) return undefined;
		return `Ergibt einen Miteigentumsanteil von ${formatShareOf(part, whole)}.`;
	});

	// Address inputs tracked for live Kappungsgrenzenverordnung lookup.
	// svelte-ignore state_referenced_locally
	let postalCode = $state(initial('postalCode', property?.postalCode));
	// svelte-ignore state_referenced_locally
	let city = $state(initial('city', property?.city));
	// svelte-ignore state_referenced_locally
	let stateCode = $state(initial('state', property?.state));
	// svelte-ignore state_referenced_locally
	let selectedCap = $state(initial('cappingPercent', property?.cappingPercent ?? 20));
	// svelte-ignore state_referenced_locally
	let detectedCapping = $state<CappingOrdinanceMatch | null>(initialCapping);

	const initialAddressKey = `${initial('postalCode', property?.postalCode).trim()}|${initial('city', property?.city).trim()}|${initial('state', property?.state).trim()}`;
	let lastLookedUpKey = initialAddressKey;

	$effect(() => {
		const plz = postalCode.trim();
		const ort = city.trim();
		const land = stateCode.trim();
		const key = `${plz}|${ort}|${land}`;
		if (key === lastLookedUpKey) return;
		if (!/^\d{5}$/.test(plz) || !ort) {
			lastLookedUpKey = key;
			detectedCapping = null;
			return;
		}
		const controller = new AbortController();
		const timer = setTimeout(async () => {
			try {
				const query =
					`plz=${encodeURIComponent(plz)}&ort=${encodeURIComponent(ort)}` +
					(land ? `&land=${encodeURIComponent(land)}` : '');
				const response = await fetch(`/objekte/kappungsgrenze?${query}`, {
					signal: controller.signal
				});
				if (!response.ok) return;
				const body = (await response.json()) as { capping: CappingOrdinanceMatch | null };
				lastLookedUpKey = key;
				detectedCapping = body.capping;
			} catch {
				// Ignore aborted or transient lookup failures; the form remains usable manually.
			}
		}, 250);
		return () => {
			clearTimeout(timer);
			controller.abort();
		};
	});

	const cappingNote = $derived.by(() => {
		if (!detectedCapping || !detectedCapping.byName || detectedCapping.percent !== 15) {
			return undefined;
		}
		const validText = detectedCapping.validUntil
			? ` (gültig bis ${formatDate(detectedCapping.validUntil)})`
			: '';
		const mismatch =
			selectedCap !== '15' ? ' Aktuell sind 20 % ausgewählt – prüfe, ob 15 % gelten.' : '';
		return `Hinweis: Für ${detectedCapping.municipalityName} gilt laut ${detectedCapping.ordinance}${validText} eine abgesenkte Kappungsgrenze von 15 %.${mismatch} ${detectedCapping.disclaimer}`;
	});
</script>

<FormSection title="Objekt" description="Art und Name, wie sie in Listen und Schreiben erscheinen.">
	<Field
		label="Objektart"
		error={errors?.kind}
		hint="Bei einer Eigentumswohnung kommen die Kosten aus der Hausgeldabrechnung des Verwalters."
	>
		<select name="kind" bind:value={kind} aria-invalid={errors?.kind ? 'true' : undefined}>
			{#each kinds as [value, label] (value)}
				<option {value}>{label}</option>
			{/each}
		</select>
	</Field>
	<Field label="Bezeichnung" error={errors?.name}>
		<input
			name="name"
			defaultValue={initial('name', property?.name)}
			placeholder="z. B. Mehrfamilienhaus Lindenstraße"
			aria-invalid={errors?.name ? 'true' : undefined}
			required
		/>
	</Field>
</FormSection>

<FormSection
	title="Adresse"
	description="Das Bundesland bestimmt die Feiertage bei Fälligkeiten und Fristen, die Kappungsgrenze den Spielraum bei Mieterhöhungen."
>
	<div class="form-wide">
		<Field label="Straße und Hausnummer" error={errors?.street}>
			<input
				name="street"
				defaultValue={initial('street', property?.street)}
				autocomplete="street-address"
				aria-invalid={errors?.street ? 'true' : undefined}
				required
			/>
		</Field>
	</div>
	<Field label="Postleitzahl" error={errors?.postalCode}>
		<input
			name="postalCode"
			defaultValue={postalCode}
			oninput={(event) => (postalCode = event.currentTarget.value)}
			inputmode="numeric"
			autocomplete="postal-code"
			aria-invalid={errors?.postalCode ? 'true' : undefined}
			required
		/>
	</Field>
	<Field label="Ort" error={errors?.city}>
		<input
			name="city"
			defaultValue={city}
			oninput={(event) => (city = event.currentTarget.value)}
			autocomplete="address-level2"
			aria-invalid={errors?.city ? 'true' : undefined}
			required
		/>
	</Field>
	<Field
		label="Bundesland"
		error={errors?.state}
		hint="Für die Feiertage bei Fälligkeiten und Fristen. Ohne Angabe zählen nur die bundesweiten."
	>
		<select
			name="state"
			onchange={(event) => (stateCode = event.currentTarget.value)}
			aria-invalid={errors?.state ? 'true' : undefined}
		>
			<option value="" selected={stateCode === ''}>nicht angegeben</option>
			{#each states as [value, label] (value)}
				<option {value} selected={stateCode === value}>{label}</option>
			{/each}
		</select>
	</Field>
	<Field
		label="Kappungsgrenze"
		error={errors?.cappingPercent}
		hint="Wähle 15 %, wenn für die Adresse eine abgesenkte Kappungsgrenze gilt (§ 558 Abs. 3 BGB). Die Auswahl gilt für Prognose und Fristen und ist bei neuen Erhöhungsverlangen voreingestellt."
		note={cappingNote}
	>
		<select
			name="cappingPercent"
			onchange={(event) => (selectedCap = event.currentTarget.value)}
			aria-invalid={errors?.cappingPercent ? 'true' : undefined}
		>
			{#each cappingPercents as percent (percent)}
				<option value={String(percent)} selected={selectedCap === String(percent)}
					>{cappingPercentLabels[percent]}</option
				>
			{/each}
		</select>
	</Field>
</FormSection>

{#if kind === 'condominium'}
	<FormSection
		title="Wohnungseigentümergemeinschaft"
		description="Den Miteigentumsanteil (MEA) findest du in der Teilungserklärung oder auf der Hausgeldabrechnung, meist als Bruch wie „85/1.000“. Die erste Zahl ist der Anteil dieser Wohnung, die zweite die Summe der Anteile aller Wohnungen der WEG. In diesem Verhältnis verteilt der Verwalter die Kosten der WEG."
	>
		<Field label="Verwalter" error={errors?.associationManager} hint="Der Verwalter der WEG.">
			<input
				name="associationManager"
				defaultValue={initial('associationManager', property?.associationManager)}
				aria-invalid={errors?.associationManager ? 'true' : undefined}
			/>
		</Field>
		<Field
			label="MEA dieser Wohnung"
			error={errors?.ownershipShare}
			hint="Die erste Zahl des Bruchs, bei 85/1.000 also 85."
		>
			<input
				name="ownershipShare"
				inputmode="decimal"
				placeholder="z. B. 85"
				defaultValue={share}
				oninput={(event) => (share = event.currentTarget.value)}
				aria-invalid={errors?.ownershipShare ? 'true' : undefined}
			/>
		</Field>
		<Field
			label="MEA der ganzen WEG"
			error={errors?.ownershipShareTotal}
			hint="Die zweite Zahl des Bruchs: alle Anteile der WEG zusammen, meist 1000 oder 10000 (ohne Punkt eingeben)."
			note={percentage}
		>
			<input
				name="ownershipShareTotal"
				inputmode="decimal"
				placeholder="z. B. 1000"
				defaultValue={shareTotal}
				oninput={(event) => (shareTotal = event.currentTarget.value)}
				aria-invalid={errors?.ownershipShareTotal ? 'true' : undefined}
			/>
		</Field>
	</FormSection>
{/if}

<FormSection
	title="Bestand"
	description="Ab wann das Objekt dir gehört. Davor zählt in der Auswertung kein Leerstand."
>
	<Field
		label="Kaufdatum"
		error={errors?.acquisitionDate}
		hint="Übergang von Nutzen und Lasten laut Kaufvertrag. Ohne Angabe zählt der Leerstand ab dem Anlegen der Einheit oder dem ersten Mietvertrag. Auch Beginn der AfA."
	>
		<input
			type="date"
			name="acquisitionDate"
			defaultValue={initial('acquisitionDate', property?.acquisitionDate)}
			aria-invalid={errors?.acquisitionDate ? 'true' : undefined}
		/>
	</Field>
</FormSection>

<FormSection title="Abrechnung" description="Angaben für die Betriebskostenabrechnung.">
	<Field label="Gebäudeart" error={errors?.buildingUse} hint="Für die CO₂-Kostenaufteilung.">
		<select name="buildingUse" aria-invalid={errors?.buildingUse ? 'true' : undefined}>
			{#each buildingUses as [value, label] (value)}
				<option
					{value}
					selected={initial('buildingUse', property?.buildingUse ?? 'residential') === value}
				>
					{label}
				</option>
			{/each}
		</select>
	</Field>
	{#if kind === 'condominium'}
		<!-- A single flat has no other tenants a vacancy could shift costs to: the count stays as is. -->
		<input
			type="hidden"
			name="vacancyPersons"
			value={initial('vacancyPersons', property?.vacancyPersons ?? 1)}
		/>
	{:else}
		<Field
			label="Personen bei Leerstand"
			error={errors?.vacancyPersons}
			hint="Nur für Kosten, die nach Personen verteilt werden, z. B. Müll oder Wasser: Eine leerstehende Wohnung zählt mit so vielen Personen, und diesen Anteil trägst du selbst. Bei 0 würden die übrigen Mieter die leere Wohnung mitbezahlen, das Leerstandsrisiko liegt aber bei dir. Üblich ist 1."
		>
			<input
				name="vacancyPersons"
				type="number"
				min="0"
				max="10"
				step="1"
				defaultValue={initial('vacancyPersons', property?.vacancyPersons ?? 1)}
				aria-invalid={errors?.vacancyPersons ? 'true' : undefined}
			/>
		</Field>
	{/if}
</FormSection>

<FormSection title="Notizen">
	<div class="form-wide">
		<Field label="Notizen" error={errors?.notes}>
			<textarea name="notes" defaultValue={initial('notes', property?.notes)}></textarea>
		</Field>
	</div>
</FormSection>
