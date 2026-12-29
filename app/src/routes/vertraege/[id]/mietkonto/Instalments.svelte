<script lang="ts">
	import { enhance } from '$app/forms';
	import Alert from '#lib/components/Alert.svelte';
	import Field from '#lib/components/Field.svelte';
	import { formatDate, formatMonth } from '#lib/dates.ts';
	import { MAX_INSTALMENTS } from '#lib/domain/instalments.ts';
	import { formatCents } from '#lib/money.ts';
	import type { PageProps } from './$types';

	let { data, form }: Pick<PageProps, 'data' | 'form'> = $props();
	const view = $derived(data.instalments);
	const candidate = $derived(view.candidate);
	const owner = $derived(data.role === 'owner');
	const failed = $derived(form?.agreementError);
	const submitted = $derived(form && 'agreementValues' in form ? form.agreementValues : undefined);
	const values = $derived(failed && submitted?.revision === view.revision ? submitted : undefined);
	// A stale submission must also reload the amounts before the owner can try again.
	const refreshLedger = enhance(
		() =>
			({ update }) =>
				update({ refreshAll: true })
	);
</script>

{#if failed}
	<Alert tone="danger"><p>{failed}</p></Alert>
{:else if form?.agreementSaved}
	<Alert tone="success"><p>{form.agreementSaved}</p></Alert>
{/if}
{#if data.reminders.instalmentReview}
	<Alert tone="warning">
		<p id="ratenvereinbarung">
			<strong>Ratenvereinbarung prüfen.</strong> Die Miete oder eine frühere Zahlung hat sich
			geändert oder es gibt eine Rückzahlung, die auch eine Rückbuchung sein kann. Der Rückstand ist
			vorläufig. Prüfe Mietverlauf, Zahlungszuordnung und Vereinbarung. Bis zur Klärung sind
			Schreiben und die Kautionsabrechnung gesperrt.
			{#if !owner}
				Nur der Kontoinhaber kann die Vereinbarung beenden.
			{/if}
		</p>
	</Alert>
{/if}
{#each view.agreements as agreement (agreement.id)}
	<details class="agreement" open={!agreement.endDate}>
		<summary
			>Ratenvereinbarung für {formatMonth(agreement.rentMonth)} · {formatCents(agreement.amount)}
			{#if agreement.endDate}
				· beendet am {formatDate(agreement.endDate)}{/if}
		</summary>
		<p>
			Erfasst am {formatDate(agreement.startDate)} für die offene Miete, ursprünglich fällig am {formatDate(
				agreement.chargeDueDate
			)} ({formatCents(agreement.chargeAmount)}).
		</p>
		<ol>
			{#each agreement.terms as term (term.dueDate)}
				<li>{formatDate(term.dueDate)} · {formatCents(term.amount)}</li>
			{/each}
		</ol>
		<p class="muted small">
			Die Liste zeigt die vereinbarten Termine. Zahlungen stehen im Mietkonto. Bereits fällige
			Restbeträge findest du unten unter „Zahlungserinnerung und Mahnung“. Für die Raten berechnet
			mietkartei keine Verzugszinsen.
		</p>
		{#if agreement.endDate}
			<p>Bei Beendigung wurden spätere Raten zum {formatDate(agreement.endDate)} fällig.</p>
		{:else if owner}
			<details>
				<summary>Vereinbarung beenden</summary>
				{#key view.revision}
					<form method="POST" action="?/endAgreement" class="card" {@attach refreshLedger}>
						<input type="hidden" name="agreementId" value={agreement.id} />
						<input type="hidden" name="revision" value={view.revision} />
						<label class="form-wide">
							<input type="checkbox" name="confirmed" required />
							Die Vereinbarung ist erfüllt oder einvernehmlich beendet. Ein verbleibender Rest ist ab
							heute fällig.
						</label>
						<div class="form-actions">
							<button type="submit" class="secondary">Ende bestätigen</button>
						</div>
					</form>
				{/key}
			</details>
		{/if}
	</details>
{/each}
{#if owner && candidate}
	<details class="agreement" open={!!values}>
		<summary>Ratenvereinbarung erfassen</summary>
		<p>
			Für die älteste offene Monatsmiete ohne bisherige Vereinbarung, {formatMonth(
				candidate.rentMonth
			)}. Fällig seit {formatDate(candidate.chargeDueDate)}, davon offen
			<strong>{formatCents(candidate.amount)}</strong>.
		</p>
		<p>
			Verteile genau diesen Betrag auf zwei bis {MAX_INSTALMENTS} Raten ab heute. Weitere Mieten bleiben
			fällig. Zahlungen ohne Mietmonat decken zuerst die ältesten fälligen Posten. Der Saldo bleibt unverändert.
		</p>
		{#key view.revision}
			<form
				method="POST"
				action="?/agreement"
				class="card"
				aria-label="Ratenvereinbarung erfassen"
				{@attach refreshLedger}
			>
				<input type="hidden" name="chargeId" value={candidate.chargeId} />
				<input type="hidden" name="revision" value={view.revision} />
				{#each Array(MAX_INSTALMENTS).keys() as i (i)}
					<Field rowStart label="{i + 1}. Rate fällig am{i < 2 ? '' : ' (optional)'}">
						<input
							type="date"
							min={data.today}
							name="date{i}"
							defaultValue={values?.[`date${i}`] ?? ''}
							required={i < 2}
						/>
					</Field>
					<Field label="{i + 1}. Rate in €">
						<input
							inputmode="decimal"
							name="amount{i}"
							defaultValue={values?.[`amount${i}`] ?? ''}
							required={i < 2}
						/>
					</Field>
				{/each}
				<label class="form-wide">
					<input type="checkbox" name="confirmed" required />
					Diese Fälligkeiten sind mit dem Mieter vereinbart. Ich habe die Zahlungseingänge geprüft.
				</label>
				<div class="form-actions">
					<button type="submit" class="secondary">Vereinbarung speichern</button>
				</div>
			</form>
		{/key}
	</details>
{/if}

<style>
	.agreement {
		margin-block: 1rem;
	}
	summary {
		cursor: pointer;
		font-weight: 600;
	}
</style>
