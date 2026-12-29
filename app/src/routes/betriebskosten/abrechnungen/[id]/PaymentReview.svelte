<script lang="ts">
	import Alert from '#lib/components/Alert.svelte';
	import Money from '#lib/components/Money.svelte';
	import { formatDate } from '#lib/dates.ts';
	import { formatIban } from '#lib/domain/bank-matching.ts';
	import { DUE_DAYS, leaseLabel, type LeaseStatement } from '#lib/domain/statement.ts';
	import { paymentGroups, type PaymentPreview } from '#lib/domain/statement-payment.ts';

	let {
		leases,
		previews,
		propertyId,
		canManageBanks,
		justified
	}: {
		leases: LeaseStatement[];
		previews: Record<string, PaymentPreview>;
		propertyId: string;
		canManageBanks: boolean;
		justified: boolean;
	} = $props();

	const groups = $derived(paymentGroups(leases, previews, justified));
	const limited = $derived(
		Object.values(previews).some(
			(entry) => entry.destination !== null && entry.amount !== entry.justifiedAmount
		)
	);
	const issues = {
		none: 'Es ist kein Mietkonto hinterlegt.',
		unassigned: 'Es ist kein eindeutiges Mietkonto zugeordnet.',
		holder: 'Der Kontoinhaber fehlt.',
		iban: 'Die IBAN ist ungültig.',
		spelling: 'Der Name des Kontoinhabers lässt sich im PDF nicht unverändert drucken.'
	};
	const sources = {
		lease: 'am Mietvertrag gewählt',
		property: 'vom Objekt übernommen',
		single: 'einziges Mietkonto'
	};
</script>

{#snippet review(list: typeof groups)}
	{#each list as { key, destination, sharedBankId, entries: payments } (key)}
		{#snippet entries()}
			<ul>
				{#each payments as { lease: { leaseId, units, tenants, occupancy, paymentSource: source }, amount } (leaseId)}
					<li>
						<strong><Money cents={amount} /></strong> · {leaseLabel(units, tenants)}
						<span class="small">({formatDate(occupancy.start)} – {formatDate(occupancy.end)})</span>
						{#if destination.kind === 'transfer'}
							{#if source && source.kind !== 'none' && source.kind !== 'unassigned'}
								· {sources[source.kind]}
							{/if}
						{:else if canManageBanks && destination.issue !== 'none'}
							{#if destination.issue === 'holder' || destination.issue === 'spelling'}
								{#if !sharedBankId && source?.bankId}
									· <a href="/bank/konten?bearbeiten={source.bankId}">Kontoinhaber prüfen</a>
								{/if}
							{:else}
								· <a href="/vertraege/{leaseId}#mietkonto">Mietkonto am Vertrag wählen</a>
							{/if}
						{/if}
					</li>
				{/each}
			</ul>
		{/snippet}
		{#if destination.kind === 'transfer'}
			<div class="card">
				<strong>Überweisung an {destination.holder}</strong> · IBAN {formatIban(destination.iban)}
				{@render entries()}
			</div>
		{:else}
			<Alert tone="warning" role="note">
				<p>
					<strong>{issues[destination.issue]}</strong>
					{#if canManageBanks}
						{#if destination.issue === 'none' || destination.issue === 'iban'}
							<a href="/bank/konten?neu=mietkonto">Mietkonto anlegen</a>
						{:else if destination.issue === 'unassigned'}
							<a href="/objekte/{propertyId}#mietkonto">Mietkonto am Objekt wählen</a>
						{:else if sharedBankId}
							<a href="/bank/konten?bearbeiten={sharedBankId}">Kontoinhaber prüfen</a>
						{/if}
					{/if}
				</p>
				{@render entries()}
				<p>
					Du kannst trotzdem freigeben. Im PDF stehen Betrag und Frist mit der Bitte, den
					Zahlungsweg abzustimmen. IBAN und GiroCode entfallen.
				</p>
			</Alert>
		{/if}
	{:else}
		<p>Die PDFs enthalten keine Zahlungsaufforderung.</p>
	{/each}
{/snippet}

{#if groups.length || limited}
	<section id="zahlungswege" tabindex="-1" aria-label="Zahlungswege im PDF">
		<h3>Zahlungswege im PDF</h3>
		<p>Nachzahlungen sind {DUE_DAYS} Tage nach Zugang fällig.</p>
		{@render review(groups)}
		{#if limited}
			<noscript>
				<h4>Bei Auswahl von „Verspätung nicht zu vertreten“</h4>
				{@render review(paymentGroups(leases, previews, true))}
			</noscript>
		{/if}
	</section>
{/if}

<style>
	section {
		scroll-margin-block-start: calc(var(--header-height) + 0.5rem);
		overflow-wrap: anywhere;
	}
	.card {
		margin-bottom: 1rem;
	}
	ul {
		margin: 0.5rem 0;
		padding-inline-start: 1.25rem;
	}
</style>
