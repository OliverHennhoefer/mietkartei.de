<script lang="ts">
	import { page } from '$app/state';
	import Field from './Field.svelte';
	import { associationTolerance } from '../domain/association';
	import {
		agreedFields,
		decimal,
		keyFields,
		type AssociationFields,
		type AssociationKeyVersion
	} from '../domain/association-keys';
	import { formatShareOf, parseDecimal } from '../format';
	import type { FieldErrors } from '../forms/fields';
	import { formatCents, parseAmount, proRata } from '../money';

	let {
		fields = $bindable(),
		choices,
		amount,
		prefix = '',
		errors,
		changed
	}: {
		fields: AssociationFields;
		choices: Map<string, AssociationKeyVersion>;
		amount: string;
		/** A reviewed PDF line prefixes each name with its position. */
		prefix?: string;
		errors?: FieldErrors<AssociationFields>;
		changed?: () => void;
	} = $props();

	const importing = $derived(Boolean(prefix));
	const total = $derived(parseAmount(fields.associationTotal, page.data.amountInput ?? 'comma'));
	const actual = $derived(parseAmount(amount, page.data.amountInput ?? 'comma'));

	function estimate(shareText: string, sumText: string, agreed = false) {
		const share = parseDecimal(shareText);
		const sum = parseDecimal(sumText);
		if (total === undefined || share === null || !sum || sum <= 0) return null;
		const cents = agreed ? proRata(total, share, sum) : Math.round((total * share) / sum);
		return {
			cents,
			text: formatShareOf(share, sum) + ' von ' + formatCents(total) + ' sind ' + formatCents(cents)
		};
	}
	const expected = $derived(estimate(fields.associationKeyShare, fields.associationKeyTotal));
	const differs = $derived(
		expected && actual !== undefined && Math.abs(actual - expected.cents) > associationTolerance
	);
	const agreed = $derived(estimate(fields.agreedKeyShare, fields.agreedKeyTotal, true));
	const hasAgreed = $derived(
		Boolean(fields.agreedKey || fields.agreedKeyTotal || fields.agreedKeyShare)
	);
	const agreedOpen = $derived(
		hasAgreed || Boolean(errors?.agreedKey || errors?.agreedKeyShare || errors?.agreedKeyTotal)
	);

	// A choice fills the three editable fields once. Do not retain or submit a reference to
	// the template: a correction, another year or later edits must never replace a receipt.
	function apply(select: HTMLSelectElement, lease: boolean) {
		const choice = choices.get(select.value);
		if (choice) Object.assign(fields, lease ? agreedFields(choice) : keyFields(choice));
		select.value = '';
		changed?.();
	}
</script>

{#snippet picker(lease: boolean)}
	{#if choices.size}
		<div class="form-wide">
			<Field label={lease ? 'Vorlage für den Mietvertrag' : 'Vorlage der WEG'}>
				<select onchange={(event) => apply(event.currentTarget, lease)}>
					<option value="">Vorlage einsetzen …</option>
					{#each choices as [name, choice] (name)}
						<option value={name}
							>{choice.name} · {decimal(choice.share)} von {decimal(choice.total)}
							{choice.fromYear ? ' · ab ' + choice.fromYear : ' · aus den Objektdaten'}</option
						>
					{/each}
				</select>
			</Field>
		</div>
	{/if}
{/snippet}

{@render picker(false)}
<Field label="Gesamtkosten der WEG in €" error={errors?.associationTotal}>
	<input
		name="{prefix}associationTotal"
		inputmode="decimal"
		bind:value={fields.associationTotal}
		required={importing}
		aria-invalid={errors?.associationTotal ? 'true' : undefined}
	/>
</Field>
<Field
	label="Schlüssel der WEG"
	error={errors?.associationKey}
	hint="Prüfe, wie die WEG diese Position tatsächlich verteilt. Die Angaben aus einer Vorlage kannst du ändern."
>
	<input
		name="{prefix}associationKey"
		bind:value={fields.associationKey}
		oninput={changed}
		placeholder="z. B. MEA, Wohnfläche, Einheiten"
		maxlength="50"
		required={importing}
		aria-invalid={errors?.associationKey ? 'true' : undefined}
	/>
</Field>
<Field
	label="Anteil der Wohnung"
	error={errors?.associationKeyShare}
	hint="Bei MEA die erste Zahl des Bruchs, z. B. 85."
>
	<input
		name="{prefix}associationKeyShare"
		bind:value={fields.associationKeyShare}
		oninput={changed}
		inputmode="decimal"
		placeholder="z. B. 85"
		required={importing}
		aria-invalid={errors?.associationKeyShare ? 'true' : undefined}
	/>
</Field>
<Field
	label="Summe des Schlüssels in der WEG"
	error={errors?.associationKeyTotal}
	hint="Bei MEA die zweite Zahl des Bruchs, z. B. 1000."
	note={!importing && expected
		? expected.text + (differs ? ', eingetragen sind ' + formatCents(actual!) : '') + '.'
		: undefined}
>
	<input
		name="{prefix}associationKeyTotal"
		bind:value={fields.associationKeyTotal}
		oninput={changed}
		inputmode="decimal"
		placeholder="z. B. 1000"
		required={importing}
		aria-invalid={errors?.associationKeyTotal ? 'true' : undefined}
	/>
</Field>
{#if importing && expected}
	<div class={['form-wide small', { error: differs }]}>
		Der Schlüssel ergibt {formatCents(expected.cents)} für die Wohnung.
		{#if differs}Prüfe die Abweichung vom eingetragenen Betrag.{/if}
	</div>
{/if}
<details class="form-wide agreed" open={agreedOpen}>
	<summary>Abweichender Schlüssel laut Mietvertrag (§ 556a Abs. 3 BGB)</summary>
	<p class="muted small">
		Nur ausfüllen, wenn im Mietvertrag ein anderer Schlüssel vereinbart ist als in der WEG (z. B.
		Wohnfläche statt MEA). Die Nebenkostenabrechnung rechnet dann mit diesem Schlüssel. Der Abgleich
		unter Hausgeld nutzt weiter den Betrag laut Hausgeldabrechnung.
	</p>
	<div class="form">
		{@render picker(true)}
		<Field label="Vereinbarter Schlüssel" error={errors?.agreedKey}>
			<input
				name="{prefix}agreedKey"
				bind:value={fields.agreedKey}
				maxlength="50"
				placeholder="z. B. Wohnfläche, Einheiten"
				aria-invalid={errors?.agreedKey ? 'true' : undefined}
			/>
		</Field>
		<Field
			label="Wohnungsanteil laut Mietvertrag"
			error={errors?.agreedKeyShare}
			hint="Anteil deiner Wohnung an dem vereinbarten Schlüssel, z. B. 72,3."
		>
			<input
				name="{prefix}agreedKeyShare"
				inputmode="decimal"
				bind:value={fields.agreedKeyShare}
				placeholder="z. B. 72,3"
				aria-invalid={errors?.agreedKeyShare ? 'true' : undefined}
			/>
		</Field>
		<Field
			label="Summe des vereinbarten Schlüssels"
			error={errors?.agreedKeyTotal}
			hint="Gesamtsumme der Anlage für diesen Schlüssel, z. B. 900."
			note={agreed ? agreed.text + ' für die Nebenkostenabrechnung.' : undefined}
		>
			<input
				name="{prefix}agreedKeyTotal"
				inputmode="decimal"
				bind:value={fields.agreedKeyTotal}
				placeholder="z. B. 900"
				aria-invalid={errors?.agreedKeyTotal ? 'true' : undefined}
			/>
		</Field>
		{#if hasAgreed}
			<div class="form-wide">
				<button
					type="button"
					class="secondary small"
					onclick={() => {
						Object.assign(fields, agreedFields());
						changed?.();
					}}>Abweichenden Schlüssel entfernen</button
				>
			</div>
		{/if}
	</div>
</details>

<style>
	.agreed summary {
		cursor: pointer;
		font-weight: 500;
	}
	.agreed p {
		margin: 0.5rem 0 0.75rem;
	}
</style>
