<script lang="ts">
	import { instalmentReviewHref } from '#lib/arrears-summary.ts';
	import RentAccount from '#lib/components/RentAccount.svelte';
	import { page } from '$app/state';
	import { untrack } from 'svelte';
	import Alert from '#lib/components/Alert.svelte';
	import Badge from '#lib/components/Badge.svelte';
	import LeaseStatus from '#lib/components/LeaseStatus.svelte';
	import Balance from '#lib/components/Balance.svelte';
	import DeleteSection from '#lib/components/DeleteSection.svelte';
	import FormDialog from '#lib/components/FormDialog.svelte';
	import Field from '#lib/components/Field.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import Money from '#lib/components/Money.svelte';
	import PreviewLink from '#lib/components/PreviewLink.svelte';
	import SortHeader from '#lib/components/SortHeader.svelte';
	import { formatDate, formatMonth, isIsoDate } from '#lib/dates.ts';
	import { leaseTenantName } from '#lib/domain/addressee.ts';
	import { formatIndexValue, formatPercent } from '#lib/domain/index-rent.ts';
	import { proposedEndDate } from '#lib/domain/lease-end.ts';
	import { personName } from '#lib/format.ts';
	import {
		heatingCostModelLabels,
		heatingCostValueLabels,
		leaseKindLabels,
		letterLanguageLabels,
		operatingCostModelLabels,
		operatingCostValueLabels,
		rentModelLabels,
		terminatedByLabels
	} from '#lib/labels.ts';
	import { byDate, byNumber, byText, TableSort } from '#lib/table-sort.svelte.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const lease = $derived(data.lease);
	// ?neu=eintritt, ?neu=personen and ?neu=kuendigung open the dialog of that step; it stays open
	// while the server refuses the input.
	const creating = $derived(form?.which && !form.errors ? null : page.url.searchParams.get('neu'));
	const personsForm = $derived(form?.which === 'persons' && form.errors ? form : undefined);
	const endForm = $derived(form?.which === 'end' && form.errors ? form : undefined);
	const editPersonsForm = $derived(form?.which === 'editPersons' && form.errors ? form : undefined);
	const addPartyForm = $derived(form?.which === 'addParty' && form.errors ? form : undefined);
	const editPartyForm = $derived(form?.which === 'editParty' && form.errors ? form : undefined);
	const partyValues = $derived(
		editPartyForm?.values ??
			(data.editingParty && {
				joinedOn: data.editingParty.joinedOn ?? '',
				leftOn: data.editingParty.leftOn ?? ''
			})
	);
	// The parties in the order they joined; those from the start first.
	const parties = $derived(
		[...lease.parties].sort((a, b) => (a.joinedOn ?? '').localeCompare(b.joinedOn ?? ''))
	);
	const changedParties = $derived(lease.parties.some((party) => party.joinedOn || party.leftOn));
	// After a refused save the typed values win; otherwise the dialog shows the row as stored.
	const editValues = $derived(
		editPersonsForm?.values ??
			(data.editing && {
				validFrom: data.editing.validFrom,
				persons: String(data.editing.persons),
				note: data.editing.note ?? ''
			})
	);
	const endValues = $derived(endForm?.values ?? data.endProposal);
	const personSort = new TableSort<PageProps['data']['persons'][number]>({
		from: byDate((row) => row.validFrom),
		persons: byNumber((row) => row.persons),
		note: byText((row) => row.note)
	});
	const terminators = Object.entries(terminatedByLabels) as [
		keyof typeof terminatedByLabels,
		string
	][];

	// "Vertrag beenden": the end date follows the receipt date and the party (§ 573c / § 580a
	// BGB) until it is typed over; changing either input proposes it again. The action checks it.
	// A value typed before hydration reaches the bound state, so the proposal follows it too.
	let endAt = $state(untrack(() => endValues.terminatedAt ?? ''));
	let endBy = $state(untrack(() => endValues.terminatedBy ?? 'tenant'));
	let endTyped = $state<string | undefined>(untrack(() => endForm?.values.endDate));
	const earliestEnd = $derived(
		isIsoDate(endAt) && (endBy === 'tenant' || endBy === 'landlord')
			? proposedEndDate({
					kind: lease.kind,
					startDate: lease.startDate,
					terminatedAt: endAt,
					terminatedBy: endBy,
					state: lease.property.state
				})
			: undefined
	);
	const endOn = $derived(endTyped ?? earliestEnd ?? endValues.endDate ?? '');
	function proposeEnd() {
		endTyped = undefined;
	}
	const law = $derived(lease.kind === 'commercial' ? '§ 580a Abs. 2 BGB' : '§ 573c BGB');
</script>

<!-- The heading, tenants and tab bar come from +layout.svelte; this page is the "Übersicht" tab. -->
<div class="toolbar">
	<a href="/vertraege/{lease.id}/bearbeiten" class="button">Bearbeiten</a>
	<LeaseStatus status={lease.active ? 'active' : lease.upcoming ? 'upcoming' : 'ended'} />
</div>

{#if form?.message}
	<Alert tone="danger"><p>{form.message}</p></Alert>
{/if}

<h2>Vertrag</h2>
<dl class="details">
	<dt>Einheiten</dt>
	<dd>
		<a href="/objekte/{lease.property.id}/einheiten/{lease.unit.id}">{lease.unit.name}</a> ·
		<a href="/objekte/{lease.property.id}">{lease.property.name}</a>
		{#each lease.extraUnits as unit (unit.id)}
			, <a href="/objekte/{unit.propertyId}/einheiten/{unit.id}">{unit.name}</a>
		{/each}
	</dd>
	<dt>Mieter</dt>
	<dd>
		{#each lease.tenants as tenant, index (tenant.id)}
			{#if index > 0},
			{/if}<a href="/mieter/{tenant.id}">{personName(tenant)}</a>
		{:else}
			–
		{/each}
	</dd>
	<dt>Laufzeit</dt>
	<dd>
		seit {formatDate(lease.startDate)}{lease.endDate
			? ` bis ${formatDate(lease.endDate)}`
			: ', unbefristet'}
	</dd>
	<dt>Art</dt>
	<dd>{leaseKindLabels[lease.kind]}</dd>
	<dt>Mietmodell</dt>
	<dd>{rentModelLabels[lease.rentModel]}</dd>
	<dt>Betriebskosten</dt>
	<dd>{operatingCostModelLabels[lease.operatingCostModel]}</dd>
	<dt>Heizkosten</dt>
	<dd>
		{heatingCostModelLabels[lease.heatingCostModel]}
		{#if lease.heatingCostModel === 'tenant_contract'}
			· <a href="/vertraege/{lease.id}/co2">CO₂-Kosten aufteilen</a>
		{/if}
	</dd>
	<dt>Fälligkeit</dt>
	<dd>am {lease.rentDueDay}. Werktag des Monats</dd>
	<dt>Mietkonto führen ab</dt>
	<dd>{formatDate(lease.ledgerStart ?? lease.startDate)}</dd>
	{#if lease.rentModel === 'indexed' && lease.indexBaseMonth}
		<dt>Indexbasis</dt>
		<dd>
			{formatMonth(lease.indexBaseMonth)}{#if lease.indexBaseValue !== null}: {formatIndexValue(
					lease.indexBaseValue
				)} (Basisjahr {lease.indexBaseYear}){/if}
		</dd>
		{#if lease.indexThresholdPercent !== null}
			<dt>Erinnerung ab</dt>
			<dd>{formatPercent(lease.indexThresholdPercent)} Indexsteigerung</dd>
		{/if}
	{/if}
	{#if lease.letterLanguage !== 'de'}
		<dt>Sprache für Schreiben</dt>
		<dd>{letterLanguageLabels[lease.letterLanguage]}</dd>
	{/if}
	{#if lease.notes}
		<dt>Notizen</dt>
		<dd class="notes">{lease.notes}</dd>
	{/if}
</dl>

{#if data.banks}
	<RentAccount
		banks={data.banks}
		selected={lease.rentBankAccountId}
		inherited={lease.property.rentBankAccountId}
	/>
{/if}

<h2>Vertragsparteien</h2>
<div class="table-wrap">
	<table class="table" aria-label="Vertragsparteien">
		<thead>
			<tr>
				<th>Mieter</th>
				<th>Eingetreten</th>
				<th>Ausgetreten</th>
				<th class="actions"><span class="visually-hidden">Aktionen</span></th>
			</tr>
		</thead>
		<tbody>
			{#each parties as party (party.tenant.id)}
				<tr>
					<td>
						<a href="/mieter/{party.tenant.id}">{personName(party.tenant)}</a>
						{#if lease.parties.length > 1 && (party.tenant.isMainTenant ?? party.tenant.id === lease.tenants[0]?.id)}<Badge
								tone="info">Hauptmieter</Badge
							>{/if}
						{#if party.tenant.isContact}<Badge tone="info">Ansprechpartner</Badge>{/if}
					</td>
					<td>{party.joinedOn ? formatDate(party.joinedOn) : 'bei Vertragsbeginn'}</td>
					<td>{party.leftOn ? formatDate(party.leftOn) : '–'}</td>
					<td class="actions">
						<a
							href="?mieter={party.tenant.id}"
							data-sveltekit-reset="false"
							class="button secondary small">Ein-/Austritt</a
						>
					</td>
				</tr>
			{/each}
		</tbody>
	</table>
</div>
<p class="muted small">
	{#if lease.parties.length > 1}
		Briefe und Abrechnungen nennen {leaseTenantName(lease.tenants)}. Die Hauptmieter und den
		Ansprechpartner legst du unter „Bearbeiten“ fest.
	{/if}
	{#if changedParties}
		Sie gehen an die Mieter, die heute Vertragspartei sind.
	{/if}
	Tritt ein Mieter aus dem Vertrag aus oder ein neuer ein (Nachtrag zum Mietvertrag), trag hier das Datum
	ein; so bleibt erkennbar, wer an einem früheren Tag Vertragspartei war.
</p>
{#if data.joinable.length > 0 && !lease.terminatedAt}
	<p>
		<a href="?neu=eintritt" data-sveltekit-reset="false" class="button secondary small"
			>Eintritt eines Mieters eintragen</a
		>
	</p>
	{#if creating === 'eintritt'}
		<FormDialog
			title="Eintritt eines Mieters eintragen"
			action="?/addParty"
			submitLabel="Mieter hinzufügen"
			close="/vertraege/{lease.id}"
		>
			<Field label="Mieter tritt ein" error={addPartyForm?.errors.tenantId}>
				<select
					name="tenantId"
					aria-invalid={addPartyForm?.errors.tenantId ? 'true' : undefined}
					required
				>
					<option value="">Bitte wählen</option>
					{#each data.joinable as tenant (tenant.id)}
						<option value={tenant.id} selected={addPartyForm?.values.tenantId === tenant.id}
							>{personName(tenant)}</option
						>
					{/each}
				</select>
			</Field>
			<Field
				label="Eingetreten am (optional)"
				error={addPartyForm?.errors.joinedOn}
				hint="Leer, wenn der Mieter von Anfang an Vertragspartei war."
			>
				<input
					name="joinedOn"
					type="date"
					defaultValue={addPartyForm?.values.joinedOn ?? ''}
					aria-invalid={addPartyForm?.errors.joinedOn ? 'true' : undefined}
				/>
			</Field>
		</FormDialog>
	{/if}
{/if}

<h2>Aktuelle Miete</h2>
<dl class="details" aria-label="Aktuelle Miete">
	<!-- The Kaltmiete without a garage rented with the unit; the garage stands on its own line. -->
	<dt>Kaltmiete</dt>
	<dd><Money cents={data.currentRent.baseRent - data.currentRent.parkingRent} /></dd>
	{#if data.currentRent.parkingRent > 0}
		<dt>Garage/Stellplatz</dt>
		<dd><Money cents={data.currentRent.parkingRent} /></dd>
	{/if}
	{#if lease.operatingCostModel !== 'inclusive' || data.currentRent.operatingCostPrepayment !== 0}
		<dt>{operatingCostValueLabels[lease.operatingCostModel]}</dt>
		<dd><Money cents={data.currentRent.operatingCostPrepayment} /></dd>
	{/if}
	{#if lease.heatingCostModel !== 'tenant_contract' || data.currentRent.heatingCostPrepayment !== 0}
		<dt>{heatingCostValueLabels[lease.heatingCostModel]}</dt>
		<dd><Money cents={data.currentRent.heatingCostPrepayment} /></dd>
	{/if}
	<dt>Gesamtmiete</dt>
	<dd><strong><Money cents={data.currentRent.total} /></strong></dd>
</dl>
<p><a href="/vertraege/{lease.id}/miethoehe">Miethöhe und Änderungen</a></p>

<h2>Saldo</h2>
<p aria-label="Saldo">
	<strong
		><Balance
			cents={data.balance}
			overdue={data.overdue > 0 && (!data.instalmentActive || data.overdue === data.balance)}
			provisional={data.instalmentReview}
			label
		/></strong
	>
	{#if data.instalmentReview}
		· <a href={instalmentReviewHref(lease.id)}>Ratenvereinbarung prüfen</a>
	{:else}
		· <a href="/vertraege/{lease.id}/mietkonto">Mietkonto</a>
	{/if}
</p>

{#if data.showDeposit}
	<h2>Kaution</h2>
	<p aria-label="Kaution">
		Vereinbart <strong><Money cents={lease.securityDeposit} /></strong>, erhalten
		<strong><Money cents={data.deposit.received} /></strong>{#if data.deposit.outstanding > 0},
			offen <Money cents={data.deposit.outstanding} />{/if}
		· <a href="/vertraege/{lease.id}/kaution">Kaution</a>
	</p>
{/if}

<!-- The head count only feeds cost allocation by persons; a parking space has none. -->
{#if lease.kind !== 'parking'}
	<h2>Personen</h2>
	<div class="table-wrap">
		<table class="table" aria-label="Personenstand">
			<thead>
				<tr>
					<SortHeader sort={personSort} key="from">Ab</SortHeader>
					<SortHeader sort={personSort} key="persons" class="num">Personen</SortHeader>
					<SortHeader sort={personSort} key="note">Notiz</SortHeader>
				</tr>
			</thead>
			<tbody>
				{#each personSort.rows(data.persons) as row (row.id)}
					<tr>
						<td>
							<!-- Only later rows open in the dialog: the first one belongs to the lease. -->
							{#if row.id !== data.persons[0].id}
								<a href="?bearbeiten={row.id}" data-sveltekit-reset="false"
									>{formatDate(row.validFrom)}</a
								>
							{:else}
								{formatDate(row.validFrom)}
							{/if}
						</td>
						<td class="num">{row.persons}</td>
						<td>{row.note ?? ''}</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
	<p>
		<a href="?neu=personen" data-sveltekit-reset="false" class="button secondary small"
			>Personenstand ändern</a
		>
	</p>
	{#if creating === 'personen'}
		<FormDialog
			title="Personenstand ändern"
			action="?/addPersons"
			submitLabel="Personenstand eintragen"
			close="/vertraege/{lease.id}"
		>
			{@render personsFields(personsForm?.values ?? {}, personsForm?.errors ?? {})}
		</FormDialog>
	{/if}
{/if}

<h2>Vertragsende</h2>
{#if lease.terminatedAt && lease.terminatedBy}
	<dl class="details" aria-label="Kündigung">
		<dt>Kündigung erhalten am</dt>
		<dd>{formatDate(lease.terminatedAt)} {terminatedByLabels[lease.terminatedBy]}</dd>
		<dt>Vertragsende</dt>
		<dd>{lease.endDate ? formatDate(lease.endDate) : '–'}</dd>
	</dl>
{:else if lease.endDate}
	<p>Der Vertrag endet am {formatDate(lease.endDate)}.</p>
{/if}
<!-- Leases are not archived; this tells where an ended one goes and what can be archived instead. -->
{#if lease.endDate && !lease.active && !lease.upcoming}
	<p class="muted small">
		Der Vertrag steht unter <a href="/vertraege">Mietverträge</a> zugeklappt bei „Beendet“. Mietkonto,
		Abrechnungen und Dokumente bleiben erhalten. Ausgezogene Mieter archivierst du auf ihrer Seite.
	</p>
{:else if lease.endDate}
	<p class="muted small">
		Ab dem Tag nach dem Vertragsende steht der Vertrag unter Mietverträge zugeklappt bei „Beendet“.
		Mietkonto, Abrechnungen und Dokumente bleiben erhalten.
	</p>
{:else}
	<p class="muted small">
		Einen Mietvertrag archivierst du nicht, du beendest ihn: Trag die Kündigung ein. Nach dem
		Vertragsende steht er unter Mietverträge zugeklappt bei „Beendet“, Mietkonto, Abrechnungen und
		Dokumente bleiben erhalten.
	</p>
{/if}
{#if data.deadlines}
	{#if data.deadlines.readMeters || data.deadlines.settleDeposit || data.deadlines.statements.length}
		<ul class="deadlines" aria-label="Fristen">
			{#if data.deadlines.readMeters}
				<li>Zählerstände ablesen am {formatDate(data.deadlines.readMeters)}</li>
			{/if}
			{#if data.deadlines.settleDeposit}
				<li>Kaution abrechnen bis {formatDate(data.deadlines.settleDeposit)} (Richtwert)</li>
			{/if}
			{#each data.deadlines.statements as statement (statement.propertyId)}
				{#if statement.deadline}
					<li>
						Betriebskostenabrechnung bis {formatDate(statement.deadline)}{lease.extraUnits.length
							? ' · ' + statement.units.join(', ')
							: ''}
					</li>
				{/if}
			{/each}
		</ul>
	{/if}
	<p>
		<a class="button secondary" href="/vertraege/{lease.id}/mieterwechsel"
			>Mieterwechsel planen und prüfen</a
		>
	</p>
{/if}
{#if !lease.terminatedAt}
	<!-- Behind a button and a question: ending a lease is rare, and an open form invites a slip. -->
	<p>
		<a href="?neu=kuendigung" data-sveltekit-reset="false" class="button secondary small"
			>Kündigung eintragen</a
		>
	</p>
	{#if creating === 'kuendigung'}
		<FormDialog
			title="Kündigung eintragen"
			action="?/end"
			submitLabel="Vertrag beenden"
			submitMessage="Den Vertrag wirklich zu diesem Datum beenden? Die Sollstellungen nach dem Vertragsende entfallen."
			close="/vertraege/{lease.id}"
		>
			<p class="form-wide muted small end-note">
				{#if lease.kind === 'commercial'}
					Das Vertragsende folgt § 580a Abs. 2 BGB: Eine Kündigung, die bis zum dritten Werktag
					eines Quartals eingeht, beendet den Vertrag zum Ende des nächsten Quartals.
				{:else}
					Das Vertragsende folgt § 573c BGB: Eine Kündigung, die bis zum dritten Werktag eines
					Monats eingeht (der Samstag zählt mit, bundesweite Feiertage nicht), beendet den Vertrag
					zum Ende des übernächsten Monats. Bei einer Kündigung durch den Vermieter verlängert sich
					die Frist nach fünf und acht Jahren Mietdauer um drei und sechs Monate.
				{/if}
				Das Datum passt sich an, wenn du Eingang oder Partei änderst.
			</p>
			<Field label="Kündigung erhalten am" error={endForm?.errors.terminatedAt}>
				<input
					name="terminatedAt"
					type="date"
					bind:value={endAt}
					oninput={proposeEnd}
					aria-invalid={endForm?.errors.terminatedAt ? 'true' : undefined}
					required
				/>
			</Field>
			<Field label="Gekündigt" error={endForm?.errors.terminatedBy}>
				<select
					name="terminatedBy"
					bind:value={endBy}
					onchange={proposeEnd}
					aria-invalid={endForm?.errors.terminatedBy ? 'true' : undefined}
				>
					{#each terminators as [party, label] (party)}
						<option value={party}>{label}</option>
					{/each}
				</select>
			</Field>
			<Field
				label="Vertragsende"
				error={endForm?.errors.endDate}
				note={earliestEnd ? `Nach ${law} frühestens am ${formatDate(earliestEnd)}.` : undefined}
			>
				<input
					name="endDate"
					type="date"
					value={endOn}
					oninput={(event) => (endTyped = event.currentTarget.value)}
					aria-invalid={endForm?.errors.endDate ? 'true' : undefined}
					required
				/>
			</Field>
			<label class="inline form-wide">
				<input
					type="checkbox"
					name="earlyEndAgreed"
					defaultChecked={endForm?.values.earlyEndAgreed === 'on'}
				/>
				Früheres Ende vereinbart (Aufhebungsvertrag)
			</label>
		</FormDialog>
	{/if}
{/if}

<h2>Bescheinigungen</h2>
{#if !data.landlordComplete}
	<Alert tone="warning">
		<p>
			Bitte ergänze Name und Anschrift des Vermieters unter <a href="/einstellungen"
				>Einstellungen → Profil</a
			>, damit die Bescheinigungen vollständig ausgefüllt werden.
		</p>
	</Alert>
{/if}
{#if lease.startDate > data.today}
	<Alert tone="warning">
		<p>
			Der Mietbeginn liegt am {formatDate(lease.startDate)}. Bis dahin weist die
			Mietschuldenfreiheitsbescheinigung ausdrücklich aus, dass das Mietverhältnis noch nicht
			begonnen hat.
		</p>
	</Alert>
{:else if data.instalmentReview}
	<Alert tone="warning">
		<p>
			Eine Ratenvereinbarung ist ungeklärt. Die Mietschuldenfreiheitsbescheinigung weist daher den
			vorläufigen Stand aus und bestätigt keine Mietschuldenfreiheit.
		</p>
	</Alert>
{:else if data.overdue > 0}
	<Alert tone="warning">
		<p>
			Es besteht ein offener Mietrückstand von <Money cents={data.overdue} />. Die
			Mietschuldenfreiheitsbescheinigung weist diesen Rückstand ausdrücklich aus statt
			Schuldenfreiheit zu bestätigen.
		</p>
	</Alert>
{:else if data.instalmentActive}
	<Alert tone="warning">
		<p>
			Es läuft eine aktive Ratenvereinbarung. Die Mietschuldenfreiheitsbescheinigung bestätigt keine
			uneingeschränkte Schuldenfreiheit.
		</p>
	</Alert>
{/if}
{#if lease.ledgerStart && lease.ledgerStart > lease.startDate}
	<p class="muted small">
		Hinweis: Das Mietkonto wird ab {formatDate(lease.ledgerStart)} geführt (Vertragsbeginn: {formatDate(
			lease.startDate
		)}). Die Mietschuldenfreiheitsbescheinigung vermerkt dies entsprechend.
	</p>
{/if}
<div class="certificates">
	{#if lease.kind === 'residential'}
		<PreviewLink
			href="/vertraege/{lease.id}/bescheinigungen/wohnungsgeber?art=einzug"
			title="Wohnungsgeberbestätigung (Einzug)"
			class="button secondary"
		>
			<Icon name="file" size={14} /> Wohnungsgeberbestätigung (Einzug)
		</PreviewLink>
	{/if}
	{#if lease.endDate}
		{#if lease.kind === 'residential'}
			<PreviewLink
				href="/vertraege/{lease.id}/bescheinigungen/wohnungsgeber?art=auszug"
				title="Auszugsbestätigung (freiwillig)"
				class="button secondary"
			>
				<Icon name="file" size={14} /> Auszugsbestätigung
			</PreviewLink>
		{/if}
		<PreviewLink
			href="/vertraege/{lease.id}/bescheinigungen/kuendigung"
			title="{lease.terminatedBy
				? 'Kündigungsbestätigung'
				: 'Bestätigung des Vertragsendes'} zum {formatDate(lease.endDate)}"
			class="button secondary"
		>
			<Icon name="file" size={14} />
			{lease.terminatedBy ? 'Kündigungsbestätigung' : 'Bestätigung des Vertragsendes'}
		</PreviewLink>
	{/if}
	<PreviewLink
		href="/vertraege/{lease.id}/bescheinigungen/mietschuldenfreiheit"
		title="Mietschuldenfreiheitsbescheinigung"
		class="button secondary"
	>
		<Icon name="file" size={14} /> Mietschuldenfreiheitsbescheinigung
	</PreviewLink>
</div>
{#if lease.kind === 'residential'}
	<details class="certificate-options">
		<summary>Wohnungsgeber- oder Auszugsbestätigung anpassen</summary>
		<form
			method="GET"
			action="/vertraege/{lease.id}/bescheinigungen/wohnungsgeber"
			target="_blank"
			class="card form"
		>
			<Field label="Art">
				<select name="art">
					<option value="einzug">Wohnungsgeberbestätigung (Einzug, § 19 BMG)</option>
					{#if lease.endDate}
						<option value="auszug">Auszugsbestätigung (freiwillig)</option>
					{/if}
				</select>
			</Field>
			<Field label="Tatsächliches Ein- bzw. Auszugsdatum (optional)">
				<input name="datum" type="date" />
			</Field>
			<Field label="Wohnungsgeber ist Eigentümer">
				<select name="eigentuemer">
					<option value="1">Ja</option>
					<option value="0">Nein (abweichender Eigentümer)</option>
				</select>
			</Field>
			<Field label="Name und Anschrift des Eigentümers (falls abweichend)">
				<input
					name="eigentuemerName"
					maxlength="300"
					placeholder="z. B. Erika Beispiel, Hauptstr. 1, 12345 Berlin"
				/>
			</Field>
			<div class="form-wide">
				<Field
					label="Weitere ein- oder ausziehende Personen (optional)"
					hint="Mit Komma oder Zeilenumbruch trennen; leer lässt bei Bedarf Zeilen frei."
				>
					<textarea name="personen" rows="2" maxlength="500"></textarea>
				</Field>
			</div>
			<div class="form-actions">
				<button type="submit" class="secondary">PDF mit Angaben öffnen</button>
			</div>
		</form>
	</details>
{/if}
<p class="muted small">
	Die Bescheinigungen werden als DIN-5008-PDF vorausgefüllt und im Browser geöffnet oder
	heruntergeladen. Prüfe die Angaben vor der Unterschrift.
</p>

<DeleteSection
	heading="Löschen"
	label="Mietvertrag löschen"
	question="Mietvertrag {lease.unit.name} · {lease.property.name} löschen?"
	check={data.deletion}
	error={form && 'deleteError' in form ? form.deleteError : undefined}
/>

{#snippet personsFields(values: Record<string, string>, errors: Partial<Record<string, string>>)}
	<Field label="Personen ab Datum" error={errors.validFrom}>
		<input
			name="validFrom"
			type="date"
			defaultValue={values.validFrom ?? ''}
			aria-invalid={errors.validFrom ? 'true' : undefined}
			required
		/>
	</Field>
	<Field label="Personen" error={errors.persons}>
		<input
			name="persons"
			type="number"
			min="0"
			max="20"
			defaultValue={values.persons ?? ''}
			aria-invalid={errors.persons ? 'true' : undefined}
			required
		/>
	</Field>
	<Field label="Notiz (optional)" error={errors.note}>
		<input name="note" defaultValue={values.note ?? ''} />
	</Field>
{/snippet}

{#if data.editing && editValues}
	{#key data.editing.id}
		<FormDialog
			title="Personenstand bearbeiten"
			action="?/updatePersons"
			deleteAction="?/deletePersons"
			deleteMessage="Personenstand ab {formatDate(data.editing.validFrom)} wirklich entfernen?"
			close="/vertraege/{lease.id}"
			error={form && 'message' in form ? form.message : undefined}
		>
			<input type="hidden" name="rowId" value={data.editing.id} />
			{@render personsFields(editValues, editPersonsForm?.errors ?? {})}
		</FormDialog>
	{/key}
{/if}

{#if data.editingParty && partyValues}
	{#key data.editingParty.tenant.id}
		<FormDialog
			title="{personName(data.editingParty.tenant)}: Ein- und Austritt"
			action="?/updateParty"
			close="/vertraege/{lease.id}"
		>
			<input type="hidden" name="tenantId" value={data.editingParty.tenant.id} />
			<Field
				label="Eingetreten am (optional)"
				error={editPartyForm?.errors.joinedOn}
				hint="Leer: von Vertragsbeginn an."
			>
				<input
					name="joinedOn"
					type="date"
					defaultValue={partyValues.joinedOn}
					aria-invalid={editPartyForm?.errors.joinedOn ? 'true' : undefined}
				/>
			</Field>
			<Field
				label="Ausgetreten am (optional)"
				error={editPartyForm?.errors.leftOn}
				hint="Der letzte Tag als Vertragspartei; leer: bis Vertragsende."
			>
				<input
					name="leftOn"
					type="date"
					defaultValue={partyValues.leftOn}
					aria-invalid={editPartyForm?.errors.leftOn ? 'true' : undefined}
				/>
			</Field>
			<p class="muted small form-wide">
				Wer versehentlich eingetragen wurde, entfernst du unter „Bearbeiten“; ein Austritt bleibt
				mit Datum im Vertrag stehen.
			</p>
		</FormDialog>
	{/key}
{/if}

<style>
	.notes {
		white-space: pre-line;
	}
	.deadlines {
		margin: 0 0 1rem;
		padding-left: 1.25rem;
	}
	.end-note {
		margin: 0;
	}
	.certificates {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
		margin-bottom: 0.5rem;
	}
	.certificate-options {
		margin-bottom: 0.75rem;
	}
	.certificate-options summary {
		cursor: pointer;
		font-size: var(--text-sm);
		font-weight: 500;
		margin-bottom: 0.5rem;
	}
</style>
