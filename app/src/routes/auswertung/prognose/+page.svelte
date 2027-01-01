<script lang="ts">
	import EmptyState from '#lib/components/EmptyState.svelte';
	import FlowChart from '#lib/components/FlowChart.svelte';
	import HeatingForecast from '#lib/components/HeatingForecast.svelte';
	import Money from '#lib/components/Money.svelte';
	import PageHeader from '#lib/components/PageHeader.svelte';
	import SortHeader from '#lib/components/SortHeader.svelte';
	import Sections from '../Sections.svelte';
	import PropertySelect from '../PropertySelect.svelte';
	import { formatDate, formatMonth } from '#lib/dates.ts';
	import { projectSettlement, type RentIncrease } from '#lib/domain/forecast.ts';
	import type { HeatingPreview } from '#lib/domain/prepayment-forecast.ts';
	import { byDate, byNumber, byText, TableSort } from '#lib/table-sort.svelte.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const points = $derived(
		data.months.map((month) => ({
			key: month.month,
			label: formatMonth(month.month).slice(0, 3),
			title: formatMonth(month.month),
			received: month.rent + month.increases,
			expenses: month.costs,
			net: month.rent + month.increases - month.costs
		}))
	);
	const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
	const cashflow = $derived(sum(data.months.map((month) => month.rent - month.costs)));
	const fromIncreases = $derived(sum(data.months.map((month) => month.increases)));
	// A sort keeps the same controls. Loading different statements replaces both the
	// editable values and their input elements, even if a lease appears on both pages.
	const drafts = $derived(
		data.settlements.map((row) => {
			const input = $state<{ preview?: HeatingPreview }>({});
			return { row, input };
		})
	);
	const settlements = $derived(
		drafts.map(({ row, input }) => ({
			...row,
			...(input.preview && projectSettlement(row, input.preview)),
			input
		}))
	);
	const estimated = $derived(
		settlements.flatMap((row) => (row.balance === null ? [] : [row.balance]))
	);
	const backPayments = $derived(sum(estimated.map((balance) => Math.max(0, balance))));
	const kinds = {
		graduated: 'Staffelmiete',
		indexed: 'Indexmiete',
		comparative: 'Vergleichsmiete'
	} as const;
	const increaseKind = (row: RentIncrease) =>
		row.cappingPercent ? `${kinds[row.kind]} (${row.cappingPercent} %)` : kinds[row.kind];
	const first = $derived(data.months[0]?.month);
	const last = $derived(data.months.at(-1)?.month);
	const monthSort = new TableSort<PageProps['data']['months'][number]>({
		month: byDate((month) => month.month),
		rent: byNumber((month) => month.rent),
		increases: byNumber((month) => month.increases),
		costs: byNumber((month) => month.costs),
		cashflow: byNumber((month) => month.rent + month.increases - month.costs)
	});
	const increaseSort = new TableSort<PageProps['data']['increases'][number]>({
		lease: byText((row) => row.label),
		kind: byText(increaseKind),
		from: byDate((row) => row.from),
		baseRent: byNumber((row) => row.currentBaseRent),
		increase: byNumber((row) => row.increase)
	});
	const settlementSort = new TableSort<PageProps['data']['settlements'][number]>({
		lease: byText((row) => row.label),
		lastBalance: byNumber((row) => row.lastBalance),
		balance: byNumber((row) => row.balance),
		prepayment: byNumber((row) => row.currentPrepayment),
		suggested: byNumber((row) => row.suggestedPrepayment)
	});
</script>

<PageHeader title="Prognose" />

<Sections />

{#if data.propertyOptions.length === 0}
	<EmptyState
		title="Noch keine Mietverträge"
		text="Sobald Mietverträge angelegt sind, rechnet diese Seite die nächsten zwölf Monate voraus."
	>
		<a href="/vertraege">Zu den Mietverträgen</a>
	</EmptyState>
{:else}
	{#if data.propertyOptions.length > 1}
		<form method="GET" class="toolbar filters">
			<PropertySelect propertyId={data.propertyId} propertyOptions={data.propertyOptions} />
			<noscript><button type="submit" class="secondary small">Anzeigen</button></noscript>
		</form>
	{/if}

	<ul class="tiles" aria-label="Prognose">
		<li class="card tile">
			<span class="value" class:negative={cashflow < 0}><Money cents={cashflow} signed /></span>
			<span class="label">Cashflow der nächsten zwölf Monate</span>
			<span class="note">laufende Mieten abzüglich der Kosten im Schnitt</span>
		</li>
		<li class="card tile">
			<span class="value">
				{#if fromIncreases > 0}
					<mark><Money cents={fromIncreases} signed /></mark>
				{:else}
					<Money cents={0} />
				{/if}
			</span>
			<span class="label">aus Indexerhöhungen</span>
			<span class="note">wenn du sie zum frühesten Termin verlangst</span>
		</li>
		<li class="card tile">
			<span class="value" class:negative={backPayments > 0}>
				{#if estimated.length}
					<Money cents={backPayments} />
				{:else}
					–
				{/if}
			</span>
			<span class="label">erwartete Nachzahlungen</span>
			<span class="note">
				{#if estimated.length < settlements.length}
					für {estimated.length} von {settlements.length} Mietverträgen geschätzt
				{:else if data.settlements.length}
					in der nächsten Nebenkostenabrechnung, geschätzt
				{:else}
					braucht eine freigegebene Abrechnung
				{/if}
			</span>
		</li>
	</ul>

	<section aria-labelledby="months">
		<h2 id="months">Die nächsten zwölf Monate</h2>
		<div class="card">
			<FlowChart {points} label="Erwartete Einnahmen und Ausgaben je Monat" />
		</div>
		<details class="as-table">
			<summary>Als Tabelle</summary>
			<div class="table-wrap">
				<table class="table">
					<thead>
						<tr>
							<SortHeader sort={monthSort} key="month">Monat</SortHeader>
							<SortHeader sort={monthSort} key="rent" class="num">Miete</SortHeader>
							<SortHeader sort={monthSort} key="increases" class="num">Indexerhöhungen</SortHeader>
							<SortHeader sort={monthSort} key="costs" class="num">Kosten</SortHeader>
							<SortHeader sort={monthSort} key="cashflow" class="num">Cashflow</SortHeader>
						</tr>
					</thead>
					<tbody>
						{#each monthSort.rows(data.months) as month (month.month)}
							<tr>
								<td>{formatMonth(month.month)}</td>
								<td class="number"><Money cents={month.rent} /></td>
								<td class="number"><Money cents={month.increases} /></td>
								<td class="number"><Money cents={month.costs} /></td>
								<td class="number">
									<Money cents={month.rent + month.increases - month.costs} signed />
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		</details>
		<p class="muted small">
			{#if first && last}{formatMonth(first)} bis {formatMonth(last)}.{/if}
			Die Miete ist das, was die Mietverträge mit allen freigegebenen Änderungen verlangen, Staffeln eingeschlossen,
			mit Vorauszahlungen. Die Kosten sind der Durchschnitt der letzten zwölf Monate (<Money
				cents={data.monthlyCosts}
			/> im Monat), Darlehensraten eingeschlossen.
		</p>
	</section>

	<section aria-labelledby="increases">
		<h2 id="increases">Mögliche Mieterhöhungen</h2>
		{#if data.increases.length}
			<div class="table-wrap">
				<table class="table">
					<thead>
						<tr>
							<SortHeader sort={increaseSort} key="lease">Mietvertrag</SortHeader>
							<SortHeader sort={increaseSort} key="kind">Art</SortHeader>
							<SortHeader sort={increaseSort} key="from">frühestens ab</SortHeader>
							<SortHeader sort={increaseSort} key="baseRent" class="num">Kaltmiete jetzt</SortHeader
							>
							<SortHeader sort={increaseSort} key="increase" class="num">mehr im Monat</SortHeader>
						</tr>
					</thead>
					<tbody>
						{#each increaseSort.rows(data.increases) as row (row.leaseId)}
							<tr>
								<td><a href="/vertraege/{row.leaseId}/miethoehe">{row.label}</a></td>
								<td>{increaseKind(row)}</td>
								<td>{formatDate(row.from)}</td>
								<td class="number"><Money cents={row.currentBaseRent} /></td>
								<td class="number">
									{#if row.kind === 'comparative'}bis zu{/if}
									<Money cents={row.increase} signed />
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
			<p class="muted small">
				Staffelmiete: der nächste vereinbarte Schritt. Indexmiete: nach dem neuesten
				Verbraucherpreisindex, wirksam frühestens ein Jahr nach der letzten Änderung. Bei der
				Vergleichsmiete (§ 558 BGB) gilt die am Objekt eingestellte Kappungsgrenze für drei Jahre.
				Die ortsübliche Vergleichsmiete kann den Spielraum weiter begrenzen. Nur die Indexerhöhungen
				stecken in der Prognose oben.
			</p>
		{:else}
			<p class="muted">Gerade ist keine Mieterhöhung möglich oder vereinbart.</p>
		{/if}
	</section>

	<section aria-labelledby="settlements">
		<h2 id="settlements">Nächste Nebenkostenabrechnung</h2>
		{#if data.settlements.length}
			<div class="table-wrap">
				<table class="table">
					<thead>
						<tr>
							<SortHeader sort={settlementSort} key="lease">Mietvertrag</SortHeader>
							<SortHeader sort={settlementSort} key="lastBalance" class="num"
								>letzte Abrechnung</SortHeader
							>
							<SortHeader sort={settlementSort} key="balance" class="num">erwartet</SortHeader>
							<SortHeader sort={settlementSort} key="prepayment" class="num"
								>Vorauszahlung jetzt</SortHeader
							>
							<SortHeader sort={settlementSort} key="suggested" class="num"
								>deckend wären</SortHeader
							>
						</tr>
					</thead>
					<tbody>
						{#each settlementSort.rows(settlements) as row (row.input)}
							<tr>
								<td>
									<a href="/vertraege/{row.leaseId}/miethoehe">{row.label}</a>
									<HeatingForecast basis={row.basis} bind:preview={row.input.preview} />
								</td>
								<td class="number">
									{row.lastBalance > 0 ? 'Nachzahlung' : 'Guthaben'}
									<Money cents={Math.abs(row.lastBalance)} />
									<span class="muted small">bis {formatDate(row.lastPeriodEnd)}</span>
								</td>
								<td class={['number', { negative: row.balance !== null && row.balance > 0 }]}>
									{#if row.balance === null}
										Keine Schätzung
									{:else if row.balance === 0}
										ausgeglichen
									{:else}
										{row.balance > 0 ? 'Nachzahlung' : 'Guthaben'}
										<Money cents={Math.abs(row.balance)} />
									{/if}
								</td>
								<td class="number"><Money cents={row.currentPrepayment} /></td>
								<td class="number">
									{#if row.suggestedPrepayment === null}
										–
									{:else if row.suggestedPrepayment > row.currentPrepayment}
										<strong><Money cents={row.suggestedPrepayment} /></strong>
									{:else}
										<Money cents={row.suggestedPrepayment} />
									{/if}
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
			<p class="muted small">
				Geschätzt aus den Kosten der letzten freigegebenen Abrechnung, auf ein Jahr gerechnet, gegen
				die Vorauszahlungen von heute. Die deckende Monatszahlung ist auf volle Euro aufgerundet.
				Die Summe oben berücksichtigt nur Mietverträge mit Schätzung. Nach einer Abrechnung darfst
				du die Vorauszahlung angemessen anpassen (§ 560 Abs. 4 BGB).
			</p>
		{:else}
			<p class="muted">
				Für eine Schätzung braucht es eine freigegebene Nebenkostenabrechnung. Sie entsteht unter
				<a href="/betriebskosten">Betriebskosten</a>.
			</p>
		{/if}
	</section>
{/if}

<style>
	section {
		margin: 1.5rem 0;
	}
</style>
