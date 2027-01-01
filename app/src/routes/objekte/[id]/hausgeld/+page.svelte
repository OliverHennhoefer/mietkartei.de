<script lang="ts">
	import { page } from '$app/state';
	import FormDialog from '#lib/components/FormDialog.svelte';
	import AssociationStatementFields from '#lib/components/AssociationStatementFields.svelte';
	import Hints from '#lib/components/Hints.svelte';
	import Money from '#lib/components/Money.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import { formatDate, today } from '#lib/dates.ts';
	import { balanceText } from '#lib/domain/association.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	// ?neu opens the create dialog; it stays open while the server refuses the input.
	const creating = $derived(page.url.searchParams.has('neu'));

	// The Hausgeldabrechnung most often entered is last year's.
	const defaultYear = Number(today().slice(0, 4)) - 1;
	const year = (start: string) => start.slice(0, 4);
</script>

<!-- The heading and tab bar come from the layout; this page is the "Hausgeld" tab. -->
<h2 class="visually-hidden">Hausgeldabrechnungen</h2>
{#if data.property.kind === 'condominium'}
	<div class="toolbar">
		<a class="button secondary" href="/objekte/{data.property.id}/hausgeld/schluessel">
			Schlüssel der WEG
		</a>
		{#if data.role !== 'viewer'}
			<a class="button secondary" href="/objekte/{data.property.id}/hausgeld/importieren">
				<Icon name="file" size={16} /> WEG-Abrechnung importieren
			</a>
			<span class="muted small">PDF prüfen und Positionen als Belege übernehmen</span>
		{/if}
	</div>
{/if}
<p class="muted">
	mietkartei vergleicht den Anteil deiner Wohnung mit den Ausgaben der Kategorie „Hausgeld (WEG)“
	und den Belegen für die Nebenkostenabrechnung.
</p>

{#if data.statements.length === 0}
	<p>Für dieses Objekt ist noch keine Hausgeldabrechnung erfasst.</p>
{:else}
	<ul class="list" aria-label="Hausgeldabrechnungen">
		{#each data.statements as statement (statement.id)}
			<li class="card statement">
				<div>
					<a href="/objekte/{data.property.id}/hausgeld/{statement.id}">
						<strong
							>Wirtschaftsjahr {formatDate(statement.periodStart)} – {formatDate(
								statement.periodEnd
							)}</strong
						>
					</a>
				</div>
				<dl class="details">
					<dt>Umlagefähige Kosten</dt>
					<dd>
						<Money cents={statement.allocableCosts} />
						<span class="muted small">
							· als Belege erfasst <Money cents={statement.allocableRecorded} /> ·
							<a
								href="/betriebskosten/belege?property={data.property.id}&year={year(
									statement.periodStart
								)}">Belege</a
							>
						</span>
					</dd>
					<dt>Nicht umlagefähige Kosten</dt>
					<dd><Money cents={statement.nonAllocableCosts} /></dd>
					<dt>Zuführung zur Rücklage</dt>
					<dd><Money cents={statement.reserveContribution} /></dd>
					<dt>Kosten gesamt</dt>
					<dd><Money cents={statement.costsTotal} /></dd>
					{#if statement.associationIncome}
						<dt>Abzüglich Erträge</dt>
						<dd><Money cents={statement.associationIncome} /></dd>
						<dt>Kosten nach Abzug der Erträge</dt>
						<dd><Money cents={statement.netCosts} /></dd>
					{/if}
					{#if statement.reserveWithdrawal}
						<dt>Entnahme aus der Rücklage</dt>
						<dd><Money cents={statement.reserveWithdrawal} /></dd>
					{/if}
					<dt>Hausgeld laut Wirtschaftsplan</dt>
					<dd><Money cents={statement.feesDue} /></dd>
					<dt>Abrechnungsspitze</dt>
					<dd>
						{balanceText(statement.statedBalance ?? statement.computedBalance)}
						<span class="muted small"
							>{statement.statedBalance === null ? '(errechnet)' : '(laut Verwalter)'}</span
						>
					</dd>
					<dt>Hausgeld gezahlt</dt>
					<dd>
						<Money cents={statement.feesPaid} />
						<span class="muted small">
							· <a href="/auswertung/ausgaben">Ausgaben</a>
						</span>
					</dd>
					<dt>Mit dem gezahlten Hausgeld</dt>
					<dd>{balanceText(statement.settlement)}</dd>
				</dl>
				<Hints hints={statement.findings} />
			</li>
		{/each}
	</ul>
{/if}

{#if creating}
	<FormDialog
		title="Hausgeldabrechnung erfassen"
		action="?/create"
		submitLabel="Hausgeldabrechnung erfassen"
		close={page.url.pathname}
	>
		<AssociationStatementFields {defaultYear} errors={form?.errors} values={form?.values} />
	</FormDialog>
{/if}

<style>
	.statement {
		flex-direction: column;
		align-items: stretch;
	}
</style>
