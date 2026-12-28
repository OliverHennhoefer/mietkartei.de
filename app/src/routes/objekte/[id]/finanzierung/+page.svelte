<script lang="ts">
	import { page } from '$app/state';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import FormDialog from '#lib/components/FormDialog.svelte';
	import Field from '#lib/components/Field.svelte';
	import Money from '#lib/components/Money.svelte';
	import { formatDate } from '#lib/dates.ts';
	import { formatCentsPlain } from '#lib/money.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	const base = $derived(`/objekte/${data.property.id}/finanzierung`);
	const opened = $derived(
		data.loans.find((row) => row.id === page.url.searchParams.get('bearbeiten'))
	);
	const values = $derived(form?.values);
	const errors = $derived(form?.errors);
</script>

<h2 class="visually-hidden">Finanzierung</h2>
{#if data.loans.length === 0}
	<EmptyState
		title="Noch kein Darlehen"
		text="Erfasse hier die Darlehen des Objekts, um die Restschuld und den nächsten Termin zur Anschlussfinanzierung zu sehen."
	/>
	{#if data.property.loanAmount !== null}
		<p>
			Unter Rendite ist bisher eine Darlehenssumme von <Money cents={data.property.loanAmount} /> eingetragen.
			Mit dem ersten Darlehen gilt dort stattdessen die Summe der erfassten Darlehen.
		</p>
	{/if}
{:else}
	<div class="table-wrap">
		<table class="table" aria-label="Darlehen">
			<thead
				><tr
					><th>Bank</th><th>Auszahlung</th><th class="num">Betrag</th><th class="num"
						>Sollzins p. a.</th
					><th class="num">Rate im Monat</th><th class="num">Restschuld heute</th><th
						>Zinsbindung bis</th
					><th class="num">Restschuld am Ende</th></tr
				></thead
			>
			<tbody>
				{#each data.loans as loan (loan.id)}
					<tr id="darlehen-{loan.id}">
						<td
							>{#if data.role === 'viewer'}{loan.bank}{:else}<a
									href="?bearbeiten={loan.id}"
									data-sveltekit-reset="false">{loan.bank}</a
								>{/if}</td
						>
						<td>{formatDate(loan.disbursementDate)}</td>
						<td class="number"><Money cents={loan.principal} /></td>
						<td class="number">{String(loan.annualRate).replace('.', ',')} %</td>
						<td class="number"><Money cents={loan.payment} /></td>
						<td class="number"
							>{#if loan.balance !== null}<Money
									cents={loan.balance}
								/>{:else}{loan.disbursementDate > data.today
									? 'Noch nicht ausgezahlt'
									: 'Zinsbindung beendet'}{/if}</td
						>
						<td>{formatDate(loan.fixedUntilDate)}</td>
						<td class="number"><Money cents={loan.atEnd!} /></td>
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
	<p class="muted small">
		Die Restschuld ist eine Schätzung bis zum Ende der Zinsbindung. Die erste Rate fällt einen Monat
		nach Auszahlung an, danach monatlich am Auszahlungstag oder am Monatsende. Sondertilgungen sind
		nicht berücksichtigt.
	</p>
{/if}
<p>
	Für den <a href="/auswertung/rendite?objekt={data.property.id}">Cashflow</a> zählen deine
	Buchungen. Die tatsächlichen Jahreszinsen trägst du unter
	<a href="/objekte/{data.property.id}/steuer">Steuer</a> ein.
</p>

{#if page.url.searchParams.has('neu') || opened}
	{#key opened?.id}
		<FormDialog
			title={opened ? 'Darlehen bearbeiten' : 'Darlehen anlegen'}
			action="?/save"
			close={base}
			deleteAction={opened ? '?/delete' : undefined}
			deleteMessage="Darlehen löschen? Buchungen und Steuerangaben bleiben erhalten."
		>
			{#if opened}<input type="hidden" name="id" value={opened.id} />{/if}
			<Field label="Bank" error={errors?.bank}
				><input
					name="bank"
					maxlength="120"
					required
					defaultValue={values?.bank ?? opened?.bank ?? ''}
				/></Field
			>
			<Field label="Darlehenssumme (€)" error={errors?.principal}
				><input
					name="principal"
					inputmode="decimal"
					required
					defaultValue={values?.principal ?? (opened ? formatCentsPlain(opened.principal) : '')}
				/></Field
			>
			<Field label="Auszahlungsdatum" error={errors?.disbursementDate}
				><input
					name="disbursementDate"
					type="date"
					required
					defaultValue={values?.disbursementDate ?? opened?.disbursementDate ?? ''}
				/></Field
			>
			<Field label="Sollzins pro Jahr (%)" error={errors?.annualRate}
				><input
					name="annualRate"
					inputmode="decimal"
					required
					defaultValue={values?.annualRate ??
						(opened ? String(opened.annualRate).replace('.', ',') : '')}
				/></Field
			>
			<Field label="Monatliche Rate (€)" error={errors?.payment}
				><input
					name="payment"
					inputmode="decimal"
					required
					defaultValue={values?.payment ?? (opened ? formatCentsPlain(opened.payment) : '')}
				/></Field
			>
			<Field label="Ende der Zinsbindung" error={errors?.fixedUntilDate}
				><input
					name="fixedUntilDate"
					type="date"
					required
					defaultValue={values?.fixedUntilDate ?? opened?.fixedUntilDate ?? ''}
				/></Field
			>
			<Field label="Anschlussfinanzierung prüfen (Monate vorher)" error={errors?.leadMonths}
				><input
					name="leadMonths"
					type="number"
					min="1"
					max="36"
					required
					defaultValue={values?.leadMonths ?? opened?.leadMonths ?? 6}
				/></Field
			>
		</FormDialog>
	{/key}
{/if}
