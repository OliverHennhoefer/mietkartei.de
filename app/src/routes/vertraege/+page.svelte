<script lang="ts">
	import CreateButton from '#lib/components/CreateButton.svelte';
	import LeaseStatus from '#lib/components/LeaseStatus.svelte';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import Money from '#lib/components/Money.svelte';
	import PageHeader from '#lib/components/PageHeader.svelte';
	import SortHeader from '#lib/components/SortHeader.svelte';
	import { formatDate } from '#lib/dates.ts';
	import { byDate, byNumber, bySeverity, byText, TableSort } from '#lib/table-sort.svelte.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	type Lease = PageProps['data']['leases'][number];
	type Sort = TableSort<Lease>;

	const statusWeights = { active: 2, upcoming: 1, ended: 0 };
	const columns = () => ({
		label: byText((lease: Lease) => lease.label),
		tenants: byText((lease: Lease) => lease.tenants),
		period: byDate((lease: Lease) => lease.startDate),
		total: byNumber((lease: Lease) => lease.total),
		status: bySeverity((lease: Lease) => statusWeights[lease.status])
	});
	// One sort each, so sorting the ended leases leaves the current ones as they are.
	const sort: Sort = new TableSort<Lease>(columns());
	const endedSort: Sort = new TableSort<Lease>(columns());
</script>

<PageHeader title="Mietverträge">
	{#snippet actions()}
		<CreateButton href="/vertraege/neu" label="Mietvertrag anlegen" />
	{/snippet}
</PageHeader>

{#if data.leases.length === 0 && data.ended.length === 0}
	<EmptyState
		title="Du hast noch keine Mietverträge angelegt."
		text={data.prerequisites.units
			? 'Die Mieter kannst du direkt im Vertrag eintippen; wen es noch nicht gibt, wird mit angelegt.'
			: 'Ein Mietvertrag gehört zu einer Einheit. Lege zuerst das Objekt mit seinen Einheiten an.'}
	>
		{#if data.prerequisites.units}
			<CreateButton href="/vertraege/neu" label="Mietvertrag anlegen" />
		{:else}
			<CreateButton href="/objekte" label="Objekt und Einheit anlegen" secondary />
		{/if}
	</EmptyState>
{:else}
	{#if data.leases.length > 0}
		{@render table(sort, data.leases, 'Mietverträge', true)}
	{:else}
		<p class="muted">Gerade läuft kein Mietvertrag.</p>
	{/if}
	{#if data.ended.length > 0}
		<details class="ended">
			<summary>Beendet ({data.ended.length})</summary>
			{@render table(endedSort, data.ended, 'Beendete Mietverträge', false)}
		</details>
	{/if}
{/if}

{#snippet table(sort: Sort, leases: Lease[], name: string, withStatus: boolean)}
	<div class="table-wrap">
		<table class="table" aria-label={name}>
			<thead>
				<tr>
					<SortHeader {sort} key="label">Einheit · Objekt</SortHeader>
					<SortHeader {sort} key="tenants">Mieter</SortHeader>
					<SortHeader {sort} key="period">Laufzeit</SortHeader>
					<SortHeader {sort} key="total" class="num">Gesamtmiete</SortHeader>
					{#if withStatus}
						<SortHeader {sort} key="status">Status</SortHeader>
					{/if}
				</tr>
			</thead>
			<tbody>
				{#each sort.rows(leases) as lease (lease.id)}
					<tr>
						<td>
							<a href="/vertraege/{lease.id}"><strong>{lease.label}</strong></a>
							{#if lease.extraUnits.length > 0}
								<span class="muted small">+ {lease.extraUnits.join(', ')}</span>
							{/if}
						</td>
						<td>{lease.tenants || '–'}</td>
						<td>
							{formatDate(lease.startDate)} –
							{lease.endDate ? formatDate(lease.endDate) : 'unbefristet'}
						</td>
						<td class="num"><Money cents={lease.total} /></td>
						{#if withStatus}
							<td>
								<LeaseStatus status={lease.status} />
							</td>
						{/if}
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
{/snippet}

<style>
	/* The ended leases, folded away below the current ones like the archive of the tenant list. */
	.ended {
		margin-top: 2rem;
	}
	.ended summary {
		cursor: pointer;
		font-weight: 600;
	}
	.ended .table-wrap {
		margin-top: 1rem;
	}
</style>
