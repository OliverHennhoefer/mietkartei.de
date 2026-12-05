<script lang="ts">
	import Badge from '#lib/components/Badge.svelte';
	import LeaseStatus from '#lib/components/LeaseStatus.svelte';
	import DeleteSection from '#lib/components/DeleteSection.svelte';
	import SortHeader from '#lib/components/SortHeader.svelte';
	import { formatDate } from '#lib/dates.ts';
	import { leaseTenantName } from '#lib/domain/addressee.ts';
	import { formatArea, formatNumber } from '#lib/format.ts';
	import { unitKindLabels } from '#lib/units.ts';
	import { byDate, bySeverity, byText, TableSort } from '#lib/table-sort.svelte.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const vacant = $derived(!data.leases.some((lease) => lease.active));
	// The running lease ends and no later one follows: time to look for the next tenant.
	const ending = $derived(
		data.leases.some((lease) => lease.active && lease.main && lease.endDate) &&
			!data.leases.some((lease) => lease.upcoming && lease.main)
	);
	const base = $derived(`/objekte/${data.property.id}/einheiten/${data.unit.id}`);
	const sort = new TableSort<PageProps['data']['leases'][number]>({
		tenants: byText((lease) => leaseTenantName(lease.tenants)),
		period: byDate((lease) => lease.startDate),
		role: byText((lease) => (lease.main ? 'Haupteinheit' : 'Mitvermietet')),
		status: bySeverity((lease) => (lease.active ? 2 : lease.upcoming ? 1 : 0))
	});
</script>

<!-- The heading, address and tab bar come from +layout.svelte; this page lives under "Einheiten". -->
<div class="toolbar">
	<a class="button secondary" href="{base}/bearbeiten">Bearbeiten</a>
	<a href="/objekte/{data.property.id}/zaehler?unit={data.unit.id}">Zähler</a>
	{#if vacant}
		<a href="/vertraege/neu?unitId={data.unit.id}">Mietvertrag anlegen</a>
	{/if}
	{#if data.openLettingId}
		<a href="/vermietung/{data.openLettingId}">Zur Neuvermietung</a>
	{:else if vacant || ending}
		<a href="/vermietung/neu?unitId={data.unit.id}">Neuvermietung anlegen</a>
	{/if}
	<a href="/objekte/{data.property.id}">Alle Einheiten</a>
</div>

<h2>Einheit {data.unit.name}</h2>
<div class="card">
	<dl class="details">
		<dt>Art</dt>
		<dd>{unitKindLabels[data.unit.kind]}</dd>
		<dt>Fläche</dt>
		<dd>{data.unit.floorArea === null ? '–' : formatArea(data.unit.floorArea)}</dd>
		{#if data.unit.heatedArea !== null}
			<dt>Beheizte Fläche</dt>
			<dd>{formatArea(data.unit.heatedArea)}</dd>
		{/if}
		<dt>Etage</dt>
		<dd>{data.unit.floor ?? '–'}</dd>
		<dt>Zimmer</dt>
		<dd>{data.unit.rooms === null ? '–' : formatNumber(data.unit.rooms)}</dd>
		<dt>Belegung</dt>
		<dd>
			{#if vacant}<Badge tone="warning">Leerstand</Badge>{:else}<Badge tone="success"
					>Vermietet</Badge
				>{/if}
		</dd>
		{#if data.unit.notes}
			<dt>Notizen</dt>
			<dd class="notes">{data.unit.notes}</dd>
		{/if}
	</dl>
</div>

<h2>Mietverträge</h2>
{#if data.leases.length === 0}
	<p>Auf dieser Einheit liegt noch kein Mietvertrag.</p>
{:else}
	<div class="table-wrap">
		<table class="table" aria-label="Mietverträge">
			<thead>
				<tr>
					<SortHeader {sort} key="tenants">Mieter</SortHeader>
					<SortHeader {sort} key="period">Zeitraum</SortHeader>
					<SortHeader {sort} key="role">Rolle</SortHeader>
					<SortHeader {sort} key="status">Status</SortHeader>
				</tr>
			</thead>
			<tbody>
				{#each sort.rows(data.leases) as lease (lease.id)}
					<tr>
						<td>
							<a href="/vertraege/{lease.id}">
								{lease.tenants.length > 0
									? leaseTenantName(lease.tenants)
									: 'Mietvertrag ohne Mieter'}
							</a>
						</td>
						<td>
							seit {formatDate(lease.startDate)}
							{#if lease.endDate}bis {formatDate(lease.endDate)}{/if}
						</td>
						<td>{lease.main ? 'Haupteinheit' : 'Mitvermietet'}</td>
						<td>
							<LeaseStatus
								status={lease.active ? 'active' : lease.upcoming ? 'upcoming' : 'ended'}
							/>
						</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
{/if}

<DeleteSection
	heading="Einheit löschen"
	label="Einheit löschen"
	question="Einheit „{data.unit.name}“ löschen?"
	check={data.deletion}
	error={form?.deleteError}
/>

<style>
	.notes {
		white-space: pre-line;
	}
</style>
