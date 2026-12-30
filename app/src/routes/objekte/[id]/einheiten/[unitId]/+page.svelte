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

	const currentRooms = $derived(
		data.rooms.filter((r) => r.startDate <= data.today && (!r.endDate || r.endDate >= data.today))
	);
	const whole = $derived(data.leases.some((l) => l.active && (!l.main || !l.roomId)));
	const occupied = $derived(
		currentRooms.filter((r) => data.leases.some((l) => l.active && l.roomId === r.id)).length
	);
	const selfUsed = $derived(!data.leases.some((lease) => lease.active) && data.selfUsed);
	const vacant = $derived(!data.leases.some((lease) => lease.active) && !data.selfUsed);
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
			{#if currentRooms.length && !whole}<Badge
					tone={occupied === currentRooms.length ? 'success' : 'warning'}
					>{occupied} von {currentRooms.length} Zimmern vermietet</Badge
				>{:else if selfUsed}<Badge tone="info">Selbst genutzt</Badge>{:else if vacant}<Badge
					tone="warning">Leerstand</Badge
				>{:else}<Badge tone="success">Vermietet</Badge>{/if}
		</dd>
		{#if data.unit.notes}
			<dt>Notizen</dt>
			<dd class="notes">{data.unit.notes}</dd>
		{/if}
	</dl>
</div>

{#snippet roomForm(room?: PageProps['data']['rooms'][number])}
	{@const posted =
		form?.roomValues && (form.roomValues.roomId || '') === (room?.id ?? '')
			? form.roomValues
			: undefined}
	<form method="POST" action="?/room" class="card">
		{#if room}<input type="hidden" name="roomId" value={room.id} />{/if}
		<label
			>Zimmername<input
				name="name"
				required
				maxlength="80"
				placeholder="Zimmer 1"
				defaultValue={posted?.name ?? room?.name ?? ''}
			/></label
		>
		<label
			>Eigene Wohnfläche in m²<input
				name="floorArea"
				required
				inputmode="decimal"
				defaultValue={posted?.floorArea ?? (room ? String(room.floorArea) : '')}
			/></label
		>
		<label
			>Vermietbar ab<input
				type="date"
				name="startDate"
				required
				defaultValue={posted?.startDate ?? room?.startDate ?? data.today.slice(0, 4) + '-01-01'}
			/></label
		>
		<label
			>Vermietbar bis (optional)<input
				type="date"
				name="endDate"
				defaultValue={posted?.endDate ?? room?.endDate ?? ''}
			/></label
		>
		<button class="button" type="submit"
			>{room ? 'Änderungen speichern' : 'Zimmer speichern'}</button
		>
	</form>
{/snippet}
{#if data.unit.kind === 'apartment'}
	<section id="zimmer">
		<h2>WG-Zimmer</h2>
		{#if data.rooms.length}<a href="{base}/umlage">Kosten auf Zimmer verteilen</a>{/if}
		{#if form?.roomError}<p role="alert">{form.roomError}</p>{/if}
		{#if !data.unit.floorArea}<p>
				<a href="{base}/bearbeiten">Wohnfläche eintragen</a>, um einzelne Zimmer zu vermieten.
			</p>
		{:else}
			{#if data.rooms.length}
				<p>
					Gemeinsam genutzte Fläche heute: {formatArea(
						data.unit.floorArea - currentRooms.reduce((sum, r) => sum + r.floorArea, 0)
					)}. Sie ergibt sich aus der Wohnfläche abzüglich der einzelnen Zimmer.
				</p>
				{#each data.rooms as room (room.id)}
					{@const active = data.leases.find((l) => l.active && l.roomId === room.id)}
					{@const upcoming = data.leases
						.filter((l) => l.upcoming && l.roomId === room.id)
						.sort((a, b) => a.startDate.localeCompare(b.startDate))[0]}
					{@const hasLeases = data.leases.some((l) => l.roomId === room.id)}
					<div class="card">
						<h3>{room.name} · {formatArea(room.floorArea)}</h3>
						<p>
							Vermietbar ab {formatDate(room.startDate)}{room.endDate
								? ' bis ' + formatDate(room.endDate)
								: ''}
						</p>
						{#if !currentRooms.includes(room)}<Badge>Außerhalb der Laufzeit</Badge>
						{:else if whole}<Badge tone="success">Ganze Wohnung vermietet</Badge>
						{:else if active}
							<p>
								<a href="/vertraege/{active.id}"
									>{leaseTenantName(active.tenants) || 'Vertrag ansehen'}</a
								>
								· seit {formatDate(active.startDate)}{active.endDate
									? ' bis ' + formatDate(active.endDate)
									: ' (unbefristet)'}
							</p>
						{:else}<Badge tone="warning">Leerstand</Badge>{/if}
						{#if upcoming}
							<p class="muted small">
								Folgevertrag: <a href="/vertraege/{upcoming.id}"
									>{leaseTenantName(upcoming.tenants) || 'Vertrag ansehen'}</a
								>
								ab {formatDate(upcoming.startDate)}{upcoming.endDate
									? ' bis ' + formatDate(upcoming.endDate)
									: ''}
							</p>
						{/if}
						<p>
							<a href="/vertraege/neu?unitId={data.unit.id}&roomId={room.id}"
								>Mietvertrag für {room.name} anlegen</a
							>
						</p>
						<details open={form?.roomValues?.roomId === room.id}>
							<summary>Zimmer bearbeiten</summary>
							{@render roomForm(room)}
							{#if !hasLeases}
								<form method="POST" action="?/deleteRoom">
									<input type="hidden" name="roomId" value={room.id} />
									<button class="button secondary" type="submit">Zimmer löschen</button>
								</form>
							{/if}
						</details>
					</div>
				{/each}
			{/if}
			<details open={Boolean(form?.roomValues && !form.roomValues.roomId)}>
				<summary>Zimmer anlegen</summary>
				<p>
					Erfasse nur die privat genutzte Fläche. Küche, Bad und Flur zählen zur gemeinsamen Fläche.
					Die Vermietbarkeit umfasst auch Leerstände zwischen Verträgen.
				</p>
				{@render roomForm()}
			</details>
		{/if}
	</section>
{/if}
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
						<td
							>{lease.roomId && lease.main
								? data.rooms.find((r) => r.id === lease.roomId)?.name
								: lease.main
									? 'Haupteinheit'
									: 'Mitvermietet'}</td
						>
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
