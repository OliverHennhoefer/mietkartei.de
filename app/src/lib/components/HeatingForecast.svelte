<script lang="ts">
	import { page } from '$app/state';
	import { onMount } from 'svelte';
	import { formatDate } from '../dates';
	import {
		projectPrepayments,
		type HeatingPreview,
		type PrepaymentBasis
	} from '../domain/prepayment-forecast';
	import { formatNumber } from '../format';
	import { formatCents, formatCentsSigned, parseAmount } from '../money';

	let {
		basis,
		leaseId,
		preview = $bindable()
	}: {
		basis: PrepaymentBasis;
		/** Only an approved statement offers a link to the rent form. */
		leaseId?: string;
		preview?: HeatingPreview;
	} = $props();

	let interactive = $state(false);
	onMount(() => {
		interactive = true;
	});
	const heat = $derived(basis.heating);
	const partial = $derived(heat && heat.occupancy.days < heat.yearDays);
	const estimate = $derived(projectPrepayments(basis, preview));
	const result = $derived(estimate.breakdown);
	const query = $derived(
		[
			estimate.operating !== null ? `prepayment=${estimate.operating}` : null,
			estimate.heating !== null ? `heating=${estimate.heating}` : null
		]
			.filter(Boolean)
			.join('&')
	);

	function update(field: keyof HeatingPreview, value: string) {
		const amount = value.trim()
			? (parseAmount(value, page.data.amountInput ?? 'comma') ?? NaN)
			: undefined;
		preview = { ...preview, [field]: amount };
	}
</script>

{#if heat}
	<details class="small">
		<summary aria-live="polite">
			Heizkostenprognose
			{#if estimate.heating !== null}
				· {formatCents(estimate.heating)} im Monat
				{#if preview?.priceChange || preview?.consumption !== undefined}
					(Vorschau)
				{/if}
			{/if}
		</summary>
		<p>
			{formatDate(heat.occupancy.start)} – {formatDate(heat.occupancy.end)}
			· {heat.occupancy.days} von {heat.yearDays} Tagen
			{#if partial}
				· {formatNumber(heat.degreeDays)} von 1.000 Gradtagszahlen ({formatNumber(
					heat.degreeDays / 10
				)} % des jährlichen Heizbedarfs).
			{/if}
		</p>
		{#if partial && heat.unsplit}
			<p>
				Für {formatCents(heat.unsplit)} fehlt die Aufteilung. Trage den Verbrauchsanteil für Raumwärme
				laut Beleg ein. Der Rest zählt zu Grundkosten und Warmwasser. Besteht der Betrag nur aus diesen
				Kosten, trage 0,00 ein.
			</p>
			{#if interactive}
				<label>
					Davon Raumwärme nach Verbrauch (€)
					<input
						inputmode="decimal"
						oninput={(event) => update('consumption', event.currentTarget.value)}
					/>
				</label>
			{/if}
		{:else if heat.unsplit}
			<p>
				Heizkosten ohne Aufteilung {formatCents(heat.unsplit)}. Für ein volles Jahr genügt die
				Gesamtsumme.
			</p>
		{/if}
		{#if !heat.unsplit || heat.consumption || heat.base || heat.hotWater}
			<p>
				{#if partial && heat.unsplit}Bereits aufgeteilt ·
				{/if}
				Raumwärme nach Verbrauch {formatCents(heat.consumption)} · Grundkosten {formatCents(
					heat.base
				)}
				· Warmwasser {formatCents(heat.hotWater)}
			</p>
		{/if}
		{#if interactive}
			<label>
				Bekannte Preisänderung (€/Jahr)
				<!-- Some mobile decimal keyboards have no minus key for a price decrease. -->
				<input
					placeholder="0,00"
					oninput={(event) => update('priceChange', event.currentTarget.value)}
				/>
			</label>
			<p class="muted">
				Trage nur die Mehr- oder Minderkosten für diesen Mietvertrag in den nächsten zwölf Monaten
				ein, etwa +120,00 oder -60,00. Die Vorschau wird nicht gespeichert und ändert weder Miete
				noch Abrechnung.
			</p>
		{:else}
			<noscript>Für eine Vorschau mit eigenen Angaben aktiviere JavaScript.</noscript>
		{/if}
		{#if result && estimate.heating !== null}
			{#if partial}
				<p>
					Raumwärme nach Verbrauch {formatCents(result.seasonal)} × 1.000 ÷ {formatNumber(
						heat.degreeDays
					)}
					= {formatCents(result.yearlyConsumption)} im Jahr. Grundkosten und Warmwasser {formatCents(
						result.timed
					)} × {heat.yearDays} ÷ {heat.occupancy.days}
					= {formatCents(result.yearlyTimed)} im Jahr.
				</p>
			{/if}
			<p>
				Bei gleichen Preisen {formatCents(result.yearlyHeating - result.priceChange)} im Jahr.
				{#if result.priceChange}
					Mit Preisänderung ({formatCentsSigned(result.priceChange)}) {formatCents(
						result.yearlyHeating
					)} im Jahr.
				{/if}
				Geteilt durch zwölf ergibt das <strong>{formatCents(estimate.heating)} im Monat</strong>.
			</p>
		{/if}
	</details>
{/if}
<div aria-live="polite" class="small">
	{#if estimate.warning}
		<p>
			{#if heat || estimate.operating !== null}
				<strong>Keine verlässliche Heizkostenprognose.</strong>
			{/if}
			{estimate.warning}
		</p>
	{/if}
	{#if leaseId && query}
		<a href="/vertraege/{leaseId}/miethoehe?{query}">Vorauszahlung anpassen</a>
		{#if estimate.heating === null && estimate.warning}
			<span class="muted">Nur die Betriebskosten werden vorgeschlagen.</span>
		{/if}
	{/if}
</div>

<style>
	details {
		max-width: 42rem;
		margin-block: 0.4rem;
	}
	details[open] {
		min-width: min(17rem, 70vw);
	}
	p {
		margin-block: 0.5rem;
		max-width: 65ch;
	}
	label {
		display: grid;
		gap: 0.25rem;
		max-width: 19rem;
	}
</style>
