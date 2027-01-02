<script lang="ts">
	import RoomEvidenceForm from '#lib/components/RoomEvidenceForm.svelte';
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import { afterNavigate } from '$app/navigation';
	import Alert from '#lib/components/Alert.svelte';
	import Badge from '#lib/components/Badge.svelte';
	import ConfirmButton from '#lib/components/ConfirmButton.svelte';
	import HeatingForecast from '#lib/components/HeatingForecast.svelte';
	import Hints from '#lib/components/Hints.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import Money from '#lib/components/Money.svelte';
	import PreviewLink from '#lib/components/PreviewLink.svelte';
	import StatementChecklist from '#lib/components/StatementChecklist.svelte';
	import SortHeader from '#lib/components/SortHeader.svelte';
	import { formatDate, formatDateTime, formatMonth } from '#lib/dates.ts';
	import {
		balanceLabel,
		changeLabel,
		periodLabel,
		taxReliefTotals,
		type LeaseStatement
	} from '#lib/domain/statement.ts';
	import { leaseTenantName } from '#lib/domain/addressee.ts';
	import { prepaymentBasis } from '#lib/domain/prepayment-forecast.ts';
	import { formatArea, personName, pluralize } from '#lib/format.ts';
	import {
		allocationKeyKindLabels,
		statementStatusLabels,
		taxReliefLabels,
		taxReliefParagraphs
	} from '#lib/labels.ts';
	import { formatCents } from '#lib/money.ts';
	import { byDate, byNumber, byText, TableSort } from '#lib/table-sort.svelte.ts';
	import LeaseResults from './LeaseResults.svelte';
	import LeaseSummary from './LeaseSummary.svelte';
	import RecipientAddress from './RecipientAddress.svelte';
	import RecipientSpelling from '#lib/components/RecipientSpelling.svelte';
	import PaymentReview from './PaymentReview.svelte';
	import StatementAudit from './StatementAudit.svelte';
	import type { PageProps } from './$types';

	// One statement: a draft (recomputed on every load, warnings as links to the fix, approval)
	// or an approved one (frozen results, PDF per lease, delivery dates, correction).
	let { data, form }: PageProps = $props();

	const view = $derived(data.view);
	const statement = $derived(view.statement);
	const result = $derived(view.result);
	const property = $derived(result.property);
	const unpaidAdvances = $derived(
		result.leases.reduce((sum, lease) => sum + lease.unpaidPrepayments, 0)
	);
	const emptyCredit = $derived(data.checks?.emptyCredit ?? false);
	let changed = $state<Record<string, boolean>>({});
	const draft = $derived(statement.status === 'draft');
	const canEdit = $derived(
		(data.role === 'owner' || data.role === 'manager') && data.notice?.tone !== 'danger'
	);
	const reviewLeases = $derived(
		result.leases.filter((lease) => view.recipients[lease.leaseId].reviewReason)
	);
	const message = $derived(form && 'message' in form ? form.message : undefined);
	const errors = $derived(form && 'errors' in form ? form.errors : undefined);

	const frozenResults = $derived(new Map(view.leaseResults.map((row) => [row.leaseId, row])));
	const pending = $derived(
		draft || view.superseded
			? undefined
			: new Set(view.leaseResults.filter((row) => !row.deliveredOn).map((row) => row.leaseId))
	);
	const showDeadline = $derived(
		result.leases.some(
			(lease) => lease.leaseKind === 'residential' && (draft || pending?.has(lease.leaseId))
		)
	);
	const leaseResult = (leaseId: string) => frozenResults.get(leaseId);
	const unitNames = (lease: LeaseStatement) => lease.units.map((unit) => unit.name).join(' + ');
	const tenantNames = (lease: LeaseStatement) => leaseTenantName(lease.tenants);
	const leaseArea = (lease: LeaseStatement) =>
		lease.units.reduce((sum, unit) => sum + (unit.floorArea ?? 0), 0);
	// One order for the cost and prepayment tables of all leases, so they stay comparable.
	type Line = LeaseStatement['lines'][number];
	type Prepayment = LeaseStatement['prepayments'][number];
	const itemSort = new TableSort<(typeof property.items)[number]>({
		description: byText((item) => item.description),
		category: byText((item) => item.categoryName),
		key: byText((item) => (item.allocable ? item.keyName : null)),
		total: byNumber((item) => item.total),
		allocated: byNumber((item) => (item.allocable ? item.allocated : null))
	});
	const lineSort = new TableSort<Line>({
		category: byText((line) => line.categoryName),
		total: byNumber((line) => line.association?.total ?? line.itemTotal),
		key: byText((line) => line.keyName),
		amount: byNumber((line) => line.amount)
	});
	const prepaymentSort = new TableSort<Prepayment>({
		period: byDate((month) => month.period),
		charged: byNumber((month) => month.charged),
		operating: byNumber((month) => month.operatingCostPrepayment),
		heating: byNumber((month) => month.heatingCostPrepayment),
		amount: byNumber((month) => month.amount),
		source: byText((month) => (month.source === 'ledger' ? 'Mietkonto' : 'Miethistorie'))
	});
	let results = $state<ReturnType<typeof LeaseResults>>();
	let deliveryDates = $state<Record<string, string>>({});
	// A correction can reuse this page and its lease IDs. Delivery belongs to one version.
	afterNavigate(({ from, to }) => {
		if (from && from.url.pathname !== to?.url.pathname) deliveryDates = {};
	});
	// Filtering must never hide a required address review or an unsaved delivery.
	const keepVisible = ({ leaseId }: LeaseStatement) =>
		Boolean(view.recipients[leaseId].reviewReason) ||
		(deliveryDates[leaseId] !== undefined &&
			deliveryDates[leaseId] !== leaseResult(leaseId)?.deliveredOn);
	const reversedOnDelivery = $derived(
		form && 'reversed' in form && typeof form.reversed === 'number' ? form.reversed : 0
	);

	let lateApprovalJustified = $derived(statement.lateApprovalJustified);
	const draftClaim = (leaseId: string) => {
		const preview = view.paymentPreviews[leaseId];
		return lateApprovalJustified ? preview.justifiedAmount : preview.amount;
	};
	const claims = $derived(draft ? result.leases.map((lease) => draftClaim(lease.leaseId)) : []);
	const charges = $derived(claims.reduce((sum, amount) => sum + Math.max(0, amount), 0));
	const credits = $derived(claims.reduce((sum, amount) => sum + Math.max(0, -amount), 0));
	const approvalMessage = $derived(
		`Abrechnung ${view.periodLabel} für ${pluralize(property.leaseCount, 'Mietvertrag', 'Mietverträge')} freigeben? ` +
			`Nachzahlungen ${formatCents(charges)}, Guthaben ${formatCents(credits)}. ` +
			'Die Ergebnisse werden eingefroren und auf den Mietkonten gebucht.'
	);
	const approveLabel = $derived(
		`Freigeben: ${pluralize(property.leaseCount, 'Mietvertrag', 'Mietverträge')}, Nachzahlungen ${formatCents(charges)}, Guthaben ${formatCents(credits)}`
	);
</script>

<div class="toolbar small">
	<a href="/betriebskosten">← Alle Abrechnungen</a>
	<span class="row version">
		{#if view.superseded}
			<Badge tone="neutral">Ersetzt</Badge>
		{:else if draft}
			<Badge tone="warning">{statementStatusLabels.draft}</Badge>
		{:else}
			<Badge tone="success">{statementStatusLabels.approved}</Badge>
		{/if}
		<span class="muted">Version {statement.version}</span>
	</span>
</div>

<h2 class="statement-title">Abrechnung {view.periodLabel} · {view.property.name}</h2>
<p class="small muted period">
	{formatDate(statement.periodStart)} – {formatDate(statement.periodEnd)}
	({property.period.days} Tage)
	{#if statement.approvedAt}
		· freigegeben am {property.approvedOn
			? formatDate(property.approvedOn)
			: formatDateTime(statement.approvedAt)}
	{/if}
	{#if view.corrects}
		· korrigiert <a href="/betriebskosten/abrechnungen/{view.corrects.id}"
			>Version {view.corrects.version}</a
		>
	{/if}
	{#if view.correctedBy}
		· {view.correctedBy.status === 'approved' ? 'ersetzt durch' : 'Korrekturentwurf:'}
		<a href="/betriebskosten/abrechnungen/{view.correctedBy.id}"
			>Version {view.correctedBy.version}</a
		>
	{/if}
</p>

{#if message}
	<Alert tone="danger"><p>{message}</p></Alert>
{/if}
{#if reversedOnDelivery < 0}
	<Alert tone="success"
		><p>
			Das Zugangsdatum wurde berichtigt. Die Anpassung um {formatCents(-reversedOnDelivery)} wurde zurückgenommen.
		</p></Alert
	>
{:else if reversedOnDelivery > 0}
	<Alert tone="warning">
		<p>
			Die Abrechnung ging nach Ablauf der Frist zu. Das Mietkonto wurde um {formatCents(
				reversedOnDelivery
			)} zugunsten des Mieters berichtigt (§ 556 Abs. 3 BGB).
		</p>
	</Alert>
{/if}
{#if form && 'approved' in form}
	<div
		class="approval-result"
		tabindex="-1"
		{@attach (node) => {
			node.focus();
			node.scrollIntoView({ block: 'start' });
		}}
	>
		<Alert tone="success">
			<p>
				Die Abrechnung ist freigegeben und auf den Mietkonten gebucht. Stelle die PDFs selbst zu.
			</p>
		</Alert>
	</div>
{/if}

<div class="steps row small">
	{#if showDeadline}
		<span>
			{#if property.deadline < data.today}
				<strong class="expired">Frist abgelaufen am {formatDate(property.deadline)}</strong>
			{:else}
				Zugang bis <mark class="highlight">{formatDate(property.deadline)}</mark>
			{/if}
		</span>
	{/if}
	{#if draft}
		<a href="#pruefung">Prüfung und Freigabe</a>
	{:else if data.hints.length}
		<a href="#pruefung">Hinweise</a>
	{/if}
	<a href="#kosten">Kosten und Belege</a>
</div>

{#if data.checks}
	<StatementChecklist checks={data.checks} {changed} justified={lateApprovalJustified} />
{/if}

{#if result.leases.length}
	{#key statement.id + statement.status}
		<LeaseResults
			bind:this={results}
			leases={result.leases}
			{pending}
			{keepVisible}
			card={leaseCard}
		/>
	{/key}
{:else}
	<p class="muted">Im Zeitraum gab es keinen Mietvertrag mit Vorauszahlungen.</p>
{/if}

<div id="pruefung" tabindex="-1">
	{#if draft && data.aiDrafts}
		{#key statement.id}
			<StatementAudit statementId={statement.id} />
		{/key}
	{/if}
	<Hints hints={data.hints} bind:changed />

	{#if data.unbilled.length > 0}
		<Alert tone="warning">
			<p id="zahlungen" tabindex="-1">
				<strong>Betriebskosten im Abrechnungszeitraum ohne Beleg.</strong> Diese Zahlungen gehören zu
				keinem Beleg und fehlen in der Abrechnung, etwa Abschläge ohne Jahresrechnung:
			</p>
			<ul>
				{#each data.unbilled as group, index (index)}
					<li>{group.count} Zahlungen „{group.label}“ über <Money cents={group.total} /></li>
				{/each}
			</ul>
			<p>
				<a
					href="/betriebskosten/belege?property={view.property
						.id}&year={statement.periodStart.slice(0, 4)}">Zu den Belegen</a
				>
			</p>
		</Alert>
	{/if}
</div>

{#if property.heating?.length || (draft && canEdit && (property.hasHeatingItems || statement.heating))}
	<section class="card heating" aria-label="Heizkosten">
		<div class="row between">
			<h3>Heizkosten</h3>
			{#if draft && canEdit}
				<a
					class="button secondary small"
					href="/betriebskosten/abrechnungen/{statement.id}/heizkosten"
				>
					{statement.heating ? 'Heizkosten bearbeiten' : 'Heizkosten aufteilen'}
				</a>
			{/if}
		</div>
		{#each property.heating ?? [] as system, index (index)}
			<details>
				<summary>
					<strong>{system.name}</strong> · Heizung <Money cents={system.heat} />
					{#if system.waterKwh > 0}
						· Warmwasser <Money cents={system.water} />{/if}
				</summary>
				{#each system.explanation as line, i (i)}<p>{line}</p>{/each}
				{#each system.closing as lot, i (i)}
					<p>
						Restbestand {i + 1} · {lot.quantity.replace('.', ',')}
						{system.source === 'oil' ? 'l' : 'kg'} · {lot.cost} €
					</p>
				{/each}
				<p class="muted small">
					Die Summen berücksichtigen den CO₂-Anteil des Vermieters. Leerstand und Pauschalen gehen
					davon noch ab.
				</p>
			</details>
		{:else}
			<p class="muted small">
				Bei einer eigenen Anlage kannst du Warmwasser, Betriebsstrom und Brennstoffvorräte
				berechnen. Liegen die Beträge je Wohnung vom Messdienst vor, genügt der Beleg.
			</p>
		{/each}
	</section>
{/if}

{#if property.roomReviews?.length}
	<section id="zimmernachweise">
		<h3>Nachweise für WG-Zimmer</h3>
		{#each property.roomReviews as review (review.key)}
			<RoomEvidenceForm
				{review}
				previous={statement.roomEvidence}
				{draft}
				submitted={form && 'evidence' in form && form.evidence?.key === review.key
					? form.evidence
					: undefined}
			/>
		{/each}
	</section>
{/if}
{#if property.roomParts?.length}
	<details class="card">
		<summary>Verteilung auf WG-Zimmer und Leerstand</summary>
		{#each property.roomParts as row, index (index)}
			<p>
				<strong>{row.description}</strong> · {row.detail} ·
				{#if !row.leaseId}Leerstand beim Vermieter{:else if row.excluded}Pauschale oder
					Inklusivmiete{:else}<a href="/vertraege/{row.leaseId}">Mietvertrag</a>{/if}
				· <Money cents={row.amount} />
			</p>
		{/each}
	</details>
{/if}
<div class="row receipts-head">
	<h3 id="kosten" tabindex="-1">Kosten und Belege</h3>
	{#if data.receipts > 0}
		<a
			class="button secondary small"
			href="/betriebskosten/abrechnungen/{statement.id}/belege"
			download
			title="Übersicht und {pluralize(
				data.receipts,
				'Belegdatei',
				'Belegdateien'
			)} der umgelegten Kosten, für die Belegeinsicht der Mieter"
			><Icon name="download" size={14} /> Belegpaket (ZIP)</a
		>
	{/if}
</div>
<details class="property card">
	<summary>
		Gesamtkosten <Money cents={property.costsTotal} /> · Belege und Verteilung{property.comparison
			? ' · Vergleich mit ' +
				periodLabel(property.comparison.previous.start, property.comparison.previous.end)
			: ''}
	</summary>
	<div class="stats">
		<div class="stat">
			<span class="value"><Money cents={property.costsTotal} /></span>
			<span class="label">Gesamtkosten</span>
		</div>
		<div class="stat">
			<span class="value"><Money cents={property.allocableTotal} /></span>
			<span class="label">Umlagefähig</span>
		</div>
		<div class="stat">
			<span class="value"><Money cents={property.nonAllocableTotal} /></span>
			<span class="label">Nicht umlagefähig</span>
		</div>
		<div class="stat">
			<span class="value"><Money cents={property.vacancyShare} /></span>
			<span class="label">Leerstand (Vermieter)</span>
		</div>
		<div class="stat">
			<span class="value"><Money cents={property.landlordCo2Share} /></span>
			<span class="label">CO₂-Anteil Vermieter</span>
		</div>
		{#if property.excludedTotal > 0}
			<div class="stat">
				<span class="value"><Money cents={property.excludedTotal} /></span>
				<span class="label">Pauschalen (Vermieter)</span>
			</div>
		{/if}
		<div class="stat">
			<span class="value"><Money cents={property.nachzahlungen} /></span>
			<span class="label">Nachzahlungen</span>
		</div>
		<div class="stat">
			<span class="value"><Money cents={property.guthaben} /></span>
			<span class="label">Guthaben</span>
		</div>
	</div>

	<div class="table-wrap">
		<table class="table" aria-label="Belege">
			<thead>
				<tr>
					<SortHeader sort={itemSort} key="description">Beleg</SortHeader>
					<SortHeader sort={itemSort} key="category">Kostenart</SortHeader>
					<SortHeader sort={itemSort} key="key">Umlageschlüssel</SortHeader>
					<SortHeader sort={itemSort} key="total" class="num">Kosten im Zeitraum</SortHeader>
					<SortHeader sort={itemSort} key="allocated" class="num">Umgelegt</SortHeader>
				</tr>
			</thead>
			<tbody>
				{#each itemSort.rows(property.items) as item (item.itemId)}
					<tr>
						<td
							>{#if item.opening}{item.description}{:else}<a
									href="/betriebskosten/belege/{item.receiptId ?? item.itemId}"
									>{item.description}</a
								>{/if}</td
						>
						<td>{item.categoryName}</td>
						<td>
							{#if item.allocable}
								{item.keyName}
								<!-- The kind only where the key's own name does not say it already. -->
								{#if !allocationKeyKindLabels[item.keyKind].endsWith(item.keyName)}
									<span class="muted small">({allocationKeyKindLabels[item.keyKind]})</span>
								{/if}
							{:else}
								<span class="muted">nicht umlagefähig</span>
							{/if}
						</td>
						<td class="num"><Money cents={item.total} /></td>
						<td class="num">
							{#if item.allocable}<Money cents={item.allocated} />{:else}–{/if}
						</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</div>

	{#if property.comparison}
		{const comparison = $derived(property.comparison)}
		{const previousLabel = $derived(
			periodLabel(comparison.previous.start, comparison.previous.end)
		)}
		<h3>Vergleich mit der Abrechnung {previousLabel}</h3>
		<p class="muted">
			Die umlagefähigen Kosten je Kostenart neben denen der letzten freigegebenen Abrechnung. Große
			Sprünge sind die Stellen, nach denen Mieter zuerst fragen.
		</p>
		<div class="table-wrap">
			<table class="table" aria-label="Vergleich mit der Abrechnung {previousLabel}">
				<thead>
					<tr>
						<th>Kostenart</th>
						<th class="num">{previousLabel}</th>
						<th class="num">{view.periodLabel}</th>
						<th class="num">Veränderung</th>
					</tr>
				</thead>
				<tbody>
					{#each comparison.rows as row (row.categoryName)}
						<tr>
							<td>{row.categoryName}</td>
							<td class="num"
								>{#if row.previous === null}–{:else}<Money cents={row.previous} />{/if}</td
							>
							<td class="num"
								>{#if row.current === null}–{:else}<Money cents={row.current} />{/if}</td
							>
							<td class="num">{changeLabel(row.previous, row.current)}</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	{/if}
</details>

{#snippet calculation(lease: LeaseStatement, effective: number)}
	{const frozen = $derived(leaseResult(lease.leaseId))}
	{const reliefLines = $derived(lease.lines.filter((line) => line.taxRelief))}
	<div class="breakdown">
		<dl class="details">
			<dt>Einheit{lease.units.length > 1 ? 'en' : ''}</dt>
			<dd>{unitNames(lease)}, {formatArea(leaseArea(lease))}</dd>
			<dt>Nutzung</dt>
			<dd>
				{formatDate(lease.occupancy.start)} – {formatDate(lease.occupancy.end)}
				({lease.occupancy.days} von {lease.period.days} Tagen)
			</dd>
			<dt>Personen</dt>
			<dd>
				{#each lease.persons as entry, index (entry.from)}
					{index > 0 ? ', ' : ''}{pluralize(entry.persons, 'Person', 'Personen')}
					{#if lease.persons.length > 1}
						({formatDate(entry.from)} – {formatDate(entry.to)})
					{/if}
				{/each}
			</dd>
		</dl>

		<div class="table-wrap">
			<table class="table" aria-label="Kosten {unitNames(lease)}">
				<thead>
					<tr>
						<SortHeader sort={lineSort} key="category">Kostenart</SortHeader>
						<SortHeader sort={lineSort} key="total" class="num">Gesamtkosten</SortHeader>
						<SortHeader sort={lineSort} key="key">Umlageschlüssel</SortHeader>
						<SortHeader sort={lineSort} key="amount" class="num">Anteil</SortHeader>
					</tr>
				</thead>
				<tbody>
					{#each lineSort.rows(lease.lines) as line (line.itemId)}
						<tr>
							<td>
								{line.categoryName}
								<span class="muted small">{line.description}</span>
							</td>
							<td class="num">
								{#if line.association}
									<Money cents={line.association.total} />
									<span class="muted small">WEG</span>
									<br /><span class="muted small">Anteil <Money cents={line.itemTotal} /></span>
								{:else}
									<Money cents={line.itemTotal} />
								{/if}
								{#if line.co2}
									<br /><span class="muted small">
										CO₂-Anteil Vermieter {line.co2.landlordPercent} % {line.co2.alreadyDeducted
											? 'bereits abgezogen'
											: '−'}<Money cents={line.co2.landlordAmount} />
									</span>
								{/if}
							</td>
							<td>
								{line.keyName}: {line.keyTotal}
								<br /><span class="muted small">{line.share}</span>
							</td>
							<td class="num"><Money cents={line.amount} /></td>
						</tr>
					{/each}
				</tbody>
				<tfoot>
					<tr>
						<td colspan="3">Kosten gesamt</td>
						<td class="num"><Money cents={lease.costsTotal} /></td>
					</tr>
				</tfoot>
			</table>
		</div>

		<details class="prepayments">
			<summary>
				Geleistete Vorauszahlungen <Money cents={lease.prepaymentsTotal} />
				<span class="muted small">({pluralize(lease.prepayments.length, 'Monat', 'Monate')})</span>
			</summary>
			<div class="table-wrap">
				<table class="table" aria-label="Vorauszahlungen {unitNames(lease)}">
					<thead>
						<tr>
							<SortHeader sort={prepaymentSort} key="period">Monat</SortHeader>
							<SortHeader sort={prepaymentSort} key="charged" class="num">Soll</SortHeader>
							<SortHeader sort={prepaymentSort} key="operating" class="num"
								>Betriebskosten</SortHeader
							>
							<SortHeader sort={prepaymentSort} key="heating" class="num">Heizkosten</SortHeader>
							<SortHeader sort={prepaymentSort} key="amount" class="num">Geleistet</SortHeader>
							<SortHeader sort={prepaymentSort} key="source">Quelle</SortHeader>
						</tr>
					</thead>
					<tbody>
						{#each prepaymentSort.rows(lease.prepayments) as month (month.period)}
							<tr>
								<td>{formatMonth(month.period)}</td>
								<td class="num"><Money cents={month.charged} /></td>
								<td class="num"><Money cents={month.operatingCostPrepayment} /></td>
								<td class="num"><Money cents={month.heatingCostPrepayment} /></td>
								<td class="num"><Money cents={month.amount} /></td>
								<td class="muted small">
									{month.source === 'ledger' ? 'Mietkonto' : 'Miethistorie'}
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		</details>

		<p class="balance">
			<strong>{balanceLabel(effective)}</strong>
			{#if effective !== 0}
				<strong><Money cents={Math.abs(effective)} /></strong>
			{/if}
			<span class="muted small">
				({#if effective !== lease.balance}Rechnerisch <Money cents={lease.balance} /> aus
				{/if}Kosten <Money cents={lease.costsTotal} /> − geleistete Vorauszahlungen <Money
					cents={lease.prepaymentsTotal}
				/>)
			</span>
			{#if lease.unpaidPrepayments > 0}
				<br /><span class="muted small">
					Darin <Money cents={lease.unpaidPrepayments} /> nicht geleistete Vorauszahlungen; sie stehen
					schon als Soll auf dem Mietkonto, gebucht wird nur der Rest.
				</span>
			{/if}
			{#if frozen && frozen.reversedOnDelivery > 0}
				<br /><span class="muted small">
					Um <Money cents={frozen.reversedOnDelivery} /> zugunsten des Mieters berichtigt. Die Abrechnung
					ging nach dem {formatDate(lease.deadline)} zu (§ 556 Abs. 3 BGB).
				</span>
			{:else if effective === 0 && lease.balance > 0}
				<br /><span class="muted small">
					Nicht verlangt: Die Abrechnungsfrist war abgelaufen (§ 556 Abs. 3 BGB).
				</span>
			{:else if effective !== lease.balance}
				<br /><span class="muted small">
					Nach Ablauf der Abrechnungsfrist (§ 556 Abs. 3 BGB) bleibt es beim rechtzeitig
					abgerechneten Ergebnis und den nicht geleisteten Vorauszahlungen.
				</span>
			{/if}
		</p>

		{#if lease.excluded.length > 0}
			<p class="muted small">
				Nicht abgerechnet ({lease.excluded[0].reason}):
				{#each lease.excluded as line, index (line.itemId)}
					{index > 0 ? ', ' : ''}{line.categoryName} <Money cents={line.amount} />
				{/each}
			</p>
		{/if}

		{#if reliefLines.length > 0}
			{const totals = $derived(taxReliefTotals(reliefLines))}
			<details class="prepayments">
				<summary>
					Bescheinigung nach § 35a EStG:
					{#each totals as entry, index (entry.kind)}
						{index > 0 ? ' · ' : ' '}{entry.kind === 'household_service'
							? 'Haushaltsnahe Dienstleistungen'
							: 'Handwerkerleistungen'}
						<Money cents={entry.amount} />
						<span class="muted small">({taxReliefParagraphs[entry.kind]})</span>
					{/each}
				</summary>
				<div class="table-wrap">
					<table class="table" aria-label="Bescheinigung nach § 35a EStG {unitNames(lease)}">
						<thead>
							<tr>
								<th>Kostenart</th>
								<th>Art der Leistung</th>
								<th class="num">Anteil</th>
							</tr>
						</thead>
						<tbody>
							{#each reliefLines as line (line.itemId)}
								<tr>
									<td>
										{line.categoryName}
										{#if line.description !== line.categoryName}
											<span class="muted small">{line.description}</span>
										{/if}
									</td>
									<td>
										{taxReliefLabels[line.taxRelief!.kind]}
										<span class="muted small">({taxReliefParagraphs[line.taxRelief!.kind]})</span>
									</td>
									<td class="num"><Money cents={line.taxRelief!.amount} /></td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			</details>
		{/if}
	</div>
{/snippet}

{#snippet leaseCard(lease: LeaseStatement, filtered: boolean, followLink: boolean)}
	{const portal = $derived(data.portals?.[lease.leaseId])}
	{const frozen = $derived(leaseResult(lease.leaseId))}
	{const effective = $derived(
		draft
			? draftClaim(lease.leaseId)
			: (lease.posted ?? lease.balance) - (frozen?.reversedOnDelivery ?? 0)
	)}
	{const names = $derived(
		lease.namesOneTenant ? tenantNames(lease) : lease.tenants.map(personName).join(', ')
	)}
	{const period = $derived(
		formatDate(lease.occupancy.start) + ' – ' + formatDate(lease.occupancy.end)
	)}
	{const identity = $derived([unitNames(lease), names, period].filter(Boolean).join(' · '))}
	{const recipient = $derived(view.recipients[lease.leaseId])}
	{const showAddress = $derived(draft || lease.recipientConfirmed)}
	{#snippet address()}
		<div class={['recipient small', { review: recipient.reviewReason }]}>
			<strong>Empfänger im PDF</strong> ·
			<RecipientAddress
				{recipient}
				confirmed={lease.recipientConfirmed}
				statementId={statement.id}
				{canEdit}
			/>
		</div>
	{/snippet}
	<section
		class={['lease card', { filtered }]}
		hidden={filtered && !followLink}
		id="vertrag-{lease.leaseId}"
		tabindex="-1"
		aria-label="Mietvertrag {identity}"
	>
		{#if filtered && followLink}
			<span class="small muted">Direkt aufgerufen · außerhalb des Filters</span>
		{/if}
		<LeaseSummary
			leaseId={lease.leaseId}
			{names}
			units={unitNames(lease)}
			{period}
			amount={effective}
			deliveredOn={frozen?.deliveredOn}
			superseded={view.superseded}
		/>
		{#if effective !== lease.balance}
			<span class="small">Betrag nach Ablauf der Abrechnungsfrist · siehe Rechenweg</span>
		{/if}

		{#if !draft && frozen}
			<div id="zustellung-{lease.leaseId}" class="row between lease-actions" tabindex="-1">
				{#if !view.superseded}
					<h4>Zustellung · {identity}</h4>
				{/if}
				<span class="row">
					<PreviewLink
						class="button secondary small"
						href="/betriebskosten/abrechnungen/{statement.id}/pdf/{lease.leaseId}"
						ariaLabel="PDF für {identity}"
						title="Abrechnung {identity}"><Icon name="file" size={14} /> PDF</PreviewLink
					>
					{#if frozen.dueDate}
						<span class="muted small">fällig am {formatDate(frozen.dueDate)}</span>
					{:else if effective > 0}
						<span class="muted small">fällig 30 Tage nach Zustellung</span>
					{/if}
				</span>
				{#snippet deliveryForm()}
					{const pastDeadline = $derived(
						lease.leaseKind === 'residential' &&
							data.today > lease.deadline &&
							!statement.lateApprovalJustified
					)}
					{const initial = $derived(frozen.deliveredOn ?? (pastDeadline ? '' : data.today))}
					{const selected = $derived(deliveryDates[lease.leaseId] ?? initial)}
					{const restores = $derived(frozen.reversedOnDelivery > 0 && selected <= lease.deadline)}
					<form
						method="POST"
						action={page.url.searchParams.get('zustellung') === 'offen'
							? '?/deliver&zustellung=offen'
							: '?/deliver'}
						class="row deliver"
						{@attach enhance(() => async ({ result, update }) => {
							await update();
							if (result.type === 'success') results?.afterDelivery();
						})}
					>
						<input type="hidden" name="leaseId" value={lease.leaseId} />
						<label class="inline">
							zugestellt am
							<input
								type="date"
								name="deliveredOn"
								aria-describedby="mietpartei-{lease.leaseId}"
								defaultValue={initial}
								max={data.today}
								oninput={(event) => (deliveryDates[lease.leaseId] = event.currentTarget.value)}
								aria-label="zugestellt am {identity}"
								required
							/>
						</label>
						{#if pastDeadline}
							<span class="muted small"
								>Tatsächlichen Zugang eintragen. Die Frist endete am {formatDate(
									lease.deadline
								)}.</span
							>
							{#if selected && (restores || (selected > lease.deadline && frozen.reversedOnDelivery === 0 && (statement.correctsId || (lease.posted ?? lease.balance) > lease.unpaidPrepayments)))}
								{#key selected}
									<label class="inline">
										<input type="checkbox" name="confirmDelivery" required />
										{restores
											? 'Zugang geprüft. Die Anpassung auf dem Mietkonto wird zurückgenommen.'
											: 'Zugang geprüft. Eine Nachzahlung kann entfallen oder ein bisheriges Guthaben erhalten bleiben.'}
									</label>
								{/key}
							{/if}
						{/if}
						<button type="submit" class="small"
							>Speichern<span class="sr-only"> · Zugang für {identity}</span></button
						>
					</form>
				{/snippet}
				{#if !view.superseded && canEdit}
					{#if frozen.deliveredOn}
						<details class="modify small" open={keepVisible(lease)}>
							<summary>Zugangsdatum berichtigen<span class="sr-only"> · {identity}</span></summary>
							{@render deliveryForm()}
						</details>
					{:else}
						{@render deliveryForm()}
					{/if}
				{/if}
				{#if !view.superseded && frozen.deliveredOn && frozen.objectionDeadline}
					<span class="muted small">
						Einwendungsfrist bis {formatDate(frozen.objectionDeadline)}
					</span>
				{/if}
			</div>
			{#if frozen.active && !view.superseded && canEdit}
				<HeatingForecast
					basis={prepaymentBasis(lease, frozen.heatingCostModel, frozen.expectsHeating)}
					leaseId={lease.leaseId}
				/>
			{/if}
			{#if frozen.deliveredOn && portal}
				<div class="row small">
					<a
						href="/vertraege/{lease.leaseId}/mieterportal?abrechnung={statement.id}#abrechnung-{statement.id}"
						>Belege und Anliegen im Mieterportal<span class="sr-only"> · {identity}</span></a
					>
					{#if portal.pending}
						<Badge tone="warning"
							>{pluralize(portal.pending, 'offenes Anliegen', 'offene Anliegen')}</Badge
						>
					{/if}
					<span class="muted">
						{#if portal.status === 'expired'}
							Zugangsfrist abgelaufen
						{:else if portal.status === 'missing'}
							Kein Portallink
						{:else}
							Portallink erstellt
						{/if}
						{#if view.superseded}
							· {portal.superseded ? 'Durch Korrektur ersetzt' : 'Letzte zugestellte Fassung'}
						{/if}
					</span>
				</div>
			{/if}
		{:else if draft}
			<div class="row between lease-actions">
				<span class="row">
					<PreviewLink
						class="button secondary small"
						href="/betriebskosten/abrechnungen/{statement.id}/entwurf/{lease.leaseId}?lateApprovalJustified={lateApprovalJustified
							? 1
							: 0}"
						ariaLabel="PDF-Vorschau für {identity}"
						title="Entwurf · Abrechnung {identity}"
						><Icon name="file" size={14} /> PDF-Vorschau</PreviewLink
					>
				</span>
			</div>
		{/if}
		{#if showAddress}{@render address()}{/if}
		<details class="calculation">
			<summary
				>Rechenweg{showAddress ? '' : ' und Empfänger im PDF'}<span class="sr-only">
					· {identity}</span
				></summary
			>
			{#if !showAddress}{@render address()}{/if}
			{@render calculation(lease, effective)}
		</details>
	</section>
{/snippet}

{#if draft}
	<PaymentReview
		leases={result.leases}
		previews={view.paymentPreviews}
		propertyId={view.property.id}
		canManageBanks={canEdit && data.role === 'owner'}
		justified={lateApprovalJustified}
	/>
	<h3 id="freigabe" tabindex="-1">Freigabe</h3>
	{#if data.checks?.periodEnd}
		<p>
			Du kannst erst nach dem {formatDate(data.checks.periodEnd)} freigeben, wenn der Zeitraum beendet
			ist.
		</p>
	{:else if view.blocking.length > 0}
		<p>
			Die Abrechnung kann noch nicht freigegeben werden: {view.blocking[0].message}
		</p>
	{:else if canEdit}
		<ConfirmButton
			action="?/approve"
			label={approveLabel}
			message={approvalMessage}
			tone="primary"
			card={property.late || emptyCredit || reviewLeases.length > 0}
		>
			<input type="hidden" name="recipientVersion" value={view.recipientVersion} />
			{#if reviewLeases.length}
				<p class="late form-wide">
					<strong>Anschriften nach Vertragsende prüfen.</strong> Die Freigabe legt die Anschriften in
					den PDFs fest. Bestätige sie nur, wenn du weißt, wie du die Abrechnung sicher zustellst, etwa
					bei einem Umzug im selben Haus oder bei persönlicher Übergabe.
				</p>
				{#key view.recipientVersion}
					{#each reviewLeases as lease (lease.leaseId)}
						<label class="inline form-wide recipient">
							<input type="checkbox" name="confirmedRecipientIds" value={lease.leaseId} required />
							<span>
								Ich bestätige die Anschrift für {unitNames(lease)} ·
								<RecipientSpelling lines={view.recipients[lease.leaseId].lines} emphasize />
							</span>
						</label>
					{/each}
				{/key}
			{/if}
			<input type="hidden" name="heating" value={statement.heating ?? ''} />
			<input type="hidden" name="roomEvidence" value={statement.roomEvidence ?? ''} />
			{#if property.late}
				<p class="late form-wide">
					Die Abrechnungsfrist ist am {formatDate(property.deadline)} abgelaufen (§ 556 Abs. 3 BGB). Bei
					Wohnraum bleiben offene Vorauszahlungen und rechtzeitig abgerechnete Beträge berücksichtigt.
					Weitere Nachzahlungen kannst du nur verlangen, wenn du die Verspätung nicht zu vertreten hast.
				</p>
				<label class="inline form-wide">
					<input
						type="checkbox"
						name="lateApprovalJustified"
						bind:checked={lateApprovalJustified}
					/>
					Verspätung nicht zu vertreten
				</label>
			{/if}
			{#if view.reviewPreviousDelivery && view.corrects}
				<p class="late form-wide">
					In <a href="/betriebskosten/abrechnungen/{view.corrects.id}"
						>Version {view.corrects.version}</a
					>
					fehlen Zustelldaten. Trage dort vor der Freigabe alle bekannten Daten ein. Danach kannst du
					diese Version nicht mehr ändern. Nur rechtzeitig zugestellte Abrechnungen zählen für die Korrektur.
				</p>
				<label class="inline form-wide">
					<input type="checkbox" name="previousDeliveriesConfirmed" required />
					Ich habe alle bekannten Zustelldaten der vorherigen Version eingetragen.
				</label>
			{/if}
			{#if emptyCredit}
				<p class="late form-wide">
					Für diesen Zeitraum gibt es keine Belege.
					{#if property.guthaben > 0}
						Die Freigabe bucht ein Guthaben von {formatCents(property.guthaben)}.
					{/if}
					{#if unpaidAdvances > 0}
						Die Freigabe verrechnet offene Vorauszahlungen von {formatCents(unpaidAdvances)}.
					{/if}
					Prüfe den Zeitraum und ergänze fehlende Belege.
				</p>
				<label class="inline form-wide"
					><input name="emptyConfirmed" type="checkbox" required />Ich habe geprüft, dass für diesen
					Zeitraum keine Kosten abzurechnen sind.</label
				>
			{/if}
			{#if property.late || emptyCredit}
				<label class="form-wide">
					Begründung
					<textarea
						name="note"
						required={emptyCredit}
						aria-invalid={errors?.note ? 'true' : undefined}></textarea>
					{#if errors?.note}<span class="error">{errors.note}</span>{/if}
				</label>
			{/if}
		</ConfirmButton>
	{/if}
	<p class="small muted">
		Die Freigabe friert die Ergebnisse ein und bucht je Mietvertrag eine Sollstellung. Nachzahlungen
		sind 30 Tage nach Zugang beim Mieter fällig, sobald du das Zustelldatum einträgst; Guthaben 30
		Tage nach der Freigabe.
	</p>
	{#if canEdit}
		<ConfirmButton
			action="?/delete"
			label="Entwurf löschen"
			message="Diesen Entwurf löschen? Belege und Zählerstände bleiben erhalten."
		/>
	{/if}
{:else}
	{#if !view.superseded && data.role === 'owner' && view.leaseResults.some((row) => row.balance < 0)}
		<p>
			<a class="button secondary small" href="/bank/sepa?abrechnung={statement.id}">
				<Icon name="download" size={14} /> Guthaben als SEPA-XML
			</a>
		</p>
	{/if}
	{#if !view.correctedBy && canEdit}
		<h3>Korrektur</h3>
		<p class="small muted">
			Eine Korrektur erstellt einen neuen Entwurf mit den aktuellen Belegen und Zählerständen; ihre
			Freigabe storniert die Buchungen dieser Version.
		</p>
		<form method="POST" action="?/correct" {@attach enhance()}>
			<button type="submit" class="secondary">Korrektur erstellen</button>
		</form>
	{/if}
{/if}

<style>
	.heating {
		margin-block: 1.5rem;
		overflow-wrap: anywhere;
	}
	.heating h3 {
		margin: 0;
	}
	.heating details {
		margin-top: 0.75rem;
	}
	.heating summary {
		cursor: pointer;
	}
	.heating p:last-child {
		margin-bottom: 0;
	}
	.toolbar {
		justify-content: space-between;
		margin-bottom: 0.75rem;
	}
	.version {
		gap: 0.5rem;
	}
	.statement-title {
		margin: 0;
		overflow-wrap: anywhere;
	}
	.period {
		margin: 0.25rem 0 0.75rem;
	}
	.steps {
		gap: 0.5rem 1rem;
	}
	.expired {
		color: var(--color-danger);
	}
	.lease,
	.breakdown {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 0.75rem;
	}
	.lease,
	.approval-result,
	#pruefung,
	#zahlungen,
	#freigabe,
	#kosten {
		scroll-margin-block-start: calc(var(--header-height) + 0.5rem);
	}
	.lease {
		margin: 0.75rem 0;
		padding: 1rem 1.25rem;
		overflow-wrap: anywhere;
	}
	/* A link from Aufgaben must reach the right delivery even with an active filter. */
	.lease[hidden],
	.lease.filtered:not(:target):not(:has(:target)) {
		display: none;
	}
	.lease:target,
	.lease:has(:target) {
		border-color: var(--color-text);
	}
	.review {
		padding: 0.75rem;
		background: var(--color-subtle);
		border-inline-start: 0.3rem solid var(--color-highlight);
	}
	.calculation > summary,
	.property > summary {
		font-weight: 500;
		cursor: pointer;
	}
	.calculation[open] > summary,
	.property[open] > summary,
	.calculation .recipient {
		margin-bottom: 0.75rem;
	}
	.property {
		margin-bottom: 1.5rem;
	}
	#pruefung {
		margin-top: 1.5rem;
	}
	.receipts-head h3 {
		margin: 0;
	}
	.receipts-head {
		justify-content: space-between;
		margin: 1.75rem 0 0.75rem;
	}
	dl.details {
		display: grid;
		grid-template-columns: max-content 1fr;
		gap: 0.25rem 1rem;
		margin: 0;
		font-size: var(--text-base);
	}
	dl.details dt {
		color: var(--color-muted);
	}
	dl.details dd {
		margin: 0;
	}
	.recipient {
		overflow-wrap: anywhere;
	}
	@media (max-width: 40rem) {
		.lease {
			padding: 1rem;
			gap: 0.5rem;
		}
		dl.details {
			grid-template-columns: minmax(0, 1fr);
		}
	}
	.prepayments summary {
		cursor: pointer;
	}
	.prepayments .table-wrap {
		margin-top: 0.5rem;
	}
	.balance {
		margin: 0;
		font-size: var(--text-lg);
	}
	.lease-actions {
		scroll-margin-block-start: var(--header-height);
		border-top: 1px solid var(--color-border);
		padding-top: 0.75rem;
	}
	.lease-actions h4 {
		flex-basis: 100%;
		margin: 0;
		overflow-wrap: anywhere;
	}
	.lease-actions:not(:target) h4 {
		display: none;
	}
	.deliver label {
		font-weight: 400;
	}
	.modify summary {
		cursor: pointer;
	}
	.modify[open] {
		flex-basis: 100%;
	}
	.deliver button {
		align-self: center;
	}
	.deliver input {
		width: auto;
	}
	.lease-actions,
	.deliver {
		justify-content: space-between;
	}
	.deliver {
		gap: 0.5rem;
	}
	@media (max-width: 40rem) {
		.lease-actions,
		.lease-actions > .row {
			gap: 0.25rem 1rem;
		}
		.deliver {
			width: 100%;
		}
		.deliver input[type='date'] {
			padding-inline: 0.4rem;
		}
		.deliver label.inline {
			gap: 0.25rem;
			align-items: center;
			flex-wrap: wrap;
		}
	}
	.late {
		margin: 0;
	}
</style>
