<script lang="ts">
	import Field from '#lib/components/Field.svelte';
	import { enhance } from '$app/forms';
	import { afterNavigate } from '$app/navigation';
	import Alert from '#lib/components/Alert.svelte';
	import Badge from '#lib/components/Badge.svelte';
	import ConfirmButton from '#lib/components/ConfirmButton.svelte';
	import CostItemForm from '#lib/components/CostItemForm.svelte';
	import DocumentLink from '#lib/components/DocumentLink.svelte';
	import Money from '#lib/components/Money.svelte';
	import PreviewLink from '#lib/components/PreviewLink.svelte';
	import { formatDate, today } from '#lib/dates.ts';
	import { unitAmountsSummary } from '#lib/domain/operating-costs.ts';
	import { formatNumber, formatShareOf } from '#lib/format.ts';
	import {
		allocationKeyKindLabels,
		fuelLabels,
		taxReliefLabels,
		taxReliefParagraphs
	} from '#lib/labels.ts';
	import { formatCentsPlain, proRata } from '#lib/money.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	// Saving redirects back here, which keeps the page and the chosen receipt file; a new form
	// for every navigation shows the saved item and does not upload the file twice.
	let visit = $state(0);
	afterNavigate(({ type }) => {
		if (type !== 'enter') visit += 1;
	});

	const itemForm = $derived(form?.form === 'item' ? form : undefined);
	const amountsForm = $derived(form?.form === 'amounts' ? form : undefined);
	const uploadForm = $derived(form?.form === 'upload' ? form : undefined);
	const payForm = $derived(form?.form === 'pay' ? form : undefined);
	const likely = $derived(data.candidates.filter((candidate) => candidate.likely));
	const others = $derived(data.candidates.filter((candidate) => !candidate.likely));
	const payErrors = $derived(
		payForm && 'errors' in payForm ? (payForm.errors as Record<string, string>) : undefined
	);
	const payValues = $derived(
		payForm && 'values' in payForm ? (payForm.values as Record<string, string>) : undefined
	);
	const refused = $derived(form && 'refused' in form ? form.refused : undefined);

	/** The input of a unit's own amount, or with a lease of the amount of that lease in it. */
	const fieldName = (unitId: string, leaseId: string | null = null) =>
		leaseId ? `amount-${unitId}-${leaseId}` : `amount-${unitId}`;
	const amountOf = (unitId: string, leaseId: string | null = null) =>
		data.unitAmounts.find((entry) => entry.unitId === unitId && entry.leaseId === leaseId)?.amount;
	const amountValue = (unitId: string, leaseId: string | null = null) => {
		const typed =
			amountsForm && 'amountValues' in amountsForm ? amountsForm.amountValues : undefined;
		if (typed) return typed[fieldName(unitId, leaseId)] ?? '';
		const amount = amountOf(unitId, leaseId);
		return amount === undefined ? '' : formatCentsPlain(amount);
	};
	const amountError = (unitId: string, leaseId: string | null = null) =>
		amountsForm && 'amountErrors' in amountsForm
			? (amountsForm.amountErrors as Record<string, string | undefined>)[fieldName(unitId, leaseId)]
			: undefined;
	// Only the units and leases the form shows: other rows go with the next save.
	const summary = $derived(
		unitAmountsSummary(
			data.units
				.flatMap((unit) => [
					amountOf(unit.id) ?? [],
					...unit.leases.map((lease) => amountOf(unit.id, lease.id) ?? [])
				])
				.flat(),
			data.item.amount
		)
	);
</script>

<div class="toolbar">
	<a href="/betriebskosten/belege?property={data.item.propertyId}">← Alle Belege</a>
</div>

<h2>{data.item.description}</h2>

<dl class="details">
	<dt>Objekt</dt>
	<dd>{data.item.propertyName}</dd>
	<dt>Kostenart</dt>
	<dd>{data.item.categoryName}</dd>
	<dt>Umlageschlüssel</dt>
	<dd>{data.item.keyName} ({allocationKeyKindLabels[data.item.keyKind]})</dd>
	<dt>Abrechnungskreis</dt>
	<dd>{data.item.circleName ?? 'alle Einheiten des Objekts'}</dd>
	<dt>Zeitraum</dt>
	<dd>{formatDate(data.item.periodStart)} – {formatDate(data.item.periodEnd)}</dd>
	<dt>Betrag</dt>
	<dd><Money cents={data.item.amount} /> {data.item.allocable ? '' : '(nicht umlagefähig)'}</dd>
	{#if data.item.associationTotal !== null}
		<dt>WEG</dt>
		<dd>
			Gesamtkosten <Money cents={data.item.associationTotal} />, verteilt nach {data.item
				.associationKey}; Anteil der Wohnung {formatShareOf(
				data.item.associationKeyShare ?? 0,
				data.item.associationKeyTotal ?? 0
			)}
		</dd>
		{#if data.item.agreedKey && data.item.agreedKeyTotal && data.item.agreedKeyShare !== null}
			<dt>Schlüssel laut Mietvertrag</dt>
			<dd>
				{data.item.agreedKey}, Anteil der Wohnung {formatShareOf(
					data.item.agreedKeyShare,
					data.item.agreedKeyTotal
				)} · in der Abrechnung <Money
					cents={proRata(
						data.item.associationTotal,
						data.item.agreedKeyShare,
						data.item.agreedKeyTotal
					)}
				/>
			</dd>
		{/if}
	{/if}
	{#if data.source}
		<dt>Quelle</dt>
		<dd>
			<a href="/objekte/{data.item.propertyId}/hausgeld/{data.source.statementId}"
				>Hausgeldabrechnung</a
			>
			{#if data.source.documentId}
				{@const download = `/dokumente/${data.source.documentId}/herunterladen`}
				· <PreviewLink
					href="{download}?inline=1#page={data.source.page ?? 1}"
					{download}
					title="Hausgeldabrechnung"
				>
					Original-PDF{data.source.page ? `, Seite ${data.source.page}` : ''}
				</PreviewLink>
			{/if}
		</dd>
	{/if}
	{#if data.item.fuel}
		<dt>Brennstoff</dt>
		<dd>
			{fuelLabels[data.item.fuel]}{#if data.item.fuelKwh !== null}, {formatNumber(
					data.item.fuelKwh
				)} kWh{/if}{#if data.item.co2Kg !== null}, {formatNumber(data.item.co2Kg)} kg CO₂{/if}{#if data.item.co2Cost !== null},
				CO₂-Kosten <Money cents={data.item.co2Cost} />{/if}{#if data.item.co2AlreadyDeducted}
				· Vermieteranteil bereits abgezogen{/if}
		</dd>
	{/if}
	{#if data.item.taxRelief && data.item.laborCost !== null}
		<dt>§ 35a EStG</dt>
		<dd>
			{taxReliefLabels[data.item.taxRelief]} ({taxReliefParagraphs[data.item.taxRelief]}),
			Arbeitskosten <Money cents={data.item.laborCost} />
		</dd>
	{/if}
</dl>

{#if refused}
	<Alert tone="danger"><p>{refused}</p></Alert>
{/if}

<h2>Zahlungen</h2>
<p class="muted">
	Die Ausgaben, mit denen der Beleg bezahlt wurde, etwa die Abschläge und die Nachzahlung einer
	Jahresrechnung. Sie zählen in der Anlage V im Jahr der Zahlung, der Beleg in der
	Nebenkostenabrechnung seines Zeitraums.
</p>
{#if data.payments.payments.length > 0}
	<div class="table-wrap">
		<table class="table" aria-label="Zahlungen">
			<thead>
				<tr>
					<th>Datum</th>
					<th>Ausgabe</th>
					<th class="num">Betrag</th>
					<th><span class="visually-hidden">Aktion</span></th>
				</tr>
			</thead>
			<tbody>
				{#each data.payments.payments as payment (payment.id)}
					<tr>
						<td>{formatDate(payment.date)}</td>
						<td>
							{payment.description}
							{#if payment.fromBank}<Badge icon={false}>Bank</Badge>{/if}
						</td>
						<td class="num"><Money cents={payment.amount} /></td>
						<td>
							<form method="POST" action="?/unlink" use:enhance>
								<input type="hidden" name="expenseId" value={payment.id} />
								<button type="submit" class="secondary small">Lösen</button>
							</form>
						</td>
					</tr>
				{/each}
			</tbody>
			<tfoot>
				<tr>
					<td colspan="2">Bezahlt</td>
					<td class="num"><Money cents={data.payments.paid} /></td>
					<td></td>
				</tr>
			</tfoot>
		</table>
	</div>
{/if}
<p role="status">
	{#if data.payments.payments.length === 0}
		Noch keine Zahlung zugeordnet.
	{:else if data.payments.open === 0}
		<Badge tone="success">Vollständig bezahlt</Badge>
		<Money cents={data.payments.paid} /> von <Money cents={data.item.amount} />.
	{:else if data.payments.open > 0}
		<Badge tone="warning">Offen <Money cents={data.payments.open} /></Badge>
		Bezahlt <Money cents={data.payments.paid} /> von <Money cents={data.item.amount} />.
	{:else}
		<Badge tone="info">Überzahlt <Money cents={-data.payments.open} /></Badge>
		Bezahlt <Money cents={data.payments.paid} />, berechnet <Money cents={data.item.amount} />. Ein
		Guthaben des Versorgers kommt als Erstattung unter Ausgaben oder aus der Bank.
	{/if}
</p>
{#snippet candidateRow(candidate: (typeof data.candidates)[number])}
	<li>
		<label>
			<input type="checkbox" name="expenseIds" value={candidate.id} />
			<span>
				{formatDate(candidate.date)} · {candidate.description} ·
				<span class="nowrap"><Money cents={candidate.amount} /></span>
				{#if candidate.fromBank}<Badge icon={false}>Bank</Badge>{/if}
			</span>
		</label>
	</li>
{/snippet}

{#if data.candidates.length > 0}
	<!-- Spread open only when true so hydration does not fold back a section opened before JS loaded. -->
	<details class="card payments" {...form?.form === 'link' ? { open: true } : {}}>
		<summary>
			Zahlungen zuordnen
			{#if likely.length > 0}({likely.length} passend){/if}
		</summary>
		<p class="muted small">
			Betriebskosten dieses Objekts von sechs Monaten vor bis 18 Monate nach dem Zeitraum, die noch
			zu keinem Beleg gehören. Oben die, deren Text oder Empfänger zum Beleg passt.
		</p>
		<form method="POST" action="?/link" use:enhance>
			{#if likely.length > 0}
				<ul class="candidates">
					{#each likely as candidate (candidate.id)}
						{@render candidateRow(candidate)}
					{/each}
				</ul>
			{/if}
			{#if others.length > 0}
				<details class="others" {...likely.length === 0 ? { open: true } : {}}>
					<summary>Weitere Ausgaben ({others.length})</summary>
					<ul class="candidates">
						{#each others as candidate (candidate.id)}
							{@render candidateRow(candidate)}
						{/each}
					</ul>
				</details>
			{/if}
			<div class="form-actions">
				<button type="submit">Zuordnen</button>
			</div>
		</form>
	</details>
{/if}
<details class="card payments" {...payForm ? { open: true } : {}}>
	<summary>Zahlung erfassen</summary>
	{#if data.hasBankAccount}
		<p class="muted small">
			Kam das Geld von einem Konto, das du unter Bank importierst, ordne lieber den Umsatz zu. Eine
			hier erfasste Zahlung bietet die Bank später zum Verbinden an, damit sie nicht doppelt zählt.
		</p>
	{/if}
	<form method="POST" action="?/pay" class="form" use:enhance>
		<Field label="Bezahlt am" error={payErrors?.paidOn}>
			<input
				type="date"
				name="paidOn"
				defaultValue={payValues?.paidOn ?? today()}
				aria-invalid={payErrors?.paidOn ? 'true' : undefined}
				required
			/>
		</Field>
		<Field label="Betrag" error={payErrors?.paidAmount}>
			<input
				name="paidAmount"
				inputmode="decimal"
				defaultValue={payValues?.paidAmount ??
					(data.payments.open > 0 ? formatCentsPlain(data.payments.open) : '')}
				aria-invalid={payErrors?.paidAmount ? 'true' : undefined}
				required
			/>
		</Field>
		<div class="form-actions form-wide">
			<button type="submit">Zahlung erfassen</button>
		</div>
	</form>
</details>

<h2>Beleg bearbeiten</h2>
{#key visit}
	<CostItemForm
		action="?/update"
		properties={data.properties}
		categories={data.categories}
		keys={data.keys}
		circles={data.circles}
		item={data.item}
		history={data.history}
		associationKeys={data.associationKeys}
		errors={itemForm && 'errors' in itemForm ? itemForm.errors : undefined}
		values={itemForm && 'values' in itemForm ? itemForm.values : undefined}
	/>
{/key}

{#if data.item.keyKind === 'direct'}
	<h2>Beträge je Einheit</h2>
	<p class="muted">
		Der Anteil jeder Einheit, z. B. aus der Abrechnung des Messdienstleisters. Summe der Beträge:
		<Money cents={summary.sum} /> von <Money
			cents={data.item.amount}
		/>{#if summary.difference !== 0}, Differenz
			<Money cents={summary.difference} />{/if}.
	</p>
	{#if amountsForm && 'saved' in amountsForm}
		<Alert tone="success"><p>Die Beträge wurden gespeichert.</p></Alert>
	{/if}
	{#if data.units.length === 0}
		<p>Das Objekt hat noch keine Einheiten.</p>
	{:else}
		<form method="POST" action="?/amounts" class="card" use:enhance>
			{#each data.units as unit (unit.id)}
				{#if unit.leases.length === 0}
					<label>
						{unit.name} in €
						<input
							name={fieldName(unit.id)}
							inputmode="decimal"
							defaultValue={amountValue(unit.id)}
							aria-invalid={amountError(unit.id) ? 'true' : undefined}
						/>
						{#if amountError(unit.id)}<span class="error">{amountError(unit.id)}</span>{/if}
					</label>
				{:else}
					<fieldset>
						<legend>{unit.name}</legend>
						<p class="muted">
							Die Einheit hat im Zeitraum den Mieter gewechselt oder stand leer. Trage die Beträge
							je Mietvertrag aus der Abrechnung des Messdienstleisters ein; was auf den Leerstand
							entfällt, bleibt bei dir. Ohne Zwischenablesung trägst du nur den Betrag der Einheit
							ein, er wird nach Tagen aufgeteilt.
						</p>
						{#each unit.leases as lease (lease.id)}
							<label>
								{lease.tenants || 'Mietvertrag'} ({formatDate(lease.start)} – {formatDate(
									lease.end
								)}) in €
								<input
									name={fieldName(unit.id, lease.id)}
									inputmode="decimal"
									defaultValue={amountValue(unit.id, lease.id)}
									aria-invalid={amountError(unit.id, lease.id) ? 'true' : undefined}
								/>
								{#if amountError(unit.id, lease.id)}
									<span class="error">{amountError(unit.id, lease.id)}</span>
								{/if}
							</label>
						{/each}
						<Field label="Oder ganze Einheit in €" error={amountError(unit.id)}>
							<input
								name={fieldName(unit.id)}
								inputmode="decimal"
								defaultValue={amountValue(unit.id)}
								aria-invalid={amountError(unit.id) ? 'true' : undefined}
							/>
						</Field>
					</fieldset>
				{/if}
			{/each}
			<div class="form-actions">
				<button type="submit">Beträge speichern</button>
			</div>
		</form>
	{/if}
{/if}

<h2 id="belegdatei" tabindex="-1">Belegdatei</h2>
{#if data.receiptError}
	<Alert tone="danger">
		<p>Der Beleg ist gespeichert, die Datei aber nicht: {data.receiptError}</p>
	</Alert>
{/if}
{#if data.item.receipts.length === 0}
	<form method="POST" action="?/upload" class="card" enctype="multipart/form-data" use:enhance>
		<Field label="Datei (höchstens 10 MB)" error={uploadForm?.errors.receipt}>
			<input
				type="file"
				name="receipt"
				aria-invalid={uploadForm?.errors.receipt ? 'true' : undefined}
				required
			/>
		</Field>
		<div class="form-actions">
			<button type="submit">Datei hochladen</button>
		</div>
	</form>
{:else}
	<ul class="list" aria-label="Belegdateien">
		{#each data.item.receipts as receipt (receipt.id)}
			<li class="card">
				<DocumentLink document={receipt} />
				{#if receipt.multipleItems}
					<a href="/dokumente?bearbeiten={receipt.id}">Zuordnung zu mehreren Belegen ändern</a>
				{:else}
					<ConfirmButton
						action="?/deleteReceipt"
						label="Datei löschen"
						message="Datei „{receipt.name}“ wirklich löschen?"
						tone="secondary"
					>
						<input type="hidden" name="documentId" value={receipt.id} />
					</ConfirmButton>
				{/if}
			</li>
		{/each}
	</ul>
{/if}

<h2>Beleg löschen</h2>
<p class="muted">
	Dateien, die noch zu anderen Belegen gehören, bleiben erhalten. Die übrigen Belegdateien und die
	Beträge je Einheit werden mit gelöscht. Die zugeordneten Zahlungen bleiben als Ausgaben erhalten.
</p>
<ConfirmButton
	action="?/delete"
	label="Beleg löschen"
	message="Beleg „{data.item.description}“ wirklich löschen?"
/>

<style>
	#belegdatei {
		scroll-margin-block-start: calc(var(--header-height) + 0.5rem);
	}
	.payments {
		margin-bottom: 0.75rem;
	}
	.payments summary {
		cursor: pointer;
		font-weight: 500;
	}
	.candidates {
		list-style: none;
		padding: 0;
		margin: 0.5rem 0;
		display: grid;
		gap: 0.25rem;
	}
	.candidates label {
		display: flex;
		align-items: baseline;
		gap: 0.5rem;
	}
	.others {
		margin: 0.5rem 0;
	}
	.nowrap {
		white-space: nowrap;
	}
	fieldset {
		display: grid;
		gap: 0.75rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius);
		padding: 0.75rem 1rem 1rem;
		margin: 0;
	}
	legend {
		font-weight: 500;
		font-size: var(--text-base);
		padding: 0 0.25rem;
	}
	fieldset p {
		margin: 0;
	}
</style>
