<script lang="ts">
	import Alert from '#lib/components/Alert.svelte';
	import Field from '#lib/components/Field.svelte';
	import Money from '#lib/components/Money.svelte';
	import { formatDate, type IsoDate } from '#lib/dates.ts';
	import { suggestionSourceLabels } from '#lib/domain/bank-matching.ts';
	import type { ReminderBankReview } from '#lib/server/reminder-bank.ts';

	let { review, today }: { review: NonNullable<ReminderBankReview>; today: IsoDate } = $props();
	const stale = $derived(
		review.accounts.filter((account) => !account.until || account.until < today)
	);
</script>

<section class="form-wide" aria-label="Zahlungseingänge prüfen">
	{#if stale.length}
		<Alert tone="warning" role="note">
			<p><strong>Bankdaten prüfen</strong></p>
			{#each stale as account (account.id)}
				<p>
					{account.name} · {account.until
						? `Letzte Buchung oder letzter Abruf am ${formatDate(account.until)}`
						: 'Noch keine Bankdaten'}
				</p>
			{/each}
			<p>Neuere Zahlungen können fehlen. <a href="/bank">Bank öffnen</a></p>
		</Alert>
	{/if}

	{#if review.matches.length}
		<strong>Mögliche Zahlungseingänge</strong>
		<p>Prüfe die Umsätze vor dem Schreiben. Erst eine Zuordnung ändert den Rückstand.</p>
		<ul>
			{#each review.matches as match (match.id)}
				<li>
					<div>
						<strong><Money cents={match.amount} /></strong> · {match.counterpartName ||
							'Ohne Namen'}
						{#if match.purpose}<div class="small">{match.purpose}</div>{/if}
						<div class="muted small">
							{formatDate(match.bookingDate)} · {match.source === 'amount'
								? 'nur gleicher Betrag'
								: suggestionSourceLabels[match.source]}
						</div>
					</div>
					<a
						class="button secondary small"
						href={`/bank?umsatz=${encodeURIComponent(match.id)}&buchen=rent`}>Prüfen und zuordnen</a
					>
				</li>
			{/each}
		</ul>
		{#key review.key}
			<input type="hidden" name="reviewKey" value={review.key} />
			<Field
				label="Warum erstellst du das Schreiben trotzdem?"
				note="Die Begründung bleibt im internen Protokoll. Die Umsätze bleiben offen."
			>
				<input
					name="reviewReason"
					required
					maxlength="240"
					placeholder="z. B. Die Zahlung betrifft die Kaution."
				/>
			</Field>
		{/key}
	{:else}
		<p class="muted small">
			Kein passender offener Zahlungseingang seit dem {formatDate(review.from)}.
		</p>
	{/if}
</section>

<style>
	section {
		min-width: 0;
		overflow-wrap: anywhere;
	}
	p {
		margin: 0;
	}
	ul {
		list-style: none;
		padding: 0;
		margin: 0.75rem 0 1rem;
		border-top: 1px solid var(--color-border);
	}
	li {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		padding: 0.75rem 0;
		border-bottom: 1px solid var(--color-border);
	}
</style>
