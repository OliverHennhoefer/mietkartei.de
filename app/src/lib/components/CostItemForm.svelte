<script lang="ts">
	import { page } from '$app/state';
	import Field from './Field.svelte';
	import FormSection from './FormSection.svelte';
	import { enhance } from '$app/forms';
	import { formatDate, today } from '../dates';
	import { behgHint, co2KgFromKwh } from '../domain/co2';
	import { defaultCostPeriod, defaultTaxRelief } from '../domain/operating-costs';
	import { formatShareOf, parseDecimal } from '../format';
	import type { FieldErrors } from '../forms/fields';
	import type { CostItemForm } from '../forms/operating-costs';
	import { fuelLabels, taxReliefLabels, taxReliefParagraphs } from '../labels';
	import { formatCents, formatCentsPlain, parseAmount, proRata } from '../money';
	import type { Fuel, PropertyKind, TaxReliefKind } from '../server/db/schema';
	import type { CostItemHistory, CostItemSummary } from '../server/operating-costs/cost-items';

	// The one form of a Beleg, for creating (/belege/neu) and editing (/belege/[id]). The key and
	// circle selects start on the category's defaults and mark them as "Vorgabe"; the circle select
	// only shows for a property with circles. Keys and circles are narrowed to the chosen property. Earlier items feed the
	// suggestions of the text fields and, when creating, the "Übernehmen" of the last item of the
	// chosen property and category.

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
		history?: CostItemHistory;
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
	/** An amount as the user types them (Einstellungen › Darstellung). */
	const amountOf = (input: string) => parseAmount(input, page.data.amountInput ?? 'comma');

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
	const lastItem = $derived(
		item
			? undefined
			: history?.last.find(
					(candidate) => candidate.propertyId === propertyId && candidate.categoryId === categoryId
				)
	);

	/** Sets a field of the form; a select only to one of its options. */
	function setField(name: string, value: string) {
		const field = formElement?.elements.namedItem(name);
		if (field instanceof HTMLSelectElement) {
			if ([...field.options].some((option) => option.value === value)) field.value = value;
		} else if (field instanceof HTMLInputElement) {
			field.value = value;
		}
	}

	/**
	 * Fills the form from the last item of the property and category: the yearly bill usually
	 * repeats with the same supplier, key and circle. A year in the description moves to the year
	 * of the period entered.
	 */
	function copyLast() {
		if (!lastItem || !formElement) return;
		const start = formElement.elements.namedItem('periodStart');
		const year = start instanceof HTMLInputElement ? start.value.slice(0, 4) : '';
		const lastYear = lastItem.periodEnd.slice(0, 4);
		setField(
			'description',
			/^\d{4}$/.test(year)
				? lastItem.description.replace(new RegExp(`\\b${lastYear}\\b`, 'g'), year)
				: lastItem.description
		);
		setField('supplier', lastItem.supplier ?? '');
		setField('amount', formatCentsPlain(lastItem.amount));
		keyChoice = lastItem.allocationKeyId;
		keyPicked = true;
		circleChoice = lastItem.billingCircleId ?? '';
		circlePicked = true;
		if (lastItem.taxRelief) {
			reliefChoice = lastItem.taxRelief;
			reliefPicked = true;
		}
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
			[
				'periodStart',
				'periodEnd',
				'fuel',
				'fuelKwh',
				'co2Kg',
				'amount',
				'associationTotal',
				'associationKeyTotal',
				'associationKeyShare',
				'agreedKey',
				'agreedKeyTotal',
				'agreedKeyShare'
			].map((name) => [name, String(entries.get(name) ?? '')])
		);
	}

	/**
	 * What the emissions cost at the BEHG price, for a bill within one calendar year; a period
	 * across the turn of the year would mix two prices.
	 */
	const costHint = $derived.by(() => {
		const start =
			typed?.periodStart ??
			value('periodStart', item?.periodStart ?? prefill?.periodStart ?? period.periodStart);
		const end =
			typed?.periodEnd ??
			value('periodEnd', item?.periodEnd ?? prefill?.periodEnd ?? period.periodEnd);
		const year = start.slice(0, 4);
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

	/** A decimal for a field, as typed in Germany. */
	const decimal = (saved: number | null | undefined) =>
		saved === null || saved === undefined ? '' : String(saved).replace('.', ',');
	/** The WEG fields start from the item, else from the MEA of the property. */
	const associationValue = (
		name: 'associationKey' | 'associationKeyTotal' | 'associationKeyShare'
	) => {
		if (item) {
			if (name === 'associationKey') return value(name, item.associationKey ?? '');
			return value(name, decimal(item[name]));
		}
		if (name === 'associationKey') return value(name, 'MEA');
		return value(
			name,
			decimal(
				name === 'associationKeyTotal' ? property?.ownershipShareTotal : property?.ownershipShare
			)
		);
	};

	/** What the key of the WEG gives the property, next to the amount entered from the Verwalter. */
	const associationHint = $derived.by(() => {
		const read = (name: string, fallback: string) => typed?.[name] ?? value(name, fallback);
		const total = amountOf(
			read(
				'associationTotal',
				item?.associationTotal != null ? formatCentsPlain(item.associationTotal) : ''
			)
		);
		const keyTotal = parseDecimal(
			read('associationKeyTotal', associationValue('associationKeyTotal'))
		);
		const keyShare = parseDecimal(
			read('associationKeyShare', associationValue('associationKeyShare'))
		);
		if (total === undefined || !keyTotal || keyShare === null) return null;
		const share = Math.round((total * keyShare) / keyTotal);
		const amount = amountOf(read('amount', item ? formatCentsPlain(item.amount) : ''));
		const differs = amount !== undefined && Math.abs(amount - share) > 100;
		return `${formatShareOf(keyShare, keyTotal)} von ${formatCents(total)} sind ${formatCents(share)}${differs ? `; eingetragen sind ${formatCents(amount)}` : ''}.`;
	});

	/** Open the agreed-key section when the item already has one or validation failed on it. */
	const agreedOpen = $derived(
		Boolean(
			item?.agreedKey ||
			values?.agreedKey ||
			values?.agreedKeyTotal ||
			values?.agreedKeyShare ||
			errors?.agreedKey ||
			errors?.agreedKeyTotal ||
			errors?.agreedKeyShare
		)
	);

	/** What the lease-agreed key (§ 556a Abs. 3 BGB) yields for the tenant statement. */
	const agreedHint = $derived.by(() => {
		const read = (name: string, fallback: string) => typed?.[name] ?? value(name, fallback);
		const total = amountOf(
			read(
				'associationTotal',
				item?.associationTotal != null ? formatCentsPlain(item.associationTotal) : ''
			)
		);
		const keyTotal = parseDecimal(read('agreedKeyTotal', decimal(item?.agreedKeyTotal)));
		const keyShare = parseDecimal(read('agreedKeyShare', decimal(item?.agreedKeyShare)));
		if (total === undefined || !keyTotal || keyShare === null) return null;
		const share = proRata(total, keyShare, keyTotal);
		return `${formatShareOf(keyShare, keyTotal)} von ${formatCents(total)} sind ${formatCents(share)} für die Nebenkostenabrechnung.`;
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
		{#if lastItem}
			<p class="form-wide last muted small">
				<span>
					Letzter Beleg dieser Kostenart: {lastItem.supplier ?? lastItem.description} ·
					{formatCents(lastItem.amount)} · bis {formatDate(lastItem.periodEnd)}
				</span>
				<button type="button" class="secondary small" onclick={copyLast}>Übernehmen</button>
			</p>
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
				defaultValue={value(
					'periodStart',
					item?.periodStart ?? prefill?.periodStart ?? period.periodStart
				)}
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
			<Field label="Gesamtkosten der WEG in €" error={errors?.associationTotal}>
				<input
					name="associationTotal"
					inputmode="decimal"
					defaultValue={value(
						'associationTotal',
						item?.associationTotal != null ? formatCentsPlain(item.associationTotal) : ''
					)}
					aria-invalid={errors?.associationTotal ? 'true' : undefined}
				/>
			</Field>
			<Field label="Schlüssel der WEG" error={errors?.associationKey}>
				<input
					name="associationKey"
					defaultValue={associationValue('associationKey')}
					placeholder="z. B. MEA, Wohnfläche, Einheiten"
					aria-invalid={errors?.associationKey ? 'true' : undefined}
				/>
			</Field>
			<Field
				label="Anteil der Wohnung"
				error={errors?.associationKeyShare}
				hint="Bei MEA die erste Zahl des Bruchs, z. B. 85. Vorbelegt aus dem Objekt."
			>
				<input
					name="associationKeyShare"
					inputmode="decimal"
					defaultValue={associationValue('associationKeyShare')}
					placeholder="z. B. 85"
					aria-invalid={errors?.associationKeyShare ? 'true' : undefined}
				/>
			</Field>
			<Field
				label="Summe des Schlüssels in der WEG"
				error={errors?.associationKeyTotal}
				hint="Bei MEA die zweite Zahl des Bruchs, z. B. 1000. Vorbelegt aus dem Objekt."
				note={associationHint ?? undefined}
			>
				<input
					name="associationKeyTotal"
					inputmode="decimal"
					defaultValue={associationValue('associationKeyTotal')}
					placeholder="z. B. 1000"
					aria-invalid={errors?.associationKeyTotal ? 'true' : undefined}
				/>
			</Field>
			<details class="form-wide agreed" open={agreedOpen}>
				<summary>Abweichender Schlüssel laut Mietvertrag (§ 556a Abs. 3 BGB)</summary>
				<p class="muted small">
					Nur ausfüllen, wenn im Mietvertrag ein anderer Schlüssel vereinbart ist als in der WEG (z.
					B. Wohnfläche statt MEA). Die Nebenkostenabrechnung rechnet dann mit diesem Schlüssel; der
					Abgleich unter Hausgeld nutzt weiter den Betrag laut Hausgeldabrechnung.
				</p>
				<div class="form">
					<Field label="Vereinbarter Schlüssel" error={errors?.agreedKey}>
						<input
							name="agreedKey"
							defaultValue={value('agreedKey', item?.agreedKey ?? '')}
							placeholder="z. B. Wohnfläche, Einheiten"
							aria-invalid={errors?.agreedKey ? 'true' : undefined}
						/>
					</Field>
					<Field
						label="Anteil der Wohnung (Mietvertrag)"
						error={errors?.agreedKeyShare}
						hint="Anteil deiner Wohnung an dem vereinbarten Schlüssel, z. B. 72,3."
					>
						<input
							name="agreedKeyShare"
							inputmode="decimal"
							defaultValue={value('agreedKeyShare', decimal(item?.agreedKeyShare))}
							placeholder="z. B. 72,3"
							aria-invalid={errors?.agreedKeyShare ? 'true' : undefined}
						/>
					</Field>
					<Field
						label="Summe des vereinbarten Schlüssels"
						error={errors?.agreedKeyTotal}
						hint="Gesamtsumme der Anlage für diesen Schlüssel, z. B. 900."
						note={agreedHint ?? undefined}
					>
						<input
							name="agreedKeyTotal"
							inputmode="decimal"
							defaultValue={value('agreedKeyTotal', decimal(item?.agreedKeyTotal))}
							placeholder="z. B. 900"
							aria-invalid={errors?.agreedKeyTotal ? 'true' : undefined}
						/>
					</Field>
				</div>
			</details>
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

<style>
	.last {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.25rem 0.75rem;
		margin: 0;
	}
	.agreed summary {
		cursor: pointer;
		font-weight: 500;
	}
	.agreed p {
		margin: 0.5rem 0 0.75rem;
	}
</style>
