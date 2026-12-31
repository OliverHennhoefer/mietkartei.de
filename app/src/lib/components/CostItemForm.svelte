<script lang="ts">
	import AssociationKeyFields from './AssociationKeyFields.svelte';
	import PreviousCostItems from './PreviousCostItems.svelte';
	import Field from './Field.svelte';
	import FormSection from './FormSection.svelte';
	import { enhance } from '$app/forms';
	import { today } from '../dates';
	import { associationFields, effectiveKeys, type PropertyKey } from '../domain/association-keys';
	import { behgHint, co2KgFromKwh } from '../domain/co2';
	import {
		defaultCostPeriod,
		defaultTaxRelief,
		repeatDescription,
		yearOf
	} from '../domain/operating-costs';
	import { parseDecimal } from '../format';
	import type { FieldErrors } from '../forms/fields';
	import type { CostItemForm } from '../forms/operating-costs';
	import { fuelLabels, taxReliefLabels, taxReliefParagraphs } from '../labels';
	import { formatCentsPlain } from '../money';
	import type { Fuel, PropertyKind, TaxReliefKind } from '../server/db/schema';
	import type { PreviousCostItem, CostItemSummary } from '../server/operating-costs/cost-items';

	// The one form of a Beleg, for creating (/belege/neu) and editing (/belege/[id]). The key and
	// circle selects start on the category's defaults. When creating, the property, category
	// and period start also determine which receipts can be copied from the preceding year.

	// The fuel list comes from the labels: schema.ts is server-only code.
	const fuels = Object.keys(fuelLabels) as Fuel[];
	const taxReliefKinds = Object.keys(taxReliefLabels) as TaxReliefKind[];

	let {
		action,
		properties,
		categories,
		keys,
		circles,
		item,
		history,
		associationKeys,
		prefill,
		errors,
		values,
		withNext = false,
		withPayment = false,
		paymentHint,
		paidOnError
	}: {
		action: string;
		properties: {
			id: string;
			name: string;
			kind?: PropertyKind;
			associationManager?: string | null;
			ownershipShare?: number | null;
			ownershipShareTotal?: number | null;
		}[];
		categories: {
			id: string;
			name: string;
			betrkvItem: number | null;
			allocable: boolean;
			allocationKeyId: string | null;
			billingCircleId: string | null;
		}[];
		keys: { id: string; name: string; propertyId: string | null; kind?: string }[];
		circles: { id: string; name: string; propertyId: string }[];
		item?: CostItemSummary;
		history?: { descriptions: string[]; suppliers: string[] };
		associationKeys: PropertyKey[];
		prefill?: {
			propertyId?: string;
			periodStart?: string;
			periodEnd?: string;
			categoryId?: string;
			description?: string;
			supplier?: string;
			amount?: number;
			allocable?: boolean;
			insurancePolicyId?: string;
		};
		errors?: FieldErrors<CostItemForm>;
		values?: Record<string, string>;
		/** Show "Speichern und nächsten Beleg" (creating only). */
		withNext?: boolean;
		/** Show „Bezahlt am“, which records the payment with the Beleg (creating only). */
		withPayment?: boolean;
		/** Below „Bezahlt am“, e.g. when a bank account is imported. */
		paymentHint?: string;
		paidOnError?: string;
	} = $props();

	const value = (name: string, fallback: string) => values?.[name] ?? fallback;
	// Without a year from the list, the period is last year's: most receipts entered now, such as
	// an annual bill, belong to the statement of the year before. The hint says so.
	const period = defaultCostPeriod(null, today());
	const periodDefaulted = $derived(!values && !item && !prefill?.periodStart);

	// The selects start from the typed values, the item or the prefill, then follow the user.
	// svelte-ignore state_referenced_locally
	let propertyId = $state(
		values?.propertyId ?? item?.propertyId ?? prefill?.propertyId ?? properties[0]?.id ?? ''
	);
	// svelte-ignore state_referenced_locally
	let categoryId = $state(
		values?.categoryId ?? item?.categoryId ?? prefill?.categoryId ?? categories[0]?.id ?? ''
	);
	// svelte-ignore state_referenced_locally
	let allocable = $state(
		values
			? values.allocable === 'on'
			: (item?.allocable ??
					prefill?.allocable ??
					categories.find((category) => category.id === categoryId)?.allocable ??
					true)
	);

	const propertyKeys = $derived(
		keys.filter((key) => key.propertyId === null || key.propertyId === propertyId)
	);
	const propertyCircles = $derived(circles.filter((circle) => circle.propertyId === propertyId));
	const property = $derived(properties.find((candidate) => candidate.id === propertyId));
	/** The WEG figures show for an Eigentumswohnung, and for an item that already has them. */
	const condominium = $derived(
		property?.kind === 'condominium' || (item?.associationTotal ?? null) !== null
	);

	/** The key the category gives a Beleg of the chosen property; '' when it has none for it. */
	const defaultKey = $derived.by(() => {
		const key = categories.find((candidate) => candidate.id === categoryId)?.allocationKeyId;
		return propertyKeys.some((candidate) => candidate.id === key) ? key! : '';
	});
	/** The key select follows the category and property until the user picks one. */
	// svelte-ignore state_referenced_locally
	let keyPicked = $state(Boolean(values?.allocationKeyId) || item !== undefined);
	// svelte-ignore state_referenced_locally
	let keyChoice = $state(values?.allocationKeyId ?? item?.allocationKeyId ?? defaultKey);
	$effect(() => {
		// A key of another property cannot stay chosen.
		if (keyChoice && !propertyKeys.some((key) => key.id === keyChoice)) {
			keyChoice = defaultKey;
		} else if (!keyPicked) {
			keyChoice = defaultKey;
		}
	});

	/** The circle the category gives a Beleg of the chosen property; '' for all units. */
	const defaultCircle = $derived.by(() => {
		const circle = categories.find((candidate) => candidate.id === categoryId)?.billingCircleId;
		return propertyCircles.some((candidate) => candidate.id === circle) ? circle! : '';
	});
	/** The circle select follows the category and property until the user picks one. */
	// svelte-ignore state_referenced_locally
	let circlePicked = $state(values?.billingCircleId !== undefined || item !== undefined);
	// svelte-ignore state_referenced_locally
	let circleChoice = $state(
		values?.billingCircleId ?? (item ? (item.billingCircleId ?? '') : defaultCircle)
	);
	$effect(() => {
		// A circle of another property cannot stay chosen.
		if (circleChoice && !propertyCircles.some((circle) => circle.id === circleChoice)) {
			circleChoice = defaultCircle;
		} else if (!circlePicked) {
			circleChoice = defaultCircle;
		}
	});

	/** The § 35a kind the category suggests; '' for none. */
	const defaultRelief = $derived(
		defaultTaxRelief(
			categories.find((candidate) => candidate.id === categoryId)?.betrkvItem ?? null
		) ?? ''
	);
	/** The kind select follows the category until the user picks one or the item has one. */
	// svelte-ignore state_referenced_locally
	let reliefPicked = $state(values?.taxRelief !== undefined || Boolean(item?.taxRelief));
	// svelte-ignore state_referenced_locally
	let reliefChoice = $state<string>(values?.taxRelief ?? item?.taxRelief ?? defaultRelief);
	$effect(() => {
		if (!reliefPicked) reliefChoice = defaultRelief;
	});

	/** The allocable checkbox follows the category until the user ticks it. */
	function categoryChanged() {
		const category = categories.find((candidate) => candidate.id === categoryId);
		if (category) allocable = category.allocable;
	}

	let formElement = $state<HTMLFormElement>();

	// svelte-ignore state_referenced_locally
	let periodStart = $state(
		value('periodStart', item?.periodStart ?? prefill?.periodStart ?? period.periodStart)
	);
	const year = $derived(yearOf(periodStart));
	const choices = $derived(effectiveKeys(associationKeys, property ?? { id: '' }, year));

	function initialFields() {
		const fields = associationFields(item, choices.get('mea'));
		for (const name of Object.keys(fields) as (keyof typeof fields)[]) {
			fields[name] = value(name, fields[name]);
		}
		return fields;
	}
	let fields = $state(initialFields());
	// A new receipt's MEA follows the period until the first manual choice. Copied and saved
	// receipts must keep their actual numbers even when the owner edits the period afterwards.
	// svelte-ignore state_referenced_locally
	let followsMea = $state(!item && !values);
	$effect(() => {
		if (!followsMea || !year) return;
		const defaults = associationFields(undefined, choices.get('mea'));
		fields.associationKey = defaults.associationKey;
		fields.associationKeyShare = defaults.associationKeyShare;
		fields.associationKeyTotal = defaults.associationKeyTotal;
	});

	function changeProperty() {
		fields = associationFields();
		followsMea = true;
	}

	function copyPrevious(previous: PreviousCostItem) {
		if (!formElement) return;
		const setField = (name: string, value: string) => {
			const field = formElement?.elements.namedItem(name);
			if (field instanceof HTMLInputElement) field.value = value;
		};
		setField('description', repeatDescription(previous.description, previous.periodStart, year));
		setField('supplier', previous.supplier ?? '');
		setField('amount', formatCentsPlain(previous.amount));
		setField('laborCost', '');
		followsMea = false;
		fields = associationFields(previous);
		keyChoice = previous.allocationKeyId;
		keyPicked = true;
		circleChoice = previous.billingCircleId ?? '';
		circlePicked = true;
		reliefChoice = previous.taxRelief ?? '';
		reliefPicked = true;
		readFuelFields(formElement);
	}

	const fuelChoice = $derived(value('fuel', item?.fuel ?? ''));

	/** The fields the BEHG hint reads, as typed; null until the user types after a submit. */
	let typed = $state<Record<string, string> | null>(null);
	$effect(() => {
		void values;
		typed = null;
	});

	function readFuelFields(element: HTMLFormElement) {
		const entries = new FormData(element);
		typed = Object.fromEntries(
			['periodEnd', 'fuel', 'fuelKwh', 'co2Kg', 'amount'].map((name) => [
				name,
				String(entries.get(name) ?? '')
			])
		);
	}

	/**
	 * What the emissions cost at the BEHG price, for a bill within one calendar year; a period
	 * across the turn of the year would mix two prices.
	 */
	const costHint = $derived.by(() => {
		const end =
			typed?.periodEnd ??
			value('periodEnd', item?.periodEnd ?? prefill?.periodEnd ?? period.periodEnd);
		const year = periodStart.slice(0, 4);
		if (!/^\d{4}$/.test(year) || end.slice(0, 4) !== year) return null;
		const fuel = typed?.fuel ?? fuelChoice;
		const kg =
			parseDecimal(typed?.co2Kg ?? value('co2Kg', item?.co2Kg?.toString() ?? '')) ??
			co2KgFromKwh(
				fuel,
				parseDecimal(typed?.fuelKwh ?? value('fuelKwh', item?.fuelKwh?.toString() ?? ''))
			);
		return kg === null ? null : behgHint(Number(year), kg);
	});
</script>

<form
	method="POST"
	{action}
	class="card"
	enctype="multipart/form-data"
	bind:this={formElement}
	use:enhance
	oninput={(event) => readFuelFields(event.currentTarget)}
>
	{#if prefill?.insurancePolicyId}
		<input type="hidden" name="insurancePolicyId" value={prefill.insurancePolicyId} />
	{/if}
	<FormSection
		title="Kostenart"
		description="Wofür die Kosten anfallen und wie sie auf die Einheiten verteilt werden."
	>
		<Field label="Objekt" error={errors?.propertyId}>
			<select
				name="propertyId"
				bind:value={propertyId}
				onchange={changeProperty}
				aria-invalid={errors?.propertyId ? 'true' : undefined}
				required
			>
				{#each properties as property (property.id)}
					<option value={property.id}>{property.name}</option>
				{/each}
			</select>
		</Field>
		<Field label="Kostenart" error={errors?.categoryId}>
			<select
				name="categoryId"
				bind:value={categoryId}
				onchange={categoryChanged}
				aria-invalid={errors?.categoryId ? 'true' : undefined}
				required
			>
				{#each categories as category (category.id)}
					<option value={category.id}>
						{category.betrkvItem ? `${category.betrkvItem} ` : ''}{category.name}
					</option>
				{/each}
			</select>
		</Field>

		{#if !item && history?.descriptions.length}
			<PreviousCostItems {propertyId} {categoryId} {year} copy={copyPrevious} />
		{/if}
		<Field
			label="Umlageschlüssel"
			error={errors?.allocationKeyId}
			note={categories.find((category) => category.id === categoryId)?.betrkvItem === 6
				? 'Bei eigener Anlage wähle den Heizschlüssel. Warmwasser teilst du im Abrechnungsentwurf unter „Heizkosten“ ab. Für Messdienstabrechnungen wähle „Beträge je Einheit“.'
				: undefined}
		>
			<select
				name="allocationKeyId"
				bind:value={keyChoice}
				onchange={() => (keyPicked = true)}
				aria-invalid={errors?.allocationKeyId ? 'true' : undefined}
				required
			>
				{#if keyChoice === ''}
					<option value="" disabled>– bitte wählen –</option>
				{/if}
				{#each propertyKeys as key (key.id)}
					<option value={key.id}>{key.name}{defaultKey === key.id ? ' (Vorgabe)' : ''}</option>
				{/each}
			</select>
		</Field>
		{#if propertyCircles.length > 0}
			<Field
				label="Abrechnungskreis"
				error={errors?.billingCircleId}
				hint="Welche Einheiten sich diesen Beleg teilen. Ohne Abrechnungskreis zahlen alle Einheiten des Objekts mit. „Vorgabe“ ist die Einstellung der Kostenart."
			>
				<select
					name="billingCircleId"
					bind:value={circleChoice}
					onchange={() => (circlePicked = true)}
					aria-invalid={errors?.billingCircleId ? 'true' : undefined}
				>
					<option value="">
						Alle Einheiten des Objekts{defaultCircle === '' ? ' (Vorgabe)' : ''}
					</option>
					{#each propertyCircles as circle (circle.id)}
						<option value={circle.id}>
							{circle.name}{defaultCircle === circle.id ? ' (Vorgabe)' : ''}
						</option>
					{/each}
				</select>
			</Field>
		{:else}
			<!-- Without circles every Beleg of the property goes to all its units. -->
			<input type="hidden" name="billingCircleId" value="" />
		{/if}
	</FormSection>

	<FormSection
		title="Rechnung"
		description="Die Angaben, wie sie auf der Rechnung oder dem Bescheid stehen."
	>
		<div class="form-wide">
			<Field label="Beschreibung" error={errors?.description}>
				<input
					name="description"
					defaultValue={value('description', item?.description ?? prefill?.description ?? '')}
					list={history?.descriptions.length ? 'cost-item-descriptions' : undefined}
					autocomplete="off"
					placeholder="z. B. Grundsteuer 2025"
					aria-invalid={errors?.description ? 'true' : undefined}
					required
				/>
			</Field>
		</div>
		<Field label="Lieferant (optional)" error={errors?.supplier}>
			<input
				name="supplier"
				defaultValue={value('supplier', item?.supplier ?? prefill?.supplier ?? '')}
				list={history?.suppliers.length ? 'cost-item-suppliers' : undefined}
				autocomplete="off"
				aria-invalid={errors?.supplier ? 'true' : undefined}
			/>
		</Field>
		<Field label="Rechnungsdatum" error={errors?.invoiceDate}>
			<input
				type="date"
				name="invoiceDate"
				defaultValue={value('invoiceDate', item?.invoiceDate ?? today())}
				aria-invalid={errors?.invoiceDate ? 'true' : undefined}
			/>
		</Field>
		<Field label="Betrag in €" error={errors?.amount}>
			<input
				name="amount"
				inputmode="decimal"
				defaultValue={value(
					'amount',
					item
						? formatCentsPlain(item.amount)
						: prefill?.amount !== undefined
							? formatCentsPlain(prefill.amount)
							: ''
				)}
				aria-invalid={errors?.amount ? 'true' : undefined}
				required
			/>
		</Field>
		{#if withPayment}
			<Field
				label="Bezahlt am (optional)"
				error={paidOnError}
				hint={paymentHint ??
					'Erfasst die Zahlung des ganzen Betrags gleich mit, für die Anlage V. Leer lassen bei Abschlägen oder wenn noch nicht bezahlt.'}
			>
				<input
					type="date"
					name="paidOn"
					defaultValue={value('paidOn', '')}
					aria-invalid={paidOnError ? 'true' : undefined}
				/>
			</Field>
		{/if}
		<label class="inline">
			<input type="checkbox" name="allocable" bind:checked={allocable} />
			umlagefähig
		</label>
	</FormSection>

	<FormSection
		title="Steuerermäßigung der Mieter (§ 35a EStG)"
		description="Bei Rechnungen von Dienstleistern und Handwerkern, etwa Gartenpflege, Treppenhausreinigung, Hauswart, Winterdienst oder Wartung: die Arbeits-, Fahrt- und Maschinenkosten, wie sie auf der Rechnung stehen, mit Umsatzsteuer und ohne Material. Die Abrechnung bescheinigt jedem Wohnungsmieter seinen Anteil daran für die Steuererklärung."
	>
		<Field label="Art der Leistung" error={errors?.taxRelief}>
			<select
				name="taxRelief"
				bind:value={reliefChoice}
				onchange={() => (reliefPicked = true)}
				aria-invalid={errors?.taxRelief ? 'true' : undefined}
			>
				<option value="">keine{defaultRelief === '' ? ' (Vorgabe)' : ''}</option>
				{#each taxReliefKinds as kind (kind)}
					<option value={kind}>
						{taxReliefLabels[kind]}, {taxReliefParagraphs[kind]}{defaultRelief === kind
							? ' (Vorgabe)'
							: ''}
					</option>
				{/each}
			</select>
		</Field>
		{#if reliefChoice !== ''}
			<Field
				label="Davon Arbeitskosten in €"
				error={errors?.laborCost}
				hint="Leer lassen, wenn die Rechnung keine Arbeitskosten ausweist; dann bescheinigt die Abrechnung für diesen Beleg nichts."
			>
				<input
					name="laborCost"
					inputmode="decimal"
					defaultValue={value(
						'laborCost',
						item?.laborCost != null ? formatCentsPlain(item.laborCost) : ''
					)}
					aria-invalid={errors?.laborCost ? 'true' : undefined}
				/>
			</Field>
		{/if}
	</FormSection>

	<FormSection
		title="Zeitraum"
		description="Für welchen Zeitraum die Kosten gelten; die Abrechnung verteilt sie anteilig auf die Monate."
	>
		<Field
			label="Zeitraum von"
			error={errors?.periodStart}
			note={periodDefaulted
				? 'Vorbelegt mit dem Vorjahr, für die Abrechnung des letzten Jahres.'
				: undefined}
		>
			<input
				type="date"
				name="periodStart"
				bind:value={periodStart}
				aria-invalid={errors?.periodStart ? 'true' : undefined}
				required
			/>
		</Field>
		<Field label="Zeitraum bis" error={errors?.periodEnd}>
			<input
				type="date"
				name="periodEnd"
				defaultValue={value('periodEnd', item?.periodEnd ?? prefill?.periodEnd ?? period.periodEnd)}
				aria-invalid={errors?.periodEnd ? 'true' : undefined}
				required
			/>
		</Field>
	</FormSection>

	{#if condominium}
		<FormSection
			title="Aus der Hausgeldabrechnung (WEG)"
			description="Die Gesamtkosten der WEG und der Schlüssel, mit dem der Verwalter sie verteilt hat. Als Betrag oben trägst du den Anteil der Wohnung laut Hausgeldabrechnung ein. Die Abrechnung an den Mieter zeigt dann alle drei Werte, damit er den Anteil nachrechnen kann."
		>
			<AssociationKeyFields
				bind:fields
				{choices}
				{errors}
				changed={() => (followsMea = false)}
				amount={typed?.amount ?? value('amount', item ? formatCentsPlain(item.amount) : '')}
			/>
		</FormSection>
	{/if}

	<FormSection
		title="Brennstoffrechnung"
		description="Für die CO₂-Kostenaufteilung, nur bei der Rechnung des Energieversorgers einer Zentralheizung: kWh, CO₂-Menge und CO₂-Kosten, wie sie auf der Rechnung stehen. Bei Erdgas, Heizöl und Flüssiggas kannst du die CO₂-Menge leer lassen; sie wird aus den kWh berechnet."
	>
		<Field label="Brennstoff" error={errors?.fuel}>
			<select name="fuel" aria-invalid={errors?.fuel ? 'true' : undefined}>
				<option value="" selected={fuelChoice === ''}>keiner</option>
				{#each fuels as candidate (candidate)}
					<option value={candidate} selected={fuelChoice === candidate}
						>{fuelLabels[candidate]}</option
					>
				{/each}
			</select>
		</Field>
		<Field label="Energiemenge in kWh" error={errors?.fuelKwh}>
			<input
				name="fuelKwh"
				inputmode="decimal"
				defaultValue={value('fuelKwh', item?.fuelKwh?.toString() ?? '')}
				aria-invalid={errors?.fuelKwh ? 'true' : undefined}
			/>
		</Field>
		<Field label="CO₂-Menge in kg" error={errors?.co2Kg}>
			<input
				name="co2Kg"
				inputmode="decimal"
				defaultValue={value('co2Kg', item?.co2Kg?.toString() ?? '')}
				aria-invalid={errors?.co2Kg ? 'true' : undefined}
			/>
		</Field>
		<Field label="CO₂-Kosten in €" error={errors?.co2Cost} note={costHint ?? undefined}>
			<input
				name="co2Cost"
				inputmode="decimal"
				defaultValue={value('co2Cost', item?.co2Cost ? formatCentsPlain(item.co2Cost) : '')}
				aria-invalid={errors?.co2Cost ? 'true' : undefined}
			/>
		</Field>
		{#if propertyKeys.some((k) => k.id === keyChoice && k.kind === 'direct')}
			<label class="form-wide"
				><input
					type="checkbox"
					name="co2AlreadyDeducted"
					checked={values ? values.co2AlreadyDeducted === 'on' : item?.co2AlreadyDeducted}
				/> Der Messdienst hat den CO₂-Vermieteranteil bereits vom Belegbetrag und den Einzelbeträgen abgezogen.</label
			>
		{/if}
	</FormSection>

	<FormSection title="Datei">
		<div class="form-wide">
			<Field label="Beleg als Datei (optional)" error={errors?.receipt} note="Höchstens 10 MB.">
				<input type="file" name="receipt" aria-invalid={errors?.receipt ? 'true' : undefined} />
			</Field>
		</div>
	</FormSection>

	{#if history}
		<datalist id="cost-item-descriptions">
			{#each history.descriptions as text (text)}<option value={text}></option>{/each}
		</datalist>
		<datalist id="cost-item-suppliers">
			{#each history.suppliers as text (text)}<option value={text}></option>{/each}
		</datalist>
	{/if}

	<div class="form-actions">
		<button type="submit">Speichern</button>
		{#if withNext}
			<button type="submit" name="next" value="1" class="secondary"
				>Speichern und nächsten Beleg</button
			>
		{/if}
	</div>
</form>
