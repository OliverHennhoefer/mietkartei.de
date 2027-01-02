<script lang="ts">
	import CreateButton from '#lib/components/CreateButton.svelte';
	import { applyAction, deserialize, enhance } from '$app/forms';
	import AiConsentPrompt from '#lib/components/AiConsentPrompt.svelte';
	import Alert from '#lib/components/Alert.svelte';
	import Badge from '#lib/components/Badge.svelte';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import Field from '#lib/components/Field.svelte';
	import Money from '#lib/components/Money.svelte';
	import SortHeader from '#lib/components/SortHeader.svelte';
	import { dayOf, formatDate } from '#lib/dates.ts';
	import { GENERIC_PRESET_ID } from '#lib/domain/bank-matching.ts';
	import { mappingFieldNames } from '#lib/forms/bank.ts';
	import { pluralize } from '#lib/format.ts';
	import type { BankStatementExtraction } from '#lib/server/assistant/extract.ts';
	import { byDate, byNumber, bySeverity, byText, TableSort } from '#lib/table-sort.svelte.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const errors = $derived(form && 'errors' in form ? form.errors : undefined);
	const values = $derived(form && 'values' in form ? form.values : undefined);
	const preview = $derived(form && 'preview' in form ? form.preview : undefined);
	const result = $derived(form && 'result' in form ? form.result : undefined);
	const accountNames = $derived(
		new Map(data.bankAccounts.map((account) => [account.id, account.name]))
	);
	let chosenBankAccountId = $state<string>();
	const selectedBankAccountId = $derived(
		chosenBankAccountId ??
			values?.bankAccountId ??
			data.bankAccountId ??
			data.bankAccounts[0]?.id ??
			''
	);
	const selectedAccount = $derived(
		data.bankAccounts.find((account) => account.id === selectedBankAccountId)
	);
	const accountNote = $derived.by(() => {
		if (!selectedAccount) return undefined;
		const booking = selectedAccount.lastBookingDate
			? `Letzter Umsatz vom ${formatDate(selectedAccount.lastBookingDate)}`
			: null;
		const imported = selectedAccount.lastImportAt
			? `letzter Import am ${formatDate(dayOf(selectedAccount.lastImportAt))}`
			: null;
		if (booking && imported) return `${booking} · ${imported}.`;
		if (booking) return `${booking}.`;
		if (imported) return `Noch keine Umsätze · ${imported}.`;
		return 'Noch keine Umsätze importiert.';
	});

	let selectedFile = $state<File>();
	const isPdfSelected = $derived(
		!!selectedFile && (selectedFile.type === 'application/pdf' || /\.pdf$/i.test(selectedFile.name))
	);
	let aiProgress = $state('');
	let aiError = $state('');
	let aiNeedsSettings = $state(false);
	let aiConsentNeeded = $state<boolean | undefined>(undefined);
	const needsConsent = $derived(aiConsentNeeded ?? !!data.aiExtraction?.consentNeeded);
	let aiPreviewWarnings = $state<string[]>([]);
	let aiPreviewActive = $state(false);

	async function extractPdfWithAi() {
		if (!selectedFile || !selectedBankAccountId || aiProgress) return;
		aiError = '';
		aiNeedsSettings = false;
		aiPreviewWarnings = [];
		aiPreviewActive = false;
		aiProgress = 'PDF-Kontoauszug wird vorbereitet …';
		try {
			const [{ callAiExtraction, prepareAiInput }, { bankRowsToCsv, pdfCsvFileName }] =
				await Promise.all([
					import('#lib/ai-document-input.ts'),
					import('#lib/domain/bank-statement-csv.ts')
				]);
			const prepared = await prepareAiInput(
				[{ file: selectedFile, label: selectedFile.name }],
				(msg) => (aiProgress = msg)
			);
			aiProgress = 'KI liest Umsätze aus …';
			const extracted = await callAiExtraction<BankStatementExtraction>('bank_statement', prepared);
			if (!extracted.ok) {
				if (extracted.consentNeeded) {
					aiConsentNeeded = true;
				}
				aiError = extracted.error;
				aiNeedsSettings =
					!extracted.consentNeeded && extracted.error.includes('Einstellungen → Zugänge');
				return;
			}
			if (!extracted.data.rows.length) {
				aiError = 'In dieser PDF wurden keine gebuchten Umsätze erkannt.';
				aiPreviewWarnings = [...prepared.warnings, ...extracted.data.warnings];
				return;
			}
			const csv = bankRowsToCsv(extracted.data.rows);
			const csvName = pdfCsvFileName(selectedFile.name);
			const csvFile = new File([csv], csvName, { type: 'text/csv;charset=utf-8' });
			const formData = new FormData();
			formData.set('bankAccountId', selectedBankAccountId);
			formData.set('file', csvFile);
			formData.set('fileName', csvName);
			aiProgress = 'Vorschau wird erstellt …';
			const response = await fetch('?/preview', { method: 'POST', body: formData });
			const actionResult = deserialize(await response.text());
			aiPreviewWarnings = [...prepared.warnings, ...extracted.data.warnings];
			aiPreviewActive = actionResult.type === 'success';
			await applyAction(actionResult);
		} catch {
			aiError = 'Die KI-Auswertung der PDF ist fehlgeschlagen.';
		} finally {
			aiProgress = '';
		}
	}

	const mappingLabels: Record<(typeof mappingFieldNames)[number], string> = {
		bookingDate: 'Buchungstag',
		valueDate: 'Valuta (optional)',
		amount: 'Betrag',
		counterpartName: 'Name der Gegenseite (optional)',
		counterpartIban: 'IBAN der Gegenseite (optional)',
		purpose: 'Verwendungszweck (optional)'
	};

	const statusLabels = {
		new: { label: 'Neu', tone: 'success' },
		duplicate: { label: 'Duplikat', tone: 'neutral' },
		rule: { label: 'Regel', tone: 'info' },
		invalid: { label: 'Ungültig', tone: 'danger' }
	} as const;
	type PreviewRow = NonNullable<typeof preview>['rows'][number];
	const statusWeights = { invalid: 3, rule: 2, new: 1, duplicate: 0 } as const;
	const sort = new TableSort<PreviewRow>({
		index: byText((row) => String(row.index + 1)),
		date: byDate((row) => row.row?.bookingDate),
		counterpart: byText((row) => row.row?.counterpartName),
		purpose: byText((row) => row.row?.purpose),
		amount: byNumber((row) => row.row?.amount),
		status: bySeverity((row) => statusWeights[row.status])
	});
</script>

<!-- The heading and the tab bar come from +layout.svelte; this page is the "Import" tab. -->
<h2 class="visually-hidden">Kontoauszug importieren</h2>

{#if result}
	<Alert tone="success">
		<p>
			Import abgeschlossen: {pluralize(result.imported, 'neuer Umsatz', 'neue Umsätze')},
			{pluralize(result.duplicates, 'Duplikat', 'Duplikate')},
			{result.assigned} per Regel zugeordnet{#if result.invalid > 0}, {pluralize(
					result.invalid,
					'ungültige Zeile',
					'ungültige Zeilen'
				)} übersprungen{/if}.
			<a href="/bank">Zu den offenen Umsätzen</a>
		</p>
	</Alert>
{/if}

{#if data.bankAccounts.length === 0}
	<EmptyState
		title="Noch keine Bankverbindung"
		text="Lege zuerst das Konto an, dessen Umsätze du importieren möchtest."
	>
		<CreateButton href="/bank/konten?neu" label="Bankverbindung anlegen" />
	</EmptyState>
{:else if preview}
	<!-- Step 2: the preview. The file travels back in the hidden field; the mapping with it. -->
	<form method="POST" action="?/commit" class="stack" use:enhance>
		<input type="hidden" name="bankAccountId" value={preview.bankAccountId} />
		<input type="hidden" name="fileName" value={preview.fileName} />
		<input type="hidden" name="content" value={preview.content} />
		<input type="hidden" name="preset" value={preview.preset} />

		{#if aiPreviewActive}
			<Alert tone="warning">
				<p>
					Diese Buchungen wurden per KI aus der PDF ausgelesen. Prüfe jedes Datum, jeden Betrag und
					jedes Vorzeichen sorgfältig gegen den Kontoauszug, bevor du importierst.
				</p>
				{#each aiPreviewWarnings as warning, i (i)}<p>{warning}</p>{/each}
			</Alert>
		{/if}

		<p>
			Datei <strong>{preview.fileName}</strong> für
			<strong>{accountNames.get(preview.bankAccountId) ?? 'unbekanntes Konto'}</strong>:
			{#if aiPreviewActive}
				Per KI aus der PDF übernommene Umsätze. Prüfe alle Zeilen vor dem Import.
			{:else if preview.presetName}
				Format <strong>{preview.presetName}</strong> erkannt.
			{:else if preview.mappingError}
				Format nicht erkannt; ordne die Spalten der Datei zu.
			{:else}
				Format nicht erkannt; die Spalten sind nach ihren Namen zugeordnet. Prüfe die Zuordnung.
			{/if}
		</p>

		{#if preview.preset === GENERIC_PRESET_ID}
			<div class="card form">
				{#each mappingFieldNames as field (field)}
					<Field label={mappingLabels[field]}>
						<select name={field}>
							<option value="" selected={!preview.mapping[field]}>– keine Spalte –</option>
							{#each preview.columns as column, index (`${index}:${column}`)}
								<option value={column} selected={preview.mapping[field] === column}>
									{column}
								</option>
							{/each}
						</select>
					</Field>
				{/each}
				<div class="form-actions form-wide">
					<button type="submit" class="secondary" formaction="?/preview">
						Vorschau aktualisieren
					</button>
					{#if preview.mappingError}
						<span class="muted">{preview.mappingError}</span>
					{/if}
				</div>
			</div>
		{/if}

		{#if errors?.file}
			<Alert tone="danger"><p>{errors.file}</p></Alert>
		{/if}

		{#if !preview.mappingError}
			<p class="counts" role="status">
				{pluralize(preview.counts.total, 'Zeile', 'Zeilen')}:
				<strong>{preview.counts.new} neu</strong>,
				{pluralize(preview.counts.duplicates, 'Duplikat', 'Duplikate')},
				{preview.counts.rules} per Regel zugeordnet,
				{preview.counts.invalid} ungültig.
			</p>
			<div class="table-wrap">
				<table class="table" aria-label="Vorschau">
					<thead>
						<tr>
							<SortHeader {sort} key="index" class="num">Nr.</SortHeader>
							<SortHeader {sort} key="date">Buchungstag</SortHeader>
							<SortHeader {sort} key="counterpart">Gegenseite</SortHeader>
							<SortHeader {sort} key="purpose">Verwendungszweck</SortHeader>
							<SortHeader {sort} key="amount" class="num">Betrag</SortHeader>
							<SortHeader {sort} key="status">Status</SortHeader>
						</tr>
					</thead>
					<tbody>
						{#each sort.rows(preview.rows) as row (row.index)}
							<tr>
								<td class="num">{row.index + 1}</td>
								{#if row.row}
									<td>{formatDate(row.row.bookingDate)}</td>
									<td>{row.row.counterpartName || '–'}</td>
									<td class="purpose">{row.row.purpose || '–'}</td>
									<td class="num"><Money cents={row.row.amount} signed /></td>
								{:else}
									<td colspan="4" class="muted">{row.reason}</td>
								{/if}
								<td>
									<Badge tone={statusLabels[row.status].tone}
										>{statusLabels[row.status].label}</Badge
									>
									{#if row.status === 'rule' && row.targetLabel}
										<span class="small">→ {row.targetLabel}</span>
									{:else if row.status === 'duplicate' && row.reason}
										<span class="muted small">
											Ignoriert, unter <a href="/bank?status=ignored">Umsätze → Ignoriert</a> wieder zu
											öffnen.
										</span>
									{:else if row.status === 'new' && row.reason}
										<span class="muted small">{row.reason}; unter Umsätze verbinden.</span>
									{/if}
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
			{#if preview.hiddenRows > 0}
				<p class="muted">
					{preview.hiddenRows} weitere Zeilen werden hier nicht angezeigt, aber importiert.
				</p>
			{/if}
			<div class="toolbar">
				<button type="submit">Importieren</button>
				<a href="/bank/import">Abbrechen</a>
			</div>
		{/if}
	</form>
{:else}
	<!-- Step 1: choose the account and the file. -->
	<form
		method="POST"
		action="?/preview"
		class="card"
		enctype="multipart/form-data"
		use:enhance={({ cancel }) => {
			if (isPdfSelected) {
				cancel();
				if (data.aiExtraction?.available) void extractPdfWithAi();
				else {
					aiError =
						'PDF-Kontoauszüge können nur mit aktiviertem KI-Assistenten ausgelesen werden. Nutze sonst camt.053 oder CSV.';
				}
			}
		}}
	>
		<Field label="Bankverbindung" error={errors?.bankAccountId} note={accountNote}>
			<select
				name="bankAccountId"
				value={selectedBankAccountId}
				disabled={!!aiProgress}
				onchange={(event) => (chosenBankAccountId = event.currentTarget.value)}
				aria-invalid={errors?.bankAccountId ? 'true' : undefined}
			>
				{#each data.bankAccounts as account (account.id)}
					<option value={account.id} selected={selectedBankAccountId === account.id}>
						{account.name}
					</option>
				{/each}
			</select>
		</Field>
		<Field
			label="Kontoauszug"
			error={errors?.file}
			hint={data.aiExtraction?.available
				? 'Am besten als camt.053 (XML, auch mehrere als ZIP) oder CSV (Sparkasse, Volksbank, ING, DKB, comdirect oder eigene Spaltenzuordnung). Optional kannst du auch einen PDF-Kontoauszug wählen und per KI auslesen lassen.'
				: 'Am besten als camt.053 (XML, auch mehrere als ZIP), das bietet jede Bank im Online-Banking an. CSV-Exporte von Sparkasse, Volksbank, ING, DKB und comdirect werden ebenfalls erkannt, andere CSV-Dateien ordnest du per Spalte zu.'}
		>
			<input
				type="file"
				name="file"
				accept={data.aiExtraction?.available
					? '.csv,.xml,.zip,.pdf,text/csv,text/plain,text/xml,application/xml,application/zip,application/pdf'
					: '.csv,.xml,.zip,text/csv,text/plain,text/xml,application/xml,application/zip'}
				disabled={!!aiProgress}
				required
				onchange={(event) => {
					selectedFile = event.currentTarget.files?.[0];
					aiError = '';
					aiPreviewWarnings = [];
					aiPreviewActive = false;
				}}
			/>
		</Field>
		{#if aiError}
			<div class="form-wide">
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
			</div>
		{/if}
		{#if aiPreviewWarnings.length && !preview}
			<div class="form-wide">
				<Alert tone="warning">
					{#each aiPreviewWarnings as warning, i (i)}<p>{warning}</p>{/each}
				</Alert>
			</div>
		{/if}
		{#if isPdfSelected && data.aiExtraction?.available && needsConsent}
			<div class="form-wide">
				<AiConsentPrompt
					company={data.aiExtraction.company ?? data.aiExtraction.providerLabel ?? 'den Anbieter'}
					onconsented={() => {
						aiConsentNeeded = false;
						aiError = '';
					}}
				/>
			</div>
		{/if}
		<div class="form-actions form-wide">
			{#if isPdfSelected && data.aiExtraction?.available}
				{#if !needsConsent}
					<button type="button" disabled={!!aiProgress} onclick={extractPdfWithAi}>
						Mit KI auslesen
					</button>
					{#if aiProgress}<span role="status">{aiProgress}</span>{/if}
					<span class="muted small">
						Sendet Text bzw. Seitenbilder an {data.aiExtraction.company ??
							data.aiExtraction.providerLabel}.
					</span>
				{/if}
			{:else}
				<button type="submit">Datei prüfen</button>
			{/if}
		</div>
	</form>
{/if}

<style>
	.purpose {
		max-width: 28rem;
		overflow-wrap: anywhere;
	}
	.counts {
		margin: 0;
	}
</style>
