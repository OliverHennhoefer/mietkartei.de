<script lang="ts">
	import { enhance } from '$app/forms';
	import { onDestroy, onMount } from 'svelte';
	import type { PDFDocumentProxy } from 'pdfjs-dist';
	import { readAssociationPdf } from '#lib/association-pdf.ts';
	import AiConsentPrompt from '#lib/components/AiConsentPrompt.svelte';
	import Alert from '#lib/components/Alert.svelte';
	import Field from '#lib/components/Field.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import Money from '#lib/components/Money.svelte';
	import { formatDate, isIsoDate } from '#lib/dates.ts';
	import { effectiveKeys } from '#lib/domain/association-keys.ts';
	import { yearOf } from '#lib/domain/operating-costs.ts';
	import {
		duplicateCost,
		matchesHeating,
		overlaps,
		reviewAssociation
	} from '#lib/domain/association-review.ts';
	import { associationTolerance, balanceText } from '#lib/domain/association.ts';
	import {
		classifyAssociationLine,
		isHeating,
		maxImportLines,
		maxPdfPages,
		suggestAssociation,
		sumAssociationLines,
		type SourceLine
	} from '#lib/domain/association-import.ts';
	import { formatFileSize } from '#lib/domain/documents.ts';
	import { parseDecimal } from '#lib/format.ts';
	import { parseAmount } from '#lib/money.ts';
	import type { AssociationExtraction } from '#lib/server/assistant/extract.ts';
	import {
		clearPreviousAgreement,
		reviewLine,
		reviewLines,
		type ReviewLine as Row
	} from './review';
	import ReviewLine from './ReviewLine.svelte';
	import SourcePreview from './SourcePreview.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const back = $derived('/objekte/' + data.property.id + '/hausgeld');
	let pdf = $state.raw<PDFDocumentProxy>();
	let selectedFile = $state<File>();
	let preview = $state.raw<SourceLine>();
	let rows = $state<Row[]>([]);
	let lines = $state.raw<SourceLine[]>([]);
	let from = $state(1);
	let to = $state(1);
	let rangeChanged = $state(false);
	let reading = $state('');
	let problem = $state('');
	let scopeWarnings = $state<string[]>([]);
	let saving = $state(false);
	let rejection = $state('');
	let periodStart = $state('');
	let periodEnd = $state('');
	let confirmed = $state(false);
	let unit = $state<string>();
	let closed = false;
	let ready = $state(false);
	let aiNotice = $state('');
	let aiError = $state('');
	let aiNeedsSettings = $state(false);
	let aiConsentNeeded = $state<boolean | undefined>(undefined);
	const needsConsent = $derived(aiConsentNeeded ?? !!data.aiExtraction?.consentNeeded);

	onMount(() => {
		ready = true;
	});

	onDestroy(() => {
		closed = true;
		void pdf?.loadingTask.destroy();
	});

	function evaluatePages() {
		rows = [];
		confirmed = rangeChanged = false;
		problem = rejection = aiNotice = aiError = '';
		aiNeedsSettings = false;
		scopeWarnings = [];
		const {
			period,
			suggestions,
			unit: identifier,
			warnings
		} = suggestAssociation(lines.filter((line) => line.page >= from && line.page <= to));
		unit = identifier;
		scopeWarnings = warnings;
		if (!suggestions.length) {
			problem =
				'Keine Positionen mit Eurobeträgen gefunden. Prüfe, ob die ausgewählten Seiten deine Einzelabrechnung enthalten.';
		} else if (suggestions.length > maxImportLines) {
			problem = `Mehr als ${maxImportLines} Positionen gefunden. Wähle nur die Seiten deiner Einzelabrechnung.`;
		} else {
			periodStart = period?.periodStart ?? '';
			periodEnd = period?.periodEnd ?? '';
			rows = reviewLines(data, suggestions, associationKeys.get('mea'), period);
		}
	}

	async function extractWithAi() {
		if (!selectedFile || reading || saving || (pdf && from > to)) return;
		aiError = '';
		aiNotice = '';
		aiNeedsSettings = false;
		problem = rejection = '';
		reading = 'Dokument wird für die KI vorbereitet …';
		try {
			const { callAiExtraction, prepareAiInput } = await import('#lib/ai-document-input.ts');
			const prepared = await prepareAiInput(
				[
					{
						file: selectedFile,
						label: selectedFile.name,
						...(pdf ? { fromPage: from, toPage: to } : {})
					}
				],
				(msg) => (reading = msg)
			);
			reading = 'KI liest Hausgeldabrechnung aus …';
			const result = await callAiExtraction<AssociationExtraction>('association', prepared);
			if (!result.ok) {
				if (result.consentNeeded) {
					aiConsentNeeded = true;
				}
				aiError = result.error;
				aiNeedsSettings = !result.consentNeeded && result.error.includes('Einstellungen → Zugänge');
				return;
			}
			const extracted = result.data;
			if (!extracted.lines.length) {
				problem = 'Die KI hat keine Positionen in der Datei gefunden.';
				scopeWarnings = [...prepared.warnings, ...extracted.warnings];
				return;
			}
			periodStart = extracted.periodStart || periodStart;
			periodEnd = extracted.periodEnd || periodEnd;
			unit = extracted.unit || unit;
			scopeWarnings = [...prepared.warnings, ...extracted.warnings];
			const nextPeriod = periodStart && periodEnd ? { periodStart, periodEnd } : undefined;
			rows = reviewLines(data, extracted.lines, associationKeys.get('mea'), nextPeriod);
			confirmed = rangeChanged = false;
			aiNotice =
				'Positionen per KI ausgelesen. Bitte prüfe jede Zeile und alle Beträge sorgfältig gegen das Original.';
		} catch {
			aiError = 'Die KI-Auswertung konnte nicht abgeschlossen werden.';
		} finally {
			reading = '';
		}
	}

	async function choose(file?: File) {
		void pdf?.loadingTask.destroy();
		pdf = undefined;
		selectedFile = file;
		lines = [];
		rows = [];
		confirmed = false;
		problem = rejection = aiNotice = aiError = '';
		aiNeedsSettings = false;
		scopeWarnings = [];
		if (!file) return;
		if (file.size > data.maxBytes) {
			selectedFile = undefined;
			problem = 'Die Datei darf höchstens ' + formatFileSize(data.maxBytes) + ' groß sein.';
			return;
		}
		reading = 'PDF wird gelesen …';
		try {
			const result = await readAssociationPdf(
				file,
				(n, count) => (reading = 'Seite ' + n + ' von ' + count + ' wird gelesen …')
			);
			if (closed) {
				await result.document.loadingTask.destroy();
				return;
			}
			if (!result.lines.length) {
				if (data.aiExtraction?.available) {
					pdf = result.document;
					from = 1;
					to = pdf.numPages;
					problem =
						'Diese PDF enthält keinen lesbaren Text. Du kannst sie oben mit „Mit KI auslesen“ auswerten oder die Abrechnung von Hand erfassen.';
				} else {
					problem =
						'Diese PDF enthält keinen lesbaren Text. Bei einem Scan brauchst du zuerst eine Texterkennung (OCR).';
					await result.document.loadingTask.destroy();
				}
				return;
			}
			pdf = result.document;
			lines = result.lines;
			from = 1;
			to = pdf.numPages;
			evaluatePages();
		} catch (error) {
			problem = error instanceof Error ? error.message : 'Die PDF konnte nicht gelesen werden.';
		} finally {
			reading = '';
		}
	}

	const selected = $derived(rows.filter((row) => row.kind !== 'ignore'));
	const amount = (row: Row) => parseAmount(row.amount, data.amountInput) ?? 0;
	const totals = $derived(
		sumAssociationLines(selected.map((row) => ({ kind: row.kind, amount: amount(row) })))
	);
	const period = $derived({ periodStart, periodEnd });
	const associationKeys = $derived(
		effectiveKeys(data.associationKeys, data.property, yearOf(periodStart))
	);
	const validPeriod = $derived(
		isIsoDate(periodStart) && isIsoDate(periodEnd) && periodStart <= periodEnd
	);
	const previous = $derived(validPeriod && data.review.previous.find((s) => overlaps(s, period)));
	const matches = $derived(
		rows.map((row) => {
			if (row.kind !== 'allocableCosts') return [];
			const category = row.categoryId
				? data.options.categories.find((c) => c.id === row.categoryId)
				: classifyAssociationLine(row.description);
			if (!isHeating(category?.betrkvItem)) return [];
			const cents = parseAmount(row.amount, data.amountInput);
			return data.review.existing.filter((item) => matchesHeating(item, period, cents));
		})
	);
	const matchedId = (row: Row, i: number) =>
		matches[i].some((item) => item.id === row.existingId) ? row.existingId : '';
	const linked = $derived(rows.flatMap((row, i) => (matchedId(row, i) ? [row.existingId] : [])));
	const doubleMatch = $derived(new Set(linked).size !== linked.length);
	const items = $derived(
		rows.flatMap((row, i) =>
			row.kind === 'allocableCosts' && row.createItem && !matchedId(row, i)
				? [
						{
							...period,
							categoryId: row.categoryId,
							description: row.description,
							amount: amount(row),
							index: i
						}
					]
				: []
		)
	);
	const keyDeviations = $derived(
		rows.filter((row, i) => {
			if (row.kind !== 'allocableCosts' || !row.createItem || matchedId(row, i)) return false;
			const total = parseAmount(row.associationTotal, data.amountInput);
			const share = parseDecimal(row.associationKeyShare);
			const sum = parseDecimal(row.associationKeyTotal);
			if (total === undefined || share === null || !sum || sum <= 0) return false;
			return Math.abs(Math.round((total * share) / sum) - amount(row)) > associationTolerance;
		}).length
	);
	const duplicates = $derived(
		items.map((item) => ({
			index: item.index,
			other: duplicateCost(item, [
				...data.review.existing,
				...items.filter((candidate) => candidate.index !== item.index)
			])
		}))
	);
	const paid = $derived(
		data.review.payments
			.filter((p) => p.date >= periodStart && p.date <= periodEnd)
			.reduce((sum, p) => sum + p.amount, 0)
	);
	const review = $derived(
		validPeriod
			? reviewAssociation({ ...period, ...totals }, data.review.existing, items, linked, paid)
			: undefined
	);
	const blocked = $derived(
		totals.blocked ||
			!!previous ||
			doubleMatch ||
			duplicates.some((d) => d.other) ||
			(!!review &&
				(items.length > 0 || linked.length > 0) &&
				review.allocableMissing < -associationTolerance)
	);
</script>

<div class="toolbar"><a href={back}>← Alle Hausgeldabrechnungen</a></div>
<h2>WEG-Abrechnung importieren</h2>
<p class="muted">
	Wähle die Einzelabrechnung für diese Wohnung. Der Browser liest die PDF lokal aus. Erst mit deiner
	Bestätigung werden das Original und die geprüften Zahlen gespeichert.
</p>
<noscript
	><p>
		Für den PDF-Import brauchst du JavaScript. <a href="{back}?neu"
			>Hausgeldabrechnung von Hand erfassen</a
		>
	</p></noscript
>
<form
	method="POST"
	enctype="multipart/form-data"
	oninput={(event) => {
		const { name } = event.target as HTMLInputElement;
		if (name !== 'confirmed') confirmed = false;
		if (name === 'periodStart' || name === 'periodEnd') rows.forEach(clearPreviousAgreement);
	}}
	use:enhance={({ cancel }) => {
		if (!rows.length || saving || reading || rangeChanged || blocked || !confirmed) {
			cancel();
			return;
		}
		saving = true;
		rejection = '';
		return async ({ result, update }) => {
			saving = false;
			if (result.type === 'failure') {
				const index = result.data?.index;
				rejection =
					(typeof index === 'number' ? 'Position ' + (index + 1) + ' · ' : '') +
					result.data?.message;
			} else await update();
		};
	}}
>
	<div class="card form">
		<div class="form-wide">
			<Field
				label="Hausgeldabrechnung als PDF"
				note="Bis {formatFileSize(data.maxBytes)} und {maxPdfPages} Seiten, mit auswählbarem Text."
			>
				<input
					type="file"
					name="file"
					accept=".pdf,application/pdf"
					required
					disabled={!ready || !!reading || saving}
					onchange={(event) => choose(event.currentTarget.files?.[0])}
				/>
			</Field>
		</div>
		{#if pdf && pdf.numPages > 1}
			<div class="form-wide">
				<div class="range">
					<label
						>Von Seite
						<select bind:value={from} onchange={() => (rangeChanged = true)}>
							{#each Array.from({ length: pdf.numPages }, (_, i) => i + 1) as n (n)}<option
									value={n}>{n}</option
								>{/each}
						</select>
					</label>
					<label
						>Bis Seite
						<select bind:value={to} onchange={() => (rangeChanged = true)}>
							{#each Array.from({ length: pdf.numPages }, (_, i) => i + 1) as n (n)}<option
									value={n}>{n}</option
								>{/each}
						</select>
					</label>
					<button
						type="button"
						class="secondary"
						disabled={!rangeChanged || from > to}
						onclick={evaluatePages}>Seiten auswerten</button
					>
				</div>
				<p class="muted small">
					{#if from > to}Die letzte Seite muss nach der ersten oder auf derselben Seite liegen.
					{:else if rangeChanged}Die neue Auswertung ersetzt deine bisherigen Eingaben.
					{:else}Lass Anhänge und weitere Wohnungen bei der Auswertung aus. Gespeichert wird die
						vollständige PDF.{/if}
				</p>
			</div>
		{/if}
		{#if data.aiExtraction?.available && selectedFile}
			<div class="form-wide">
				{#if needsConsent}
					<AiConsentPrompt
						company={data.aiExtraction.company ?? data.aiExtraction.providerLabel ?? 'den Anbieter'}
						onconsented={() => {
							aiConsentNeeded = false;
							aiError = '';
						}}
					/>
				{:else}
					<div class="ai-bar">
						<button
							type="button"
							class="secondary"
							disabled={!!reading || saving || (!!pdf && from > to)}
							onclick={extractWithAi}
						>
							Mit KI auslesen
						</button>
						<span class="muted small">
							Sendet Text bzw. Seitenbilder an {data.aiExtraction.company ??
								data.aiExtraction.providerLabel}.
						</span>
					</div>
				{/if}
			</div>
		{/if}
		{#if rows.length}
			<Field label="Wirtschaftsjahr von"
				><input type="date" name="periodStart" bind:value={periodStart} required /></Field
			>
			<Field label="Wirtschaftsjahr bis"
				><input type="date" name="periodEnd" bind:value={periodEnd} required /></Field
			>
		{/if}
	</div>
	{#if reading}<p role="status">{reading}</p>{/if}
	{#if aiError}
		<Alert tone="danger">
			<p>
				{aiError}
				{#if aiNeedsSettings}
					{#if data.aiExtraction?.canManageSettings}
						<a href="/einstellungen/zugaenge">Einstellungen → Zugänge</a>
					{:else}
						Bitte wende dich an den Kontoinhaber.
					{/if}
				{/if}
			</p>
		</Alert>
	{/if}
	{#if aiNotice}<Alert tone="info"><p>{aiNotice}</p></Alert>{/if}
	{#if problem}
		<Alert tone="danger"><p>{problem} <a href="{back}?neu">Von Hand erfassen</a></p></Alert>
	{/if}
	{#if scopeWarnings.length}
		<Alert tone="warning">
			{#each scopeWarnings as warning (warning)}<p>{warning}</p>{/each}
		</Alert>
	{/if}
	{#if rows.length}
		{#if unit}<p>
				Einheit im Original · <strong>{unit}</strong> · Zielobjekt ·
				<strong>{data.property.name}</strong>
			</p>{/if}
		{#if previous}
			<Alert tone="warning">
				<p>
					Für diesen Zeitraum gibt es bereits eine <a href="{back}/{previous.id}"
						>Abrechnung vom {formatDate(previous.periodStart)} bis {formatDate(
							previous.periodEnd
						)}</a
					>. Sie bleibt unverändert.
				</p>
				<p>
					Bisher umlagefähig <Money cents={previous.allocableCosts} /> · jetzt <Money
						cents={totals.allocableCosts}
					/>
				</p>
				<p>
					Bisher Vermieterkosten <Money cents={previous.nonAllocableCosts} /> · jetzt <Money
						cents={totals.nonAllocableCosts}
					/>
				</p>
				<p>
					Bisher Erträge <Money cents={previous.associationIncome} /> · jetzt <Money
						cents={totals.associationIncome}
					/>
				</p>
				<p>
					Bisher Zuführung <Money cents={previous.reserveContribution} /> · jetzt <Money
						cents={totals.reserveContribution}
					/>
				</p>
				<p>
					Bisher Entnahme <Money cents={previous.reserveWithdrawal} /> · jetzt <Money
						cents={totals.reserveWithdrawal}
					/>
				</p>
				<p>
					Bisher Soll-Hausgeld <Money cents={previous.feesDue} /> · jetzt <Money
						cents={totals.feesDue}
					/>
				</p>
			</Alert>
		{/if}
		<input type="hidden" name="count" value={rows.length} />
		<h3>Positionen prüfen</h3>
		<p class="muted">
			Prüfe über die Seitenzahl, ob der letzte Betrag jeder Zeile dein Wohnungsanteil ist.
			Kontrollsummen werden nur verglichen. Trage ein Guthaben mit Minuszeichen ein.
		</p>
		<p class="muted">
			Ordne „Erträge“ nur Beträgen zu, die den Saldo deiner Wohnung mindern. Gib sie positiv ein.
			Lass Erträge aus, die schon von den Kosten abgezogen sind oder in der Rücklage bleiben.
		</p>
		<p class="muted">
			Wähle „Beleg anlegen“ nur für Kosten, die du laut Mietvertrag umlegen darfst und die noch
			nicht erfasst sind. Ergänze dazu die Zahlen der WEG.
		</p>
		<div class="card positions">
			{#each rows as row, index (row)}
				<ReviewLine
					bind:row={rows[index]}
					{index}
					options={data.options}
					{associationKeys}
					matches={matches[index]}
					duplicate={duplicates.find((d) => d.index === index)?.other?.description}
					changed={() => (confirmed = false)}
					show={(source) => (preview = source)}
				/>
			{/each}
			<button
				class="secondary small add"
				type="button"
				disabled={rows.length >= maxImportLines}
				onclick={() => {
					confirmed = false;
					rows.push(reviewLine(data, undefined, associationKeys.get('mea')));
				}}
			>
				<Icon name="plus" size={14} /> Position ergänzen
			</button>
		</div>

		<h3>Abgleich vor der Übernahme</h3>
		<div class="card">
			<dl class="details" aria-live="polite">
				<dt>Umlagefähige Kosten</dt>
				<dd><Money cents={totals.allocableCosts} /></dd>
				<dt>Davon als neue Belege</dt>
				<dd>
					<Money cents={items.reduce((sum, row) => sum + row.amount, 0)} /> · {items.length}
					{items.length === 1 ? 'Beleg' : 'Belege'}
				</dd>
				<dt>Vermieterkosten</dt>
				<dd><Money cents={totals.nonAllocableCosts} /></dd>
				<dt>Zuführung zur Rücklage</dt>
				<dd><Money cents={totals.reserveContribution} /></dd>
				<dt>Kosten gesamt</dt>
				<dd><strong><Money cents={totals.total} /></strong></dd>
				<dt>Abzüglich Erträge</dt>
				<dd><Money cents={totals.associationIncome} /></dd>
				<dt>Kosten nach Abzug der Erträge</dt>
				<dd><strong><Money cents={totals.netCosts} /></strong></dd>
				<dt>Entnahme aus der Rücklage</dt>
				<dd>
					<Money cents={totals.reserveWithdrawal} />
					<span class="muted small">· gesondert für die Steuer</span>
				</dd>
				<dt>Hausgeld laut Wirtschaftsplan</dt>
				<dd><Money cents={totals.feesDue} /></dd>
				<dt>Errechnete Abrechnungsspitze</dt>
				<dd>{balanceText(totals.computedBalance)}</dd>
				{#if totals.statedBalance !== null}<dt>Ergebnis laut Verwalter</dt>
					<dd>{balanceText(totals.statedBalance)}</dd>{/if}
				{#if review}
					<dt>Hausgeld gezahlt</dt>
					<dd><Money cents={review.feesPaid} /></dd>
					<dt>Saldo gegenüber der WEG</dt>
					<dd>{balanceText(review.settlement)}</dd>
					<dt>Als Belege berücksichtigt</dt>
					<dd><Money cents={review.allocableRecorded} /></dd>
					<dt>Offen für die Nebenkosten</dt>
					<dd><Money cents={review.allocableMissing} /></dd>
				{/if}
			</dl>
		</div>
		{#if review && !previous}
			{#each review.findings.filter((f) => f.code !== 'balance') as finding (finding.code)}
				<Alert tone="warning">{finding.message}</Alert>
			{/each}
		{/if}
		{#if doubleMatch}<Alert tone="danger"
				>Jeder Heizkostenbeleg darf nur einmal zugeordnet werden.</Alert
			>{/if}
		{#if totals.allocableCosts && !items.length && !linked.length && !previous}
			<Alert role="note">
				<p>
					Du übernimmst nur die Hausgeldabrechnung. Wenn du Kosten für die Nebenkostenabrechnung
					erfassen möchtest, wähle oben bei den passenden Positionen „Beleg anlegen“.
				</p>
			</Alert>
		{/if}
		{#if totals.warnings.length}
			<Alert tone={totals.blocked ? 'danger' : 'warning'}
				>{#each totals.warnings as warning, index (index)}<p>{warning}</p>{/each}
				{#if totals.blocked}<p>
						Bitte korrigiere die Positionen oder lasse unzutreffende Kontrollzeilen aus.
					</p>{/if}</Alert
			>
		{/if}
		{#if keyDeviations > 0}
			<Alert tone="warning">
				<p>
					Bei {keyDeviations === 1 ? 'einer Position' : `${keyDeviations} Positionen`} weicht der Wohnungsanteil
					um mehr als 1 € vom errechneten WEG-Schlüssel ab. Prüfe die Beträge oder übernimm sie bewusst.
				</p>
			</Alert>
		{/if}
		{#if rejection}<Alert tone="danger"><p>{rejection}</p></Alert>{/if}
		<label class="inline confirm"
			><input type="checkbox" name="confirmed" required bind:checked={confirmed} />Ich habe
			Zeitraum, Wohnungsanteile, Zuordnungen und ausgewählte Belege geprüft.</label
		>
		<div class="form-actions">
			<button
				type="submit"
				disabled={!confirmed || saving || !selected.length || rangeChanged || blocked}
				>{saving ? 'Wird gespeichert …' : 'Abrechnung übernehmen'}</button
			>
			<a href={back}>Abbrechen</a>
		</div>
	{/if}
</form>

{#if preview && pdf}
	<SourcePreview {pdf} source={preview} close={() => (preview = undefined)} />
{/if}

<style>
	.card {
		margin-bottom: 1.5rem;
	}
	@media (max-width: 29rem) {
		dl.details {
			grid-template-columns: minmax(0, 1fr);
			row-gap: 0.25rem;
		}
		dd + dt {
			margin-top: 0.5rem;
		}
	}
	.positions {
		container-type: inline-size;
	}
	.range {
		display: flex;
		align-items: end;
		flex-wrap: wrap;
		gap: 0.75rem;
	}
	.range label {
		min-width: 6rem;
	}
	.range + p {
		margin: 0.5rem 0 0;
	}
	.ai-bar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem 0.75rem;
	}
	.add {
		margin-top: 1rem;
	}
	.confirm {
		margin-block: 1.5rem;
	}
</style>
