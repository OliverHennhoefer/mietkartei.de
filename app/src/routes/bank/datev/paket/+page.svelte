<script lang="ts">
	import { page } from '$app/state';
	import Alert from '#lib/components/Alert.svelte';
	import FormDialog from '#lib/components/FormDialog.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import { MIN_YEAR } from '#lib/dates.ts';
	import { pluralize } from '#lib/format.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	const summary = $derived(data.summary);
	const year = $derived(summary.year);
	const upload = $derived(
		summary.findings.find((row) => row.uploadFor === page.url.searchParams.get('beleg'))
	);
	const groups = $derived(
		['DATEV', 'Bank', 'Belege', 'Anlage V']
			.map((name) => ({
				name,
				rows: summary.findings.filter((item) => item.group === name)
			}))
			.filter((group) => group.rows.length)
	);
</script>

<h2>Steuerberaterpaket {year}</h2>
<p class="muted">
	Das Paket umfasst alle Objekte deines Kontos, auch archivierte. Prüfe vor der Weitergabe an die
	Kanzlei, ob offene Bankumsätze private Angaben enthalten.
</p>

<form method="GET" class="toolbar" data-sveltekit-keepfocus>
	<label class="inline">
		Jahr
		<input type="number" name="jahr" min={MIN_YEAR} max={data.currentYear} value={year} required />
	</label>
	<button type="submit" class="secondary">Anzeigen</button>
	<a class="button" href="/bank/datev/paket/herunterladen?jahr={year}" download>
		<Icon name="download" size={14} /> Paket {year} herunterladen
	</a>
</form>

<dl class="card details" aria-label="Inhalt des Steuerberaterpakets">
	<dt>Anlage V</dt>
	<dd>{pluralize(summary.properties, 'Objekt', 'Objekte')} · PDF und CSV</dd>
	<dt>Belegjournal</dt>
	<dd>
		{summary.withReceipt} von {pluralize(summary.expenses, 'Ausgabe', 'Ausgaben')} mit Belegdatei
	</dd>
	<dt>Originale</dt>
	<dd>{pluralize(summary.files, 'Datei', 'Dateien')}</dd>
	<dt>DATEV</dt>
	<dd>
		{#if summary.bookings}
			{pluralize(summary.bookings, 'Buchung', 'Buchungen')}, davon {summary.linked} mit Beleglink
		{:else}
			Kein Buchungsstapel · <a href="/bank/datev?von={year}-01-01&bis={year}-12-31">DATEV prüfen</a>
		{/if}
	</dd>
	{#if summary.corrections}
		<dt>Stornoprotokoll</dt>
		<dd>{pluralize(summary.corrections, 'Korrektur', 'Korrekturen')}</dd>
	{/if}
</dl>

{#if summary.manualExpenses || summary.manualPayments}
	<p class="muted">
		Ohne Bankumsatz hast du {pluralize(summary.manualExpenses, 'Ausgabe', 'Ausgaben')} und {pluralize(
			summary.manualPayments,
			'Mietzahlung',
			'Mietzahlungen'
		)} erfasst. Diese Zahlungen fehlen im DATEV-Stapel.
	</p>
{/if}

{#if groups.length}
	<h2>Offene Punkte ({summary.findings.length})</h2>
	<p>Du kannst das Paket schon herunterladen. Die Übersicht im ZIP führt die offenen Punkte auf.</p>
	{#each groups as group (group.name)}
		<details class="card" open={group.rows.length <= 5}>
			<summary>{group.name} ({group.rows.length})</summary>
			<ul class="list">
				{#each group.rows as row (row)}
					<li>
						<a href={row.href}>{row.label}</a>
						<div class="muted">
							{row.message}
							{#if row.uploadFor}
								<a
									href="?jahr={year}&beleg={encodeURIComponent(row.uploadFor)}"
									data-sveltekit-reset={false}>Beleg hochladen</a
								>
							{/if}
						</div>
					</li>
				{/each}
			</ul>
		</details>
	{/each}
{:else}
	<Alert tone="success"
		><p>
			Keine offenen Punkte in den erfassten Daten. Prüfe, ob du alle Zahlungen und Belege des Jahres
			erfasst hast.
		</p></Alert
	>
{/if}

{#if upload}
	<FormDialog
		title="Beleg hochladen"
		action="?/attach"
		close="/bank/datev/paket?jahr={year}"
		upload
		submitLabel="Hochladen"
		error={form?.errors.file}
	>
		<p class="form-wide">{upload.label}</p>
		<label class="form-wide">
			Datei
			<input name="file" type="file" required />
			<span class="muted small">Höchstens 10 MB. Für DATEV eignen sich PDF, JPEG und PNG.</span>
		</label>
	</FormDialog>
{/if}

<style>
	input[type='number'] {
		width: 7rem;
	}
	.details {
		margin-bottom: 1.5rem;
	}
	details {
		margin-bottom: 0.75rem;
	}
	summary {
		cursor: pointer;
		font-weight: 500;
	}
	ul {
		margin-top: 1rem;
	}
	li {
		overflow-wrap: anywhere;
	}
</style>
