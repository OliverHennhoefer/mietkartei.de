<script lang="ts">
	import { enhance } from '$app/forms';
	import { instalmentReviewHref } from '#lib/arrears-summary.ts';
	import Alert from '#lib/components/Alert.svelte';
	import Balance from '#lib/components/Balance.svelte';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import LeaseStatus from '#lib/components/LeaseStatus.svelte';
	import Money from '#lib/components/Money.svelte';
	import PageHeader from '#lib/components/PageHeader.svelte';
	import RentSelection from '#lib/components/RentSelection.svelte';
	import SortHeader from '#lib/components/SortHeader.svelte';
	import { formatDate, formatMonth } from '#lib/dates.ts';
	import { pluralize } from '#lib/format.ts';
	import { formatCents } from '#lib/money.ts';
	import { byDate, byNumber, bySeverity, byText, TableSort } from '#lib/table-sort.svelte.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	/** The row whose "Miete ist da" is being booked; every button waits until it is done. */
	let pending = $state<string | null>(null);

	// The letter, under it its deadline: „Mahnung 14.09.“, „Frist abgelaufen“.
	const levelLabels = { 1: 'Erinnerung', 2: 'Mahnung', 3: 'Letzte Mahnung' };
	const dayMonth = (date: string) => formatDate(date).slice(0, 6);
	type Row = PageProps['data']['rows'][number];
	type RowGroup = 'current' | 'upcoming' | 'ended';
	const groupLabels: Record<Exclude<RowGroup, 'current'>, string> = {
		upcoming: 'Beginnt später',
		ended: 'Beendet'
	};
	function rowGroup(row: Row): RowGroup {
		if (row.overdue > 0 || row.instalmentReview || row.status === 'active') return 'current';
		return row.status;
	}
	const sort = new TableSort<Row>({
		lease: byText((row) => row.label),
		tenants: byText((row) => row.tenants),
		balance: byNumber((row) => row.balance),
		openSince: byDate((row) => row.openSince),
		lastPayment: byDate((row) => row.lastPaymentDate),
		reminder: bySeverity((row) =>
			row.reminder
				? 10 * row.reminder.level + (row.reminder.paymentDeadline < data.today ? 5 : 0)
				: row.overdue > 0 && !row.instalmentReview
					? 1
					: 0
		)
	});
	const sortedRows = $derived(sort.rows(data.rows));
</script>

<PageHeader title="Mietkonto" />

{#if data.leaseCount === 0}
	<EmptyState
		title="Noch kein Mietvertrag"
		text="Das Mietkonto entsteht mit dem ersten Mietvertrag: Sollstellungen Monat für Monat, Zahlungen dagegen."
	>
		<a class="button" href="/vertraege">Zu den Mietverträgen</a>
	</EmptyState>
{:else}
	{#if form && 'message' in form}
		<Alert tone="danger"><p id="rent-result" tabindex="-1">{form.message}</p></Alert>
	{:else if form?.booked}
		<Alert tone="success"
			><p id="rent-result" tabindex="-1">
				{pluralize(form.booked.count, 'Zahlung', 'Zahlungen')} über insgesamt {formatCents(
					form.booked.amount
				)} zum {formatDate(form.booked.date)} gebucht.
			</p></Alert
		>
	{:else if form?.received}
		<Alert tone="success">
			<p>
				Zahlung über {formatCents(form.received.amount)} für {form.received.label} gebucht.
				<a href="/vertraege/{form.received.leaseId}/mietkonto">Im Mietkonto ansehen</a>
			</p>
		</Alert>
	{/if}

	<nav class="toolbar" aria-label="Filter">
		<a href="/mietkonto" aria-current={data.filter === 'active' ? 'page' : undefined}>Aktive</a>
		<a href="/mietkonto?filter=alle" aria-current={data.filter === 'all' ? 'page' : undefined}>
			Alle
		</a>
		<a
			href="/mietkonto?filter=rueckstaende"
			aria-current={data.filter === 'arrears' ? 'page' : undefined}
		>
			nur Rückstände
		</a>
		{#if data.role !== 'viewer'}
			<a href="/mietkonto?filter=offen" aria-current={data.filter === 'open' ? 'page' : undefined}
				>Offene Mietzahlungen</a
			>
		{/if}
		{#if data.role === 'owner'}
			<a class="button secondary small" href="/bank/sepa?art=lastschrift">
				<Icon name="download" size={14} /> SEPA-Lastschrift
			</a>
		{/if}
	</nav>

	{#if data.filter === 'active' && data.otherArrearsCount > 0}
		<p class="muted small other-arrears">
			Außerdem {data.otherArrearsCount === 1 ? 'ist' : 'sind'}
			{pluralize(data.otherArrearsCount, 'weiterer Mietvertrag', 'weitere Mietverträge')}
			{data.otherHasReview ? 'im Rückstand oder zu prüfen' : 'im Rückstand'}.
			<a href="/mietkonto?filter=rueckstaende">Rückstände anzeigen</a>
		</p>
	{/if}

	{#if data.hasReview}
		<Alert tone="warning"
			><p>
				Bei einer Ratenvereinbarung sind die Rückstände vorläufig.
				{#if data.filter !== 'arrears'}
					<a href="/mietkonto?filter=rueckstaende">Ratenvereinbarung prüfen</a>
				{/if}
			</p></Alert
		>
	{/if}
	{#if data.filter === 'open'}
		{#if data.offers.length}
			<p class="muted small">
				Wähle die eingegangenen Mieten aus. Pro Vertrag buchst du höchstens eine Monatsmiete.
				Zahlungen mit Ratenvereinbarung oder offenem Bankvorschlag prüfst du einzeln.
			</p>
			<RentSelection
				offers={data.offers}
				action="?filter=offen&/receiveSelected"
				today={data.today}
			/>
		{:else}
			<p class="muted">
				Keine Mietzahlungen zum gemeinsamen Buchen. <a href="/mietkonto">Aktive Verträge anzeigen</a
				>
			</p>
		{/if}
	{:else if data.rows.length === 0}
		{#if data.filter === 'active'}
			<p class="muted">
				Kein aktiver Mietvertrag. <a href="/mietkonto?filter=alle">Alle anzeigen</a>
			</p>
		{:else}
			<p class="muted">Kein Mietvertrag ist im Rückstand.</p>
		{/if}
	{:else}
		<div class="table-wrap">
			<table class="table" aria-label="Salden">
				<thead>
					<tr>
						<SortHeader {sort} key="lease">Mietvertrag</SortHeader>
						<SortHeader {sort} key="tenants">Mieter</SortHeader>
						<SortHeader {sort} key="balance" class="num">Saldo</SortHeader>
						<SortHeader {sort} key="openSince">Offen seit</SortHeader>
						<SortHeader {sort} key="lastPayment">Letzte Zahlung</SortHeader>
						<SortHeader {sort} key="reminder">Erinnert</SortHeader>
						<th class="actions"><span class="visually-hidden">Aktionen</span></th>
					</tr>
				</thead>
				<tbody>
					{#each sortedRows as row, index (row.leaseId)}
						{@const group = rowGroup(row)}
						{#if !sort.active && group !== 'current' && (index === 0 || rowGroup(sortedRows[index - 1]) !== group)}
							<tr class="group-heading">
								<th colspan={7} scope="colgroup">{groupLabels[group]}</th>
							</tr>
						{/if}
						<tr>
							<td>
								<!-- The status leads the row: green while the lease runs, a grey ring once it has ended. -->
								<div class="lease">
									<LeaseStatus status={row.status} dot />
									<span>
										<a href="/vertraege/{row.leaseId}/mietkonto">{row.place.unit}</a>
										{#if row.place.property}
											<span class="muted small property">{row.place.property}</span>
										{/if}
									</span>
								</div>
							</td>
							<td>{row.tenants}</td>
							<td class="num">
								<!-- The sign of the balance and the Rückstand are separate: a payment dated later can
								     turn the balance into a Guthaben while rent due today is still unpaid. -->
								<Balance
									cents={row.balance}
									overdue={row.overdue > 0 &&
										(!row.instalmentActive || row.overdue === row.balance)}
									provisional={row.instalmentReview}
								/>
								{#if row.instalmentActive}
									<span class="muted small due"
										>{row.instalmentReview ? 'Rückstand vorläufig' : 'Ratenvereinbarung'}</span
									>
								{/if}
								{#if row.balance > 0 && row.overdue === 0 && !row.instalmentReview}
									<span class="muted small due">noch nicht fällig</span>
								{:else if row.overdue > 0 && row.overdue !== row.balance}
									<span class="muted small due">
										{#if row.instalmentReview}
											{row.overdue < row.balance ? 'davon vorläufig fällig' : 'vorläufig fällig'}
											<Money cents={row.overdue} />
										{:else}
											{row.overdue < row.balance ? 'davon fällig' : 'fällig'}
											<Balance cents={row.overdue} />
										{/if}
									</span>
								{/if}
							</td>
							<td>
								{#if row.openSince}{formatMonth(row.openSince)}{:else}–{/if}
							</td>
							<td>{row.lastPaymentDate ? formatDate(row.lastPaymentDate) : '–'}</td>
							<td>
								{#if row.reminder}
									{@const expired = row.reminder.paymentDeadline < data.today}
									<span class="reminder">
										<span>{levelLabels[row.reminder.level]} {dayMonth(row.reminder.date)}</span>
										<span class="small deadline" class:expired>
											{expired
												? 'Frist abgelaufen'
												: `Frist bis ${dayMonth(row.reminder.paymentDeadline)}`}
										</span>
									</span>
								{:else if row.overdue > 0 && !row.instalmentReview}
									<span class="muted">noch nicht</span>
								{:else}
									–
								{/if}
							</td>
							<td class="actions">
								<div class="row-actions">
									{#if row.rentReceived}
										<form
											method="POST"
											action="?/received"
											use:enhance={() => {
												pending = row.leaseId;
												return async ({ update }) => {
													try {
														await update();
													} finally {
														pending = null;
													}
												};
											}}
										>
											<input type="hidden" name="leaseId" value={row.leaseId} />
											<button
												type="submit"
												class="small secondary"
												disabled={pending !== null}
												title="Bucht {formatCents(
													row.rentReceived
												)} mit Datum von heute als Zahlung"
											>
												<Icon name="check" size={14} />
												Miete ist da · {formatCents(row.rentReceived)}
											</button>
										</form>
									{/if}
									{#if row.instalmentReview}
										<a class="button secondary small" href={instalmentReviewHref(row.leaseId)}
											>Ratenvereinbarung prüfen</a
										>
									{:else if row.overdue > 0}
										<a
											class="button secondary small"
											href="/vertraege/{row.leaseId}/mietkonto#zahlungserinnerung"
										>
											{row.paymentPending ? 'Zahlung prüfen' : row.reminder ? 'Mahnen' : 'Erinnern'}
										</a>
									{:else if row.paymentPending && row.paymentReviewHref && data.role !== 'viewer'}
										<!-- Loading /bank can trigger Enable Banking syncDue and auto-booking. Wait for an actual click. -->
										<a
											class="button secondary small"
											href={row.paymentReviewHref}
											data-sveltekit-preload-data="false"
										>
											Zahlung prüfen
										</a>
									{/if}
									<!-- The name in the first column leads there too; the arrow is for the eye. -->
									<a
										class="open"
										href="/vertraege/{row.leaseId}/mietkonto"
										aria-label="Mietkonto öffnen"
										title="Mietkonto öffnen"
									>
										<Icon name="chevron-right" size={18} />
									</a>
								</div>
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	{/if}
{/if}

<style>
	.due {
		display: block;
	}
	.lease {
		display: flex;
		align-items: baseline;
		gap: 0.6rem;
	}
	.property,
	.reminder > span {
		display: block;
	}
	.lease a,
	.property,
	.reminder > span {
		white-space: nowrap;
	}
	.deadline {
		color: var(--color-muted);
	}
	.deadline.expired {
		color: var(--color-danger);
		font-weight: 500;
	}
	/* Seven columns: narrower gutters than other tables, so the row fits a laptop screen. */
	@media (min-width: 40.0625rem) and (not (pointer: coarse)), (min-width: 60rem) {
		.table th,
		.table td {
			padding-inline: 0.7rem;
		}
		.table th:first-child,
		.table td:first-child {
			padding-left: 1.25rem;
		}
		.table th:last-child,
		.table td:last-child {
			padding-right: 1rem;
		}
	}
	/* Side by side; only where even that does not fit (a small laptop) do the buttons wrap. */
	td.actions {
		white-space: normal;
	}
	@media (max-width: 75rem) {
		.row-actions {
			flex-wrap: wrap;
		}
	}
	.open {
		display: inline-grid;
		place-items: center;
		width: 2rem;
		height: 2rem;
		border-radius: 8px;
		color: var(--color-muted);
	}
	.open:hover {
		background: var(--color-hover);
		color: var(--color-text);
	}
	.other-arrears {
		margin: -0.75rem 0 1.25rem;
	}
	.table tbody .group-heading th {
		padding-top: 1.5rem;
		padding-bottom: 0.5rem;
		color: var(--color-text);
		font-size: var(--text-sm);
		font-weight: 600;
		text-align: left;
	}
	.table tbody .group-heading:hover {
		background: none;
	}
	.toolbar a[aria-current='page'] {
		font-weight: 600;
		text-decoration: none;
	}
	/* On a phone the arrow sits at the top right of the row's card, not in a line of its own. */
	@media (max-width: 40rem), (width < 60rem) and (pointer: coarse) {
		.lease a,
		.property,
		.reminder > span {
			white-space: normal;
		}
		.table tbody .group-heading {
			padding-top: 1.25rem;
			padding-bottom: 0.4rem;
		}
		.table tbody .group-heading th {
			padding: 0;
		}
		.table tbody tr {
			position: relative;
		}
		.table tbody td:first-child {
			padding-right: var(--touch-target);
		}
		.open {
			position: absolute;
			top: 0.4rem;
			right: 0.4rem;
			width: var(--touch-target);
			height: var(--touch-target);
		}
		td.actions:not(:has(button, .button)) {
			display: none;
		}
	}
</style>
