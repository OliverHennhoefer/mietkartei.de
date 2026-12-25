<script lang="ts">
	import { enhance } from '$app/forms';
	import { onDestroy } from 'svelte';
	import type { PDFDocumentProxy } from 'pdfjs-dist';
	import { readAssociationPdf } from '#lib/association-pdf.ts';
	import Alert from '#lib/components/Alert.svelte';
	import Field from '#lib/components/Field.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import Money from '#lib/components/Money.svelte';
	import { balanceText } from '#lib/domain/association.ts';
	import {
		maxImportLines,
		maxPdfPages,
		suggestAssociation,
		sumAssociationLines,
		type SourceLine
	} from '#lib/domain/association-import.ts';
	import { formatFileSize } from '#lib/domain/documents.ts';
	import { parseAmount } from '#lib/money.ts';
	import { reviewLine, type ReviewLine as Row } from './review';
	import ReviewLine from './ReviewLine.svelte';
	import SourcePreview from './SourcePreview.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const back = $derived('/objekte/' + data.property.id + '/hausgeld');
	let pdf = $state.raw<PDFDocumentProxy>();
	let preview = $state.raw<SourceLine>();
	let rows = $state<Row[]>([]);
	let lines = $state.raw<SourceLine[]>([]);
	let from = $state(1);
	let to = $state(1);
	let rangeChanged = $state(false);
	let reading = $state('');
	let problem = $state('');
	let saving = $state(false);
	let rejection = $state('');
	let periodStart = $state('');
	let periodEnd = $state('');
	let confirmed = $state(false);
	let closed = false;

	onDestroy(() => {
		closed = true;
		void pdf?.loadingTask.destroy();
	});

	function evaluatePages() {
		rows = [];
		confirmed = rangeChanged = false;
		problem = rejection = '';
		const { period, suggestions } = suggestAssociation(
			lines.filter((line) => line.page >= from && line.page <= to)
		);
		if (!suggestions.length) {
			problem =
				'Keine Positionen mit Eurobeträgen gefunden. Prüfe, ob die ausgewählten Seiten deine Einzelabrechnung enthalten.';
		} else if (suggestions.length > maxImportLines) {
			problem = `Mehr als ${maxImportLines} Positionen gefunden. Wähle nur die Seiten deiner Einzelabrechnung.`;
		} else {
			periodStart = period?.periodStart ?? '';
			periodEnd = period?.periodEnd ?? '';
			rows = suggestions.map((line) => reviewLine(data, line));
		}
	}

	async function choose(file?: File) {
		void pdf?.loadingTask.destroy();
		pdf = undefined;
		lines = [];
		rows = [];
		confirmed = false;
		problem = rejection = '';
		if (!file) return;
		if (file.size > data.maxBytes) {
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
				problem =
					'Diese PDF enthält keinen lesbaren Text. Bei einem Scan brauchst du zuerst eine Texterkennung (OCR).';
				await result.document.loadingTask.destroy();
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
	const items = $derived(selected.filter((row) => row.kind === 'allocableCosts' && row.createItem));
	const amount = (row: Row) => parseAmount(row.amount, data.amountInput) ?? 0;
	const totals = $derived(
		sumAssociationLines(selected.map((row) => ({ kind: row.kind, amount: amount(row) })))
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
		if ((event.target as HTMLInputElement).name !== 'confirmed') confirmed = false;
	}}
	use:enhance={({ cancel }) => {
		if (!rows.length || saving || reading || rangeChanged) {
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
					disabled={!!reading || saving}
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
	{#if problem}
		<Alert tone="danger"><p>{problem} <a href="{back}?neu">Von Hand erfassen</a></p></Alert>
	{/if}
	{#if rows.length}
		<input type="hidden" name="count" value={rows.length} />
		<h3>Positionen prüfen</h3>
		<p class="muted">
			Prüfe über die Seitenzahl, ob der letzte Betrag jeder Zeile dein Wohnungsanteil ist.
			Kontrollsummen werden nur verglichen. Trage ein Guthaben mit Minuszeichen ein.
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
					show={(source) => (preview = source)}
				/>
			{/each}
			<button
				class="secondary small add"
				type="button"
				disabled={rows.length >= maxImportLines}
				onclick={() => {
					confirmed = false;
					rows.push(reviewLine(data));
				}}
			>
				<Icon name="plus" size={14} /> Position ergänzen
			</button>
		</div>

		<h3>Abgleich vor der Übernahme</h3>
		<dl class="card details" aria-live="polite">
			<dt>Umlagefähige Kosten</dt>
			<dd><Money cents={totals.allocableCosts} /></dd>
			<dt>Davon als neue Belege</dt>
			<dd>
				<Money cents={items.reduce((sum, row) => sum + amount(row), 0)} /> · {items.length}
				{items.length === 1 ? 'Beleg' : 'Belege'}
			</dd>
			<dt>Vermieterkosten</dt>
			<dd><Money cents={totals.nonAllocableCosts} /></dd>
			<dt>Zuführung zur Rücklage</dt>
			<dd><Money cents={totals.reserveContribution} /></dd>
			<dt>Kosten gesamt</dt>
			<dd><strong><Money cents={totals.total} /></strong></dd>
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
		</dl>
		{#if totals.allocableCosts && !items.length}
			<Alert role="note">
				<p>
					Du übernimmst nur die Hausgeldabrechnung. Wenn du Kosten für die Nebenkostenabrechnung
					erfassen möchtest, wähle oben bei den passenden Positionen „Beleg anlegen“.
				</p>
			</Alert>
		{/if}
		{#if totals.warnings.length}
			<Alert tone="warning"
				>{#each totals.warnings as warning, index (index)}<p>{warning}</p>{/each}</Alert
			>
		{/if}
		{#if rejection}<Alert tone="danger"><p>{rejection}</p></Alert>{/if}
		<label class="inline confirm"
			><input type="checkbox" name="confirmed" required bind:checked={confirmed} />Ich habe
			Zeitraum, Wohnungsanteile, Zuordnungen und ausgewählte Belege geprüft.</label
		>
		<div class="form-actions">
			<button type="submit" disabled={!confirmed || saving || !selected.length || rangeChanged}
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
	.add {
		margin-top: 1rem;
	}
	.confirm {
		margin-block: 1.5rem;
	}
</style>
