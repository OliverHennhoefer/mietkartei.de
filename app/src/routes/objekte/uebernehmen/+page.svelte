<script lang="ts">
	import { setContext, tick } from 'svelte';
	import Alert from '#lib/components/Alert.svelte';
	import Field from '#lib/components/Field.svelte';
	import PageHeader from '#lib/components/PageHeader.svelte';
	import {
		sources,
		suggestPortfolio,
		type Source,
		type SourceLine,
		type Suggestions
	} from '#lib/domain/portfolio-import.ts';
	import Original from './Original.svelte';
	import Review from './Review.svelte';
	import type { PageProps } from './$types';

	setContext('form-heading-level', 2);
	let { data }: PageProps = $props();
	const kinds = Object.keys(sources) as Source[];
	// bind:files also picks up a file selected before hydration.
	let selected = $state<Partial<Record<Source, FileList>>>({});
	const files = $derived({ lease: selected.lease?.[0], statement: selected.statement?.[0] });
	let pages = $state({ lease: 0, statement: 0 });
	let progress = $state('');
	let problem = $state('');
	let draft = $state.raw<Suggestions>();
	let original = $state<SourceLine>();
	let heading = $state<HTMLHeadingElement>();

	async function read() {
		problem = '';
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
		await tick();
		heading?.focus();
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
			Wähle einen Mietvertrag, eine Vorjahresabrechnung oder beides. Die Dateien bleiben auf deinem
			Gerät. Erst wenn du die Angaben bestätigst, speichert mietkartei die geprüften Felder.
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
		{#if problem}<Alert tone="danger"><p>{problem}</p></Alert>{/if}
		<div class="toolbar">
			<button
				type="button"
				disabled={!!progress || (!files.lease && !files.statement)}
				onclick={read}>Vorschläge prüfen</button
			>
			<span role="status">{progress}</span>
		</div>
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
	</div>
	{#if draft.warnings.length}
		<Alert tone="warning"
			>{#each draft.warnings as warning (warning)}<p>{warning}</p>{/each}</Alert
		>
	{/if}
	<Review
		{data}
		{draft}
		hasLease={!!files.lease}
		hasStatement={!!files.statement}
		show={(line) => (original = line)}
		discard={() => {
			selected = {};
			draft = undefined;
		}}
	/>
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
