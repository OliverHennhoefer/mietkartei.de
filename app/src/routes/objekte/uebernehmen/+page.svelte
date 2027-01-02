<script lang="ts">
	import { setContext, tick } from 'svelte';
	import AiConsentPrompt from '#lib/components/AiConsentPrompt.svelte';
	import Alert from '#lib/components/Alert.svelte';
	import Field from '#lib/components/Field.svelte';
	import PageHeader from '#lib/components/PageHeader.svelte';
	import {
		sources,
		suggestPortfolio,
		type FieldName,
		type Source,
		type SourceLine,
		type Suggestions
	} from '#lib/domain/portfolio-import.ts';
	import type { PortfolioExtraction } from '#lib/server/assistant/extract.ts';
	import Original from './Original.svelte';
	import Review from './Review.svelte';
	import type { PageProps } from './$types';

	setContext('form-heading-level', 2);
	const MAX_FILE_BYTES = 10 * 1024 * 1024;
	let { data }: PageProps = $props();
	const kinds = Object.keys(sources) as Source[];
	// bind:files also picks up a file selected before hydration.
	let selected = $state<Partial<Record<Source, FileList>>>({});
	const files = $derived({ lease: selected.lease?.[0], statement: selected.statement?.[0] });
	let pages = $state({ lease: 0, statement: 0 });
	let progress = $state('');
	let problem = $state('');
	let aiNotice = $state('');
	let aiNeedsSettings = $state(false);
	let aiConsentNeeded = $state<boolean | undefined>(undefined);
	const needsConsent = $derived(aiConsentNeeded ?? !!data.aiExtraction?.consentNeeded);
	let reviewEdited = $state(false);
	let confirmAiOverwrite = $state(false);
	let draft = $state.raw<Suggestions>();
	let draftVersion = $state(0);
	let original = $state<SourceLine>();
	let heading = $state<HTMLHeadingElement>();

	async function read() {
		problem = '';
		aiNotice = '';
		aiNeedsSettings = false;
		confirmAiOverwrite = false;
		const lines: SourceLine[] = [];
		const warnings: string[] = [];
		for (const source of kinds) {
			const file = files[source];
			if (!file) continue;
			const report = (message: string) => {
				progress = sources[source] + ' · ' + message;
			};
			report('Datei wird gelesen …');
			try {
				const { readPortfolioFile } = await import('#lib/portfolio-reader.ts');
				const result = await readPortfolioFile(file, source, report);
				pages[source] = result.pages;
				if (result.skipped)
					warnings.push(
						sources[source] +
							' · Nach zehn Scans wurden ' +
							result.skipped +
							' weitere Seiten ohne Text ausgelassen.'
					);
				if (!result.lines.length)
					warnings.push(
						sources[source] + ' · Kein Text erkannt. Prüfe das Original und ergänze die Angaben.'
					);
				lines.push(...result.lines);
			} catch (error) {
				const message =
					error instanceof Error &&
					/^(Bitte |Eine Datei |Die Datei |Texterkennung )/.test(error.message)
						? error.message
						: 'Die Datei konnte nicht gelesen werden. Prüfe, ob du sie öffnen kannst.';
				problem = sources[source] + ' · ' + message;
				progress = '';
				return;
			}
		}
		progress = '';
		const result = suggestPortfolio(lines);
		if (!Object.keys(result.evidence).length && lines.length)
			warnings.push(
				'Keine eindeutigen Felder erkannt. Du kannst die Werte aus dem Original ergänzen.'
			);
		if (lines.some((line) => line.scan))
			warnings.push(
				'Die Texterkennung kann Ziffern oder Namen verwechseln. Vergleiche die Vorschläge mit dem Scan.'
			);
		draft = { ...result, warnings: [...warnings, ...result.warnings] };
		reviewEdited = false;
		draftVersion += 1;
		await tick();
		heading?.focus();
	}

	async function readWithAi(force = false) {
		if (progress) return;
		if (draft && reviewEdited && !force) {
			confirmAiOverwrite = true;
			return;
		}
		confirmAiOverwrite = false;
		const entries = kinds.flatMap((source) =>
			files[source] ? [{ source, file: files[source]!, label: sources[source] }] : []
		);
		if (!entries.length) return;
		for (const entry of entries) {
			if (entry.file.size > MAX_FILE_BYTES) {
				problem = `${entry.label} · Eine Datei darf höchstens 10 MB groß sein.`;
				return;
			}
		}
		problem = '';
		aiNotice = '';
		aiNeedsSettings = false;
		progress = 'Unterlagen werden für die KI vorbereitet …';
		try {
			const { callAiExtraction, prepareAiInput } = await import('#lib/ai-document-input.ts');
			const prepared = await prepareAiInput(
				entries.map(({ file, label }) => ({ file, label })),
				(msg) => (progress = msg)
			);
			entries.forEach(({ source }, index) => {
				const count = prepared.pages[index];
				if (count > 0) pages[source] = count;
			});
			progress = 'KI liest Unterlagen aus …';
			const result = await callAiExtraction<PortfolioExtraction>('portfolio', prepared);
			if (!result.ok) {
				if (result.consentNeeded) {
					aiConsentNeeded = true;
				}
				problem = result.error;
				aiNeedsSettings = !result.consentNeeded && result.error.includes('Einstellungen → Zugänge');
				return;
			}
			const existing = draft ?? { values: {}, evidence: {}, conflicts: [], warnings: [] };
			const mergedValues: Partial<Record<FieldName, string>> = { ...existing.values };
			for (const [key, value] of Object.entries(result.data.values) as [FieldName, string][]) {
				if (value) mergedValues[key] = value;
			}
			draft = {
				values: mergedValues,
				evidence: existing.evidence,
				conflicts: existing.conflicts.filter((key) => !result.data.values[key]),
				warnings: [
					...new Set([...existing.warnings, ...prepared.warnings, ...result.data.warnings])
				]
			};
			reviewEdited = false;
			draftVersion += 1;
			aiNotice =
				'Felder per KI ergänzt. Bitte vergleiche alle Angaben vor der Übernahme mit dem Original.';
			await tick();
			heading?.focus();
		} catch {
			problem = 'Die KI-Auswertung konnte nicht abgeschlossen werden.';
		} finally {
			progress = '';
		}
	}
</script>

<PageHeader
	title="Bestand aus Dokumenten übernehmen"
	back={{ href: '/einstellungen/datenuebernahme', label: 'Datenübernahme' }}
	lead="Lege eine Wohnung an oder ergänze einen Mietvertrag zu einer vorhandenen Wohnung."
/>

{#if data.role === 'viewer'}
	<Alert><p>Du hast Lesezugriff. Für eine Übernahme brauchst du Schreibzugriff.</p></Alert>
{:else if !draft}
	<div class="card">
		<h2>Unterlagen für eine Wohnung</h2>
		<p>
			Wähle einen Mietvertrag, eine Vorjahresabrechnung oder beides. Beim lokalen Auslesen bleiben
			die Dateien auf deinem Gerät. Erst wenn du die Angaben bestätigst, speichert mietkartei die
			geprüften Felder.
		</p>
		<p class="muted small">
			PDF, JPG oder PNG bis je 10 MB. Pro PDF bis zu 40 Seiten, davon bis zu 10 Scans mit deutscher
			Texterkennung.
		</p>
		<noscript><p>Für das lokale Auslesen brauchst du JavaScript.</p></noscript>
		<div class="form">
			{#each kinds as source (source)}
				<Field label={sources[source]}>
					<input
						type="file"
						accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
						disabled={!!progress}
						bind:files={selected[source]}
						onchange={() => (problem = '')}
					/>
				</Field>
			{/each}
		</div>
		{#if problem}
			<Alert tone="danger">
				<p>
					{problem}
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
		{#if data.aiExtraction?.available && needsConsent}
			<AiConsentPrompt
				company={data.aiExtraction.company ?? data.aiExtraction.providerLabel ?? 'den Anbieter'}
				onconsented={() => {
					aiConsentNeeded = false;
					problem = '';
				}}
			/>
		{/if}
		<div class="toolbar">
			<button
				type="button"
				disabled={!!progress || (!files.lease && !files.statement)}
				onclick={read}>Vorschläge prüfen</button
			>
			{#if data.aiExtraction?.available && !needsConsent}
				<button
					type="button"
					class="secondary"
					disabled={!!progress || (!files.lease && !files.statement)}
					onclick={() => readWithAi()}>Mit KI auslesen</button
				>
			{/if}
			<span role="status">{progress}</span>
		</div>
		{#if data.aiExtraction?.available && !needsConsent}
			<p class="muted small">
				„Mit KI auslesen“ sendet Text bzw. Seitenbilder an {data.aiExtraction.company ??
					data.aiExtraction.providerLabel}.
			</p>
		{/if}
	</div>
{:else}
	<h2 tabindex="-1" bind:this={heading}>Vorschläge prüfen</h2>
	<div class="toolbar">
		{#each kinds as source (source)}
			{#if files[source]}
				<button
					type="button"
					class="secondary small"
					onclick={() => (original = { source, page: 1, text: '' })}
				>
					{sources[source]} ansehen
				</button>
			{/if}
		{/each}
		{#if data.aiExtraction?.available && !needsConsent}
			<button
				type="button"
				class="secondary small"
				disabled={!!progress}
				onclick={() => readWithAi()}
			>
				Mit KI auslesen
			</button>
			<span class="muted small">
				Sendet Text bzw. Seitenbilder an {data.aiExtraction.company ??
					data.aiExtraction.providerLabel}.
			</span>
		{/if}
		{#if progress}<span role="status">{progress}</span>{/if}
	</div>
	{#if data.aiExtraction?.available && needsConsent}
		<AiConsentPrompt
			company={data.aiExtraction.company ?? data.aiExtraction.providerLabel ?? 'den Anbieter'}
			onconsented={() => {
				aiConsentNeeded = false;
				problem = '';
			}}
		/>
	{/if}
	{#if confirmAiOverwrite}
		<Alert tone="warning">
			<p>
				Du hast bereits Angaben geändert. „Mit KI auslesen“ überschreibt erkannte Felder mit den
				neuen KI-Vorschlägen.
			</p>
			<div class="toolbar">
				<button type="button" class="secondary small" onclick={() => readWithAi(true)}>
					Trotzdem mit KI auslesen
				</button>
				<button type="button" class="secondary small" onclick={() => (confirmAiOverwrite = false)}>
					Abbrechen
				</button>
			</div>
		</Alert>
	{/if}
	{#if problem}
		<Alert tone="danger">
			<p>
				{problem}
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
	{#if draft.warnings.length}
		<Alert tone="warning"
			>{#each draft.warnings as warning (warning)}<p>{warning}</p>{/each}</Alert
		>
	{/if}
	{#key draftVersion}
		<Review
			{data}
			{draft}
			hasLease={!!files.lease}
			hasStatement={!!files.statement}
			show={(line) => (original = line)}
			onedit={() => (reviewEdited = true)}
			discard={() => {
				selected = {};
				draft = undefined;
				aiNotice = '';
				problem = '';
				reviewEdited = false;
				confirmAiOverwrite = false;
			}}
		/>
	{/key}
	{#if original}
		<Original
			file={files[original.source]!}
			pages={pages[original.source]}
			line={original}
			close={() => (original = undefined)}
		/>
	{/if}
{/if}

<style>
	.card h2 {
		margin-top: 0;
	}
	.form {
		margin-block: 1.5rem;
	}
	.toolbar {
		margin-bottom: 1rem;
	}
	.card .toolbar {
		margin-bottom: 0;
	}
	input[type='file'] {
		max-width: 100%;
	}
</style>
