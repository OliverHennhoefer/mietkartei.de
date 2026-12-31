<script lang="ts">
	import Alert from '#lib/components/Alert.svelte';
	import Badge from '#lib/components/Badge.svelte';
	import CreateButton from '#lib/components/CreateButton.svelte';
	import DocumentLink from '#lib/components/DocumentLink.svelte';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import Money from '#lib/components/Money.svelte';
	import SortHeader from '#lib/components/SortHeader.svelte';
	import { formatDate } from '#lib/dates.ts';
	import { byDate, byNumber, byText, TableSort } from '#lib/table-sort.svelte.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const sort = new TableSort<PageProps['data']['items'][number]>({
		invoiceDate: byDate((item) => item.invoiceDate),
		description: byText((item) => item.description),
		supplier: byText((item) => item.supplier),
		property: byText((item) => item.propertyName),
		category: byText((item) => item.categoryName),
		key: byText((item) => item.keyName),
		amount: byNumber((item) => item.amount),
		receipts: byNumber((item) => item.receipts.length)
	});
	const totalSort = new TableSort<PageProps['data']['totals'][number]>({
		category: byText((row) => row.categoryName),
		count: byNumber((row) => row.count),
		total: byNumber((row) => row.total)
	});
</script>

<h2 class="visually-hidden">Belege</h2>

<div class="toolbar">
	<form method="GET" class="row" aria-label="Filter">
		<label class="inline">
			Objekt
			<select name="property" onchange={(event) => event.currentTarget.form?.requestSubmit()}>
				<option value="" selected={data.property === null}>alle Objekte</option>
				{#each data.properties as property (property.id)}
					<option value={property.id} selected={data.property?.id === property.id}>
						{property.name}
					</option>
				{/each}
			</select>
		</label>
		<label class="inline">
			Jahr
			<select name="year" onchange={(event) => event.currentTarget.form?.requestSubmit()}>
				<option value="" selected={data.year === null}>alle Jahre</option>
				{#each data.years as year (year)}
					<option value={year} selected={data.year === year}>{year}</option>
				{/each}
			</select>
		</label>
		<noscript><button type="submit" class="secondary small">Anzeigen</button></noscript>
	</form>
	<a class="button secondary" href="/betriebskosten/belege/eingang"
		>Belegeingang{data.drafts ? ` (${data.drafts})` : ''}</a
	>
</div>

{#if data.unbilled.length > 0}
	<Alert tone="warning">
		<p>
			<strong>Betriebskosten {data.year} ohne Beleg.</strong> Diese Zahlungen gehören zu keinem Beleg
			und fehlen deshalb in der Nebenkostenabrechnung. Fehlt etwa die Jahresrechnung zu den Abschlägen,
			erfasse sie und ordne die Zahlungen auf ihrer Seite unter „Zahlungen“ zu.
		</p>
		<ul>
			{#each data.unbilled as group (`${group.propertyId}|${group.label}`)}
				<li>
					{group.count} Zahlungen „{group.label}“
					{#if !data.property}({group.propertyName}){/if} über <Money cents={group.total} /> ·
					<a href="/betriebskosten/belege/neu?property={group.propertyId}&year={data.year}"
						>Beleg erfassen</a
					>
				</li>
			{/each}
		</ul>
	</Alert>
{/if}

{#if data.properties.length === 0}
	<EmptyState title="Noch kein Objekt" text="Belege gehören zu einem Objekt. Lege zuerst eines an.">
		<CreateButton href="/objekte/neu" label="Objekt anlegen" />
	</EmptyState>
{:else if data.items.length === 0}
	{#snippet previousYear()}
		<a href="?year={data.currentYear - 1}{data.property ? `&property=${data.property.id}` : ''}">
			Belege für {data.currentYear - 1} anzeigen
		</a>
	{/snippet}
	<EmptyState
		title="Keine Belege"
		text={data.year !== null
			? `Für ${data.year} sind noch keine Belege erfasst.`
			: 'Es sind noch keine Belege erfasst.'}
		children={data.year === data.currentYear ? previousYear : undefined}
	/>
{:else}
	<div class="table-wrap">
		<table class="table" aria-label="Belege">
			<thead>
				<tr>
					<SortHeader {sort} key="invoiceDate">Rechnungsdatum</SortHeader>
					<SortHeader {sort} key="description">Beschreibung</SortHeader>
					<SortHeader {sort} key="supplier">Lieferant</SortHeader>
					{#if !data.property}<SortHeader {sort} key="property">Objekt</SortHeader>{/if}
					<SortHeader {sort} key="category">Kostenart</SortHeader>
					<SortHeader {sort} key="key">Verteilung</SortHeader>
					<SortHeader {sort} key="amount" class="num">Betrag</SortHeader>
					<SortHeader {sort} key="receipts">Datei</SortHeader>
				</tr>
			</thead>
			<tbody>
				{#each sort.rows(data.items) as item (item.id)}
					<tr>
						<td>{item.invoiceDate ? formatDate(item.invoiceDate) : '–'}</td>
						<td>
							<a href="/betriebskosten/belege/{item.id}">{item.description}</a>
							<span class="detail nowrap">
								{formatDate(item.periodStart)} – {formatDate(item.periodEnd)}
							</span>
						</td>
						<td>{item.supplier ?? '–'}</td>
						{#if !data.property}<td>{item.propertyName}</td>{/if}
						<td>{item.categoryName}</td>
						<td>
							{item.keyName}
							<span class="detail">{item.circleName ?? 'alle Einheiten'}</span>
						</td>
						<td class="num">
							<Money cents={item.amount} />
							<!-- Under the amount rather than in a column of its own, so the table keeps its width. -->
							{#if item.paid !== null}
								<span class="detail">
									{#if item.paid === item.amount}
										<Badge tone="success">bezahlt</Badge>
									{:else if item.paid < item.amount}
										<Badge tone="warning">offen <Money cents={item.amount - item.paid} /></Badge>
									{:else}
										<Badge tone="info">überzahlt <Money cents={item.paid - item.amount} /></Badge>
									{/if}
								</span>
							{/if}
						</td>
						<td>
							{#each item.receipts as receipt (receipt.id)}
								<DocumentLink document={receipt} />
							{/each}
						</td>
					</tr>
				{/each}
			</tbody>
			<tfoot>
				<tr>
					<td colspan={data.property ? 5 : 6}>Summe</td>
					<td class="num"><Money cents={data.total} /></td>
					<td></td>
				</tr>
			</tfoot>
		</table>
	</div>

	<h2>Summe je Kostenart</h2>
	<div class="table-wrap">
		<table class="table" aria-label="Summe je Kostenart">
			<thead>
				<tr>
					<SortHeader sort={totalSort} key="category">Kostenart</SortHeader>
					<SortHeader sort={totalSort} key="count" class="num">Belege</SortHeader>
					<SortHeader sort={totalSort} key="total" class="num">Summe</SortHeader>
				</tr>
			</thead>
			<tbody>
				{#each totalSort.rows(data.totals) as row (row.categoryName)}
					<tr>
						<td>{row.categoryName}</td>
						<td class="num">{row.count}</td>
						<td class="num"><Money cents={row.total} /></td>
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
{/if}

<style>
	/* The second line of a cell: the period under the description, the circle under the key. */
	.detail {
		display: block;
		color: var(--color-muted);
		font-size: var(--text-sm);
	}
	.nowrap {
		white-space: nowrap;
	}
</style>
