<script lang="ts">
	import { untrack } from 'svelte';
	import { formatDate } from '#lib/dates.ts';
	import { formatArea, formatNumber } from '#lib/format.ts';
	import type { PageProps } from './$types';
	let { data, form }: PageProps = $props();
	const names = {
		area: 'Nach Fläche',
		persons: 'Nach Personenzahl',
		equal: 'Gleich je Zimmer',
		fixed: 'Feste Prozentsätze',
		plan: 'Wie für die Wohnung vereinbart'
	};
	const billing = {
		contract: 'Wie im Mietvertrag',
		flat: 'Pauschale',
		prepayment: 'Vorauszahlung'
	};
	const planValues = $derived(form?.values?.rule === 'plan' ? form.values : undefined);
	const agreementValues = $derived(form?.values?.rule === 'agreement' ? form.values : undefined);
	let shared = $state(
		untrack(() => (form?.values?.rule === 'plan' ? (form.values.sharedKey ?? '') : ''))
	);
	let cost = $state(
		untrack(() => (form?.values?.rule === 'plan' ? (form.values.costKey ?? '') : ''))
	);
	let override = $state(
		untrack(() => (form?.values?.rule === 'agreement' ? (form.values.costKey ?? '') : ''))
	);
	let date = $state(
		untrack(() => (form?.values?.rule === 'plan' ? (form.values.validFrom ?? '') : ''))
	);
	const rooms = $derived(
		data.layout.rooms.filter(
			(r) => !date || (r.startDate <= date && (!r.endDate || r.endDate >= date))
		)
	);
</script>

<a href="/objekte/{data.unit.propertyId}/einheiten/{data.unit.id}#zimmer">Zurück zu den Zimmern</a>
<h2>Kosten auf Zimmer verteilen · {data.unit.name}</h2>
<p>
	Das Haus rechnet die Wohnung einmal ab. Verteile ihren Anteil nach den Vereinbarungen in den
	Mietverträgen. Der Anteil leerer Zimmer bleibt beim Vermieter.
</p>
{#if form?.message}<p role="alert">{form.message}</p>{/if}
{#snippet keys()}
	<option disabled value="">Bitte auswählen</option>
	<option value="equal">{names.equal}</option><option value="area">{names.area}</option><option
		value="persons">{names.persons}</option
	><option value="fixed">{names.fixed}</option>
{/snippet}
<form method="POST" action="?/save" class="card">
	<input type="hidden" name="rule" value="plan" />
	<h3>Verteilung für die Wohnung</h3>
	<label>Gültig ab<input name="validFrom" type="date" required bind:value={date} /></label>
	<label
		>Gemeinschaftsfläche<select required name="sharedKey" bind:value={shared}
			>{@render keys()}</select
		></label
	>
	<p class="muted small">
		Bei Verteilung nach Fläche zählt die Größe der privaten Zimmer. Der Anteil an der
		Gemeinschaftsfläche kommt zur privaten Fläche hinzu.
	</p>
	<label
		>Wohnungskosten<select required name="costKey" bind:value={cost}>{@render keys()}</select
		></label
	>
	<p class="muted small">
		Bei Verteilung nach Fläche zählt hier die Fläche einschließlich Gemeinschaftsanteil. Bei Belegen
		nach Personentagen gelten auch innerhalb der Wohnung Personentage.
	</p>
	<label
		>Personen je leerem Zimmer<input
			type="number"
			min="1"
			max="100"
			step="1"
			required
			name="vacancyPersons"
			value={planValues?.vacancyPersons ?? '1'}
		/></label
	>
	{#if shared === 'fixed' || cost === 'fixed'}
		<p>
			Die festen Anteile müssen zusammen 100 % ergeben. Sie gelten für beide Schlüssel, wenn du
			zweimal feste Prozentsätze wählst.
		</p>
		{#each rooms as room (room.id)}
			<label
				>{room.name} · {formatArea(room.floorArea)} in %<input
					required
					inputmode="decimal"
					name="share-{room.id}"
					value={planValues?.['share-' + room.id] ?? ''}
				/></label
			>
		{/each}
	{/if}
	<button type="submit">Verteilung speichern</button>
</form>
{#if data.contracts.length && data.categories.length}
	<form method="POST" action="?/save" class="card">
		<input type="hidden" name="rule" value="agreement" />
		<h3>Abweichende Vereinbarung je Kostenart</h3>
		<label
			>Zimmervertrag<select name="leaseId" required
				>{#each data.contracts as c (c.id)}<option
						value={c.id}
						selected={agreementValues?.leaseId === c.id}
						>{c.name} ab {formatDate(c.startDate)}</option
					>{/each}</select
			></label
		>
		<label
			>Kostenart<select name="categoryId" required
				>{#each data.categories as c (c.id)}<option
						value={c.id}
						selected={agreementValues?.categoryId === c.id}>{c.name}</option
					>{/each}</select
			></label
		>
		<label
			>Gültig ab<input
				name="validFrom"
				type="date"
				required
				value={agreementValues?.validFrom ?? ''}
			/></label
		>
		<label
			>Abrechnungsart<select name="billing"
				>{#each Object.entries(billing) as [key, label] (key)}<option
						value={key}
						selected={agreementValues?.billing === key}>{label}</option
					>{/each}</select
			></label
		>
		<label
			>Kostenanteil<select required name="costKey" bind:value={override}
				>{@render keys()}<option value="plan">{names.plan}</option></select
			></label
		>
		{#if override === 'fixed'}<label
				>Vertraglicher Anteil in %<input
					name="share"
					inputmode="decimal"
					required
					value={agreementValues?.share ?? ''}
				/></label
			>{/if}
		<button type="submit">Vereinbarung speichern</button>
	</form>
{/if}
<h3 id="vereinbarungen">Gespeicherte Vereinbarungen</h3>
<p>
	Ein Eintrag zum gleichen Stichtag ersetzt die bisherige Vereinbarung für die Wohnung oder für
	diesen Vertrag und diese Kostenart. Freigegebene Abrechnungen bleiben erhalten.
</p>
{#each data.layout.plans as plan (plan.validFrom)}
	<div class="saved-row">
		<p>
			<strong>Ab {formatDate(plan.validFrom)}</strong> · Gemeinschaftsfläche {names[plan.sharedKey]} ·
			Kosten {names[plan.costKey]} · Personen je leerem Zimmer {plan.vacancyPersons}
			{#each Object.entries(plan.shares) as [id, n] (id)}
				· {data.layout.rooms.find((r) => r.id === id)?.name} {formatNumber(n / 100)} %{/each}
		</p>
		{#if plan.id}
			<form method="POST" action="?/delete" class="inline-form">
				<input type="hidden" name="rule" value="plan" />
				<input type="hidden" name="id" value={plan.id} />
				<button type="submit" class="button secondary small">Löschen</button>
			</form>
		{/if}
	</div>
{:else}<p>Für die Wohnung fehlt die Verteilung.</p>{/each}
{#each data.layout.agreements as a (a.leaseId + a.categoryId + a.validFrom)}
	<div class="saved-row">
		<p>
			<strong>Ab {formatDate(a.validFrom)}</strong> · {data.contracts.find(
				(c) => c.id === a.leaseId
			)?.name} · {data.categories.find((c) => c.id === a.categoryId)?.name} · {billing[a.billing]}
			· {names[a.costKey]}
			{a.share === null ? '' : formatNumber(a.share / 100) + ' %'}
		</p>
		{#if a.id}
			<form method="POST" action="?/delete" class="inline-form">
				<input type="hidden" name="rule" value="agreement" />
				<input type="hidden" name="id" value={a.id} />
				<button type="submit" class="button secondary small">Löschen</button>
			</form>
		{/if}
	</div>
{/each}

<style>
	form {
		display: grid;
		gap: var(--space-3, 1rem);
		margin-block: 1rem;
	}
	.saved-row {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		justify-content: space-between;
		gap: 0.5rem;
	}
	.inline-form {
		display: inline;
		margin-block: 0;
	}
	label {
		display: grid;
		gap: 0.3rem;
	}
	input,
	select {
		max-width: 100%;
		min-width: 0;
	}
	button {
		justify-self: start;
	}
</style>
