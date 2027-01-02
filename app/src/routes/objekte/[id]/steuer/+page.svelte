<script lang="ts">
	import { formatDate } from '#lib/dates.ts';
	import { enhance } from '$app/forms';
	import Alert from '#lib/components/Alert.svelte';
	import Field from '#lib/components/Field.svelte';
	import Hints from '#lib/components/Hints.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import Money from '#lib/components/Money.svelte';
	import PreviewLink from '#lib/components/PreviewLink.svelte';
	import SortHeader from '#lib/components/SortHeader.svelte';
	import { percentOf, SHARE_NOTE } from '#lib/domain/ownership.ts';
	import { FORM_YEAR, summaryElsterHints, type TaxLine } from '#lib/domain/tax.ts';
	import { formatNumber } from '#lib/format.ts';
	import type { FieldErrors } from '#lib/forms/fields.ts';
	import type { LoanInterestForm } from '#lib/forms/tax.ts';
	import type { DepreciationInput } from '#lib/server/tax.ts';
	import { formatCentsPlain } from '#lib/money.ts';
	import { unitKindLabels } from '#lib/units.ts';
	import { byNumber, byText, TableSort } from '#lib/table-sort.svelte.ts';
	import type { PageProps } from './$types';
	import TaxAllocation from './TaxAllocation.svelte';

	let { data, form }: PageProps = $props();

	const tax = $derived(data.tax);
	const property = $derived(data.property);
	const query = $derived(`?jahr=${data.year}`);
	const storageKey = $derived(
		`mietkartei:elster:${data.accountId}:${data.userId}:${property.id}:${data.year}`
	);
	let transferred = $state<Record<string, boolean>>({});
	let copiedKey = $state<string | null>(null);
	let copyError = $state<{ key: string; text: string } | null>(null);
	let copyAnnouncement = $state('');
	let copyTimer: ReturnType<typeof setTimeout> | undefined;

	const allLines = $derived([...tax.income, ...tax.costs]);
	const transferredCount = $derived(allLines.filter((line) => transferred[line.key]).length);

	$effect(() => {
		const key = storageKey;
		try {
			const raw = localStorage.getItem(key);
			transferred = raw ? (JSON.parse(raw) as Record<string, boolean>) : {};
		} catch {
			transferred = {};
		}
		return () => {
			if (copyTimer) clearTimeout(copyTimer);
		};
	});

	function toggleTransferred(lineKey: string) {
		const next = { ...transferred, [lineKey]: !transferred[lineKey] };
		if (!next[lineKey]) delete next[lineKey];
		transferred = next;
		try {
			localStorage.setItem(storageKey, JSON.stringify(next));
		} catch {
			// Ignore storage errors (e.g. private mode quota limits).
		}
	}

	function resetTransferred() {
		transferred = {};
		try {
			localStorage.removeItem(storageKey);
		} catch {
			// Ignore storage errors.
		}
	}

	async function copyAmount(line: TaxLine) {
		const formatted = formatCentsPlain(line.amount);
		copyError = null;
		try {
			if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
			await navigator.clipboard.writeText(formatted);
			copiedKey = line.key;
			copyAnnouncement = `Betrag ${formatted} für Zeile ${line.line} kopiert.`;
			if (copyTimer) clearTimeout(copyTimer);
			copyTimer = setTimeout(() => {
				if (copiedKey === line.key) copiedKey = null;
			}, 2000);
		} catch {
			copiedKey = null;
			copyError = { key: line.key, text: formatted };
			copyAnnouncement = `Automatisches Kopieren nicht möglich. Betrag für Zeile ${line.line}: ${formatted}.`;
		}
	}

	// The errors of the form that was sent; the other form shows none.
	const depreciationErrors = $derived(
		form?.form === 'depreciation' ? (form.errors as FieldErrors<DepreciationInput>) : undefined
	);
	const depreciationValues = $derived(form?.form === 'depreciation' ? form.values : undefined);
	const interestErrors = $derived(
		form?.form === 'interest' ? (form.errors as FieldErrors<LoanInterestForm>) : undefined
	);
	const interestValues = $derived(form?.form === 'interest' ? form.values : undefined);

	const value = (values: Record<string, string> | undefined, name: string, fallback: string) =>
		values?.[name] ?? fallback;
	const decimal = (number: number | null) => (number === null ? '' : formatNumber(number));
	/** The line's own label repeats when one entry carries the whole line. */
	const showEntries = (line: TaxLine) =>
		line.entries.length > 1 || line.entries[0]?.label !== line.label;
	const leaseSort = new TableSort<(typeof tax.leases)[number]>({
		lease: byText((lease) => lease.label),
		charged: byNumber((lease) => lease.charged),
		received: byNumber((lease) => lease.received),
		baseRent: byNumber((lease) => lease.baseRent),
		prepayments: byNumber((lease) => lease.prepayments),
		other: byNumber((lease) => lease.settlements + lease.other)
	});
</script>

<!-- The heading and tab bar come from the layout; this page is the "Steuer" tab. -->
<form method="GET" class="toolbar filters">
	<label class="inline">
		Jahr
		<select name="jahr" onchange={(event) => event.currentTarget.form?.requestSubmit()}>
			{#each tax.years as year (year)}
				<option value={String(year)} selected={data.year === year}>{year}</option>
			{/each}
		</select>
	</label>
	<noscript><button type="submit" class="secondary small">Anzeigen</button></noscript>
	<PreviewLink
		class="button secondary small"
		href="/objekte/{property.id}/steuer/pdf{query}"
		title="Steuerübersicht {property.name} {data.year}"
		><Icon name="file" size={14} /> PDF</PreviewLink
	>
	<a class="button secondary small" href="/objekte/{property.id}/steuer/csv{query}" download
		><Icon name="download" size={14} /> CSV</a
	>
	{#if data.role === 'owner'}
		<a class="button secondary small" href="/bank/datev/paket{query}"
			>Steuerberaterpaket für alle Objekte</a
		>
	{/if}
</form>

<Alert role="note">
	<p>
		Die Steuerübersicht hilft dir beim Ausfüllen der Anlage V und beim Gespräch mit deinem
		Steuerberater. Sie ist keine Steuerberatung und kennt nur, was in mietkartei gebucht ist.
		Einnahmen und Ausgaben zählen grundsätzlich im Zahlungsjahr. Die Zeilennummern folgen dem
		Vordruck {FORM_YEAR}.
		{#if data.year !== FORM_YEAR}
			<strong>Gleiche sie beim Übertragen mit der Anlage V {data.year} ab.</strong>
		{/if}
	</p>
</Alert>

{#if form?.form === 'rentYear'}<Alert tone="danger"><p>{form.message}</p></Alert>{/if}
{#if data.januaryRents.length}
	<section id="januarmiete" aria-labelledby="rent-review">
		<h2 id="rent-review">Januarmiete und Zehntagesregel</h2>
		<p>
			Prüfe, ob die Zahlung eine regelmäßig wiederkehrende Miete für Januar ist. Zahlung und
			Fälligkeit müssen zwischen dem 22. Dezember und dem 10. Januar liegen (§ 11 EStG). Die Auswahl
			gilt für beide Steuerjahre und lässt das Bankdatum unverändert.
		</p>
		{#each data.januaryRents as row (row.id)}
			<form method="POST" action="?/rentYear" use:enhance class="row">
				<input type="hidden" name="id" value={row.id} />
				<input type="hidden" name="year" value={data.year} />
				<input type="hidden" name="january" value={row.january} />
				<input type="hidden" name="mode" value={row.confirmed ? 'undo' : 'confirm'} />
				<span
					>{row.unit} · <Money cents={row.amount} /> am {formatDate(row.date)} · Miete Januar {row.january}{row.due
						? `, fällig am ${formatDate(row.due)}`
						: ''} · Steuerjahr {row.confirmed ? row.january : row.january - 1}</span
				>
				<button class="secondary small"
					>{row.confirmed
						? 'Zuordnung zurücknehmen'
						: `Als Januarmiete für ${row.january} bestätigen`}</button
				>
			</form>
		{/each}
	</section>
{/if}
<Hints hints={data.hints} blockingLabel="Ergebnis prüfen" />

<dl class="card details" aria-label="Ergebnis {data.year}">
	<dt>
		Summe der Einnahmen (Zeile 32)
		<span class="elster-badge">{summaryElsterHints.incomeTotal}</span>
	</dt>
	<dd><Money cents={tax.incomeTotal} /></dd>
	<dt>
		Summe der Werbungskosten (Zeile 83)
		<span class="elster-badge">{summaryElsterHints.costsTotal}</span>
	</dt>
	<dd><Money cents={tax.costsTotal} /></dd>
	<dt>
		{tax.result < 0 ? 'Verlust' : 'Überschuss'} (Zeile 85)
		<span class="elster-badge">{summaryElsterHints.result}</span>
	</dt>
	<dd><strong><Money cents={tax.result} signed /></strong></dd>
</dl>

{#if allLines.length > 0}
	<div class="elster-progress small muted">
		<span>
			Mein-ELSTER-Checkliste (lokal im Browser gespeichert{#if data.year !== FORM_YEAR}
				· Basis: Anlage V {FORM_YEAR}{/if}):
			<strong>{transferredCount} von {allLines.length}</strong> Zeilen übertragen.
		</span>
		{#if transferredCount > 0}
			<button type="button" class="secondary small" onclick={resetTransferred}>
				Haken zurücksetzen
			</button>
		{/if}
		<span class="visually-hidden" aria-live="polite">{copyAnnouncement}</span>
	</div>
{/if}

{#if tax.owners?.length}
	<section aria-labelledby="owners">
		<h2 id="owners">Aufteilung nach Eigentumsanteilen</h2>
		<p class="muted">{SHARE_NOTE}</p>
		<div class="table-wrap">
			<table class="table">
				<thead
					><tr
						><th>Eigentümer</th><th class="number">Anteil</th><th class="number">Einnahmen</th><th
							class="number">Werbungskosten</th
						><th class="number">Ergebnis</th><th>Einzelblatt</th></tr
					></thead
				>
				<tbody>
					{#each tax.owners as owner (owner.coOwnerId)}
						<tr>
							<td data-label="Eigentümer">{owner.name}</td>
							<td class="number" data-label="Anteil">{percentOf(owner.basisPoints)} %</td>
							<td class="number" data-label="Einnahmen"><Money cents={owner.incomeTotal} /></td>
							<td class="number" data-label="Werbungskosten"><Money cents={owner.costsTotal} /></td>
							<td class="number" data-label="Ergebnis"><Money cents={owner.result} signed /></td>
							<td data-label="Einzelblatt"
								><PreviewLink
									title="Anteil von {owner.name} {data.year}"
									ariaLabel="PDF für {owner.name}"
									href="/objekte/{property.id}/steuer/pdf?jahr={data.year}&anteil={encodeURIComponent(
										owner.coOwnerId
									)}">PDF</PreviewLink
								></td
							>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
		<p class="small muted">
			<a href="/objekte/{property.id}/eigentum{query}">Anteile bearbeiten</a> · Die Einzelblätter enthalten
			die jeweilige Steuernummer und DATEV-Nummern, sofern hinterlegt.
		</p>
	</section>
{/if}

{#snippet lineTable(title: string, lines: TaxLine[], totalLabel: string, total: number)}
	<section aria-label={title}>
		<h2>{title}</h2>
		{#if lines.length === 0}
			<p class="muted">Für {data.year} ist nichts gebucht.</p>
		{:else}
			<div class="table-wrap">
				<table class="table">
					<thead>
						<tr>
							<th>Zeile</th>
							<th>Bezeichnung &amp; ELSTER-Feld</th>
							<th class="number">Betrag</th>
							<th class="elster-actions"><span class="visually-hidden">ELSTER-Hilfe</span></th>
						</tr>
					</thead>
					<tbody>
						{#each lines as line (line.key)}
							<tr class={{ transferred: Boolean(transferred[line.key]) }}>
								<td data-label="Zeile">{line.line}</td>
								<td data-label="Bezeichnung & ELSTER-Feld">
									{line.label}
									{#if line.elsterHint}
										<span class="elster-badge">{line.elsterHint}</span>
									{/if}
									{#if showEntries(line)}
										<ul class="entries muted small">
											{#each line.entries as entry (entry.label)}
												<li>{entry.label}: <Money cents={entry.amount} /></li>
											{/each}
										</ul>
									{/if}
								</td>
								<td class="number" data-label="Betrag"><Money cents={line.amount} /></td>
								<td class="elster-actions" data-label="ELSTER-Hilfe">
									<div class="elster-controls">
										<button
											type="button"
											class="secondary small"
											onclick={() => copyAmount(line)}
											aria-label="Betrag {formatCentsPlain(
												line.amount
											)} für Zeile {line.line} kopieren"
										>
											{copiedKey === line.key ? 'Kopiert' : 'Kopieren'}
										</button>
										<label class="elster-check small">
											<input
												type="checkbox"
												checked={Boolean(transferred[line.key])}
												onchange={() => toggleTransferred(line.key)}
												aria-label="Zeile {line.line} ({line.label}) als übertragen markieren"
											/>
											Übertragen
										</label>
									</div>
									{#if copyError?.key === line.key}
										<p class="small copy-fallback" role="alert">
											Bitte manuell kopieren: <code>{copyError.text}</code>
										</p>
									{/if}
								</td>
							</tr>
						{/each}
					</tbody>
					<tfoot>
						<tr>
							<td></td>
							<th scope="row">{totalLabel}</th>
							<td class="number"><strong><Money cents={total} /></strong></td>
							<td></td>
						</tr>
					</tfoot>
				</table>
			</div>
		{/if}
	</section>
{/snippet}

{@render lineTable('Einnahmen', tax.income, 'Summe der Einnahmen', tax.incomeTotal)}
{@render lineTable('Werbungskosten', tax.costs, 'Summe der Werbungskosten', tax.costsTotal)}

{#key tax.year}
	<TaxAllocation {tax} {form} section="plans" />
{/key}

{#if tax.nonDeductible.length > 0}
	<section aria-labelledby="non-deductible">
		<h2 id="non-deductible">Gebucht, aber nicht sofort abziehbar</h2>
		<dl class="card details">
			{#each tax.nonDeductible as item (item.label)}
				<dt>{item.label}</dt>
				<dd><Money cents={item.amount} /> <span class="muted small">· {item.reason}</span></dd>
			{/each}
		</dl>
	</section>
{/if}

{#if tax.leases.length > 0}
	<section aria-labelledby="leases">
		<h2 id="leases">Einnahmen je Mietvertrag</h2>
		<p class="muted">
			Was {data.year} eingegangen ist, aufgeteilt wie die Sollstellungen der Monate {data.year}:
			Kaltmiete, Vorauszahlungen und Ergebnisse von Betriebskostenabrechnungen.
		</p>
		<div class="table-wrap">
			<table class="table">
				<thead>
					<tr>
						<SortHeader sort={leaseSort} key="lease">Mietvertrag</SortHeader>
						<SortHeader sort={leaseSort} key="charged" class="num">Soll</SortHeader>
						<SortHeader sort={leaseSort} key="received" class="num">Eingang</SortHeader>
						<SortHeader sort={leaseSort} key="baseRent" class="num">Kaltmiete</SortHeader>
						<SortHeader sort={leaseSort} key="prepayments" class="num">Umlagen</SortHeader>
						<SortHeader sort={leaseSort} key="other" class="num"
							>Abrechnung und Sonstiges</SortHeader
						>
					</tr>
				</thead>
				<tbody>
					{#each leaseSort.rows(tax.leases) as lease (lease.leaseId)}
						<tr>
							<td data-label="Mietvertrag">
								<a href="/vertraege/{lease.leaseId}/mietkonto">{lease.label}</a>
								<span class="muted small">· {unitKindLabels[lease.unitKind]}</span>
								{#if lease.prorated}<span class="muted small"> · anteilig aufgeteilt</span>{/if}
							</td>
							<td class="number" data-label="Soll"><Money cents={lease.charged} /></td>
							<td class="number" data-label="Eingang"><Money cents={lease.received} /></td>
							<td class="number" data-label="Kaltmiete"><Money cents={lease.baseRent} /></td>
							<td class="number" data-label="Umlagen"><Money cents={lease.prepayments} /></td>
							<td class="number" data-label="Abrechnung und Sonstiges"
								><Money cents={lease.settlements + lease.other} /></td
							>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	</section>
{/if}

{#key tax.year}
	<TaxAllocation {tax} {form} section="controls" />
{/key}

<section aria-labelledby="depreciation">
	<h2 id="depreciation">Abschreibung (AfA)</h2>
	{#if tax.depreciation}
		<p>
			Gebäudeanteil <Money cents={tax.depreciation.base} />, {formatNumber(
				property.depreciationRate ?? 0
			)} % im Jahr = <Money cents={tax.depreciation.yearly} />. {data.year}
			{tax.depreciation.months === 12 ? 'volles Jahr' : `${tax.depreciation.months} Monate`}:
			<Money cents={tax.depreciation.amount} />{tax.usage.rentalShare === 100
				? ''
				: ' vor Aufteilung'}, danach noch <Money cents={tax.depreciation.remaining} /> abzuschreiben.
		</p>
	{/if}
	<form method="POST" action="?/depreciation" class="card" use:enhance>
		<input type="hidden" name="year" value={data.year} />
		<Field
			label="Kaufdatum"
			error={depreciationErrors?.acquisitionDate}
			hint="Übergang von Nutzen und Lasten laut Kaufvertrag. Ab diesem Tag zählt auch der Leerstand in der Auswertung; dafür reicht das Datum allein."
		>
			<input
				type="date"
				name="acquisitionDate"
				defaultValue={value(depreciationValues, 'acquisitionDate', property.acquisitionDate ?? '')}
				aria-invalid={depreciationErrors?.acquisitionDate ? 'true' : undefined}
			/>
		</Field>
		<Field
			label="Anschaffungskosten in €"
			error={depreciationErrors?.acquisitionCost}
			hint="Kaufpreis plus Nebenkosten wie Grunderwerbsteuer, Notar, Grundbuch und Makler."
		>
			<input
				name="acquisitionCost"
				inputmode="decimal"
				defaultValue={value(
					depreciationValues,
					'acquisitionCost',
					property.acquisitionCost === null ? '' : formatCentsPlain(property.acquisitionCost)
				)}
				aria-invalid={depreciationErrors?.acquisitionCost ? 'true' : undefined}
			/>
		</Field>
		<Field
			label="Gebäudeanteil in %"
			error={depreciationErrors?.buildingShare}
			hint="Der Rest ist Grund und Boden und wird nicht abgeschrieben. Die Arbeitshilfe des BMF hilft bei der Aufteilung."
		>
			<input
				name="buildingShare"
				inputmode="decimal"
				defaultValue={value(depreciationValues, 'buildingShare', decimal(property.buildingShare))}
				aria-invalid={depreciationErrors?.buildingShare ? 'true' : undefined}
			/>
		</Field>
		<Field
			label="AfA-Satz in % im Jahr"
			error={depreciationErrors?.depreciationRate}
			hint="Meist 2 %, für vor 1925 fertiggestellte Gebäude 2,5 %, für ab 2023 fertiggestellte 3 %."
		>
			<input
				name="depreciationRate"
				inputmode="decimal"
				defaultValue={value(
					depreciationValues,
					'depreciationRate',
					decimal(property.depreciationRate)
				)}
				aria-invalid={depreciationErrors?.depreciationRate ? 'true' : undefined}
			/>
		</Field>
		<div class="form-actions">
			<button type="submit">AfA speichern</button>
		</div>
	</form>
</section>

<section aria-labelledby="interest">
	<h2 id="interest">Schuldzinsen {data.year}</h2>
	<p class="muted">
		Eine Darlehensrate enthält Zinsen und Tilgung, abziehbar sind nur die Zinsen. Buche die Raten
		als „Darlehensrate (Zins und Tilgung)“ und trag hier die Zinsen des Jahres aus der
		Zinsbescheinigung deiner Bank ein. Bucht deine Bank Zinsen und Tilgung getrennt ab, nimm
		stattdessen die Kategorien „Darlehenszinsen“ und „Tilgung“.
	</p>
	<form method="POST" action="?/interest" class="card" use:enhance>
		<input type="hidden" name="year" value={data.year} />
		<Field
			label="Zinsen {data.year} laut Zinsbescheinigung in €"
			error={interestErrors?.loanInterest ?? interestErrors?.year}
			hint="Leer lassen, wenn es keine gibt."
		>
			<input
				name="loanInterest"
				inputmode="decimal"
				defaultValue={value(
					interestValues,
					'loanInterest',
					tax.loanInterest === null ? '' : formatCentsPlain(tax.loanInterest)
				)}
				aria-invalid={interestErrors?.loanInterest ? 'true' : undefined}
			/>
		</Field>
		<div class="form-actions">
			<button type="submit">Zinsen speichern</button>
		</div>
	</form>
</section>

{#if !tax.owners?.length && data.role === 'owner'}
	<p class="small">
		<a href="/objekte/{property.id}/eigentum{query}">Eigentumsanteile ab {data.year} hinterlegen</a>
	</p>
{/if}

{#if property.kind === 'condominium'}
	<p class="muted">
		Das Hausgeld zählt ohne die Zuführung zur Erhaltungsrücklage; was der Verwalter aus der Rücklage
		für Erhaltung ausgegeben hat, zählt dafür im Jahr der Ausgabe. Beides kommt aus der
		<a href="/objekte/{property.id}/hausgeld">Hausgeldabrechnung</a>.
	</p>
{/if}

<style>
	.entries {
		margin: 0.25rem 0 0;
		padding-left: 1rem;
	}
	.elster-badge {
		display: block;
		margin-top: 0.15rem;
		font-size: var(--text-xs);
		font-weight: 400;
		color: var(--color-muted);
	}
	.elster-progress {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem 1rem;
		margin: -0.5rem 0 1.25rem;
	}
	.elster-actions {
		white-space: nowrap;
		width: 1%;
	}
	.elster-controls {
		display: flex;
		align-items: center;
		justify-content: flex-end;
		gap: 0.65rem;
	}
	.elster-check {
		display: inline-flex;
		align-items: center;
		gap: 0.3rem;
		color: var(--color-muted);
		cursor: pointer;
	}
	tr.transferred td {
		background: var(--color-subtle);
		color: var(--color-muted);
	}
	.copy-fallback {
		margin: 0.35rem 0 0;
		text-align: right;
		color: var(--color-danger);
	}
</style>
