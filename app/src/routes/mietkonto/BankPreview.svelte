<script lang="ts">
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import Balance from '#lib/components/Balance.svelte';
	import FormDialog from '#lib/components/FormDialog.svelte';
	import { formatDate } from '#lib/dates.ts';
	import { suggestionSourceLabels } from '#lib/domain/bank-matching.ts';
	import { formatCents } from '#lib/money.ts';
	import type { PageData } from './$types';

	let { row, payments, close }: NonNullable<PageData['review']> & { close: string } = $props();

	// Nothing is submitted. Each link leads to the ordinary bank review, which checks that
	// the transaction is still open. Closing the dialog discards the selection.
	let interactive = $state(false);
	onMount(() => {
		interactive = page.data.role !== 'viewer';
	});
	let selected = $state<string[]>([]);
	const amount = $derived(
		payments.reduce((sum, item) => (selected.includes(item.id) ? sum + item.amount : sum), 0)
	);
</script>

<FormDialog title="Bankeingänge prüfen" {close}>
	<div class="form-wide">
		<strong>{row.tenants || 'Mietvertrag ohne Mieter'}</strong> · {row.label}
		<p class="muted small">
			Diese offenen Bankumsätze könnten zum Mietvertrag passen.
			{#if interactive}Wähle Zahlungen aus, um den neuen Saldo zu sehen.{/if}
			Erst unter „Bank“ buchst du die Zahlung.
		</p>
		{#each payments as payment (payment.id)}
			<div class="payment">
				<div>
					{#if interactive}
						<label class="inline">
							<input type="checkbox" value={payment.id} bind:group={selected} />
							{formatCents(payment.amount)} · {payment.counterpartName || 'ohne Namen'}
						</label>
					{:else}
						<strong
							>{formatCents(payment.amount)} · {payment.counterpartName || 'ohne Namen'}</strong
						>
					{/if}
					<div class="small">
						{formatDate(payment.bookingDate)} · {payment.purpose || 'ohne Verwendungszweck'}
					</div>
					<div class="muted small">Vorschlag: {suggestionSourceLabels[payment.source]}</div>
				</div>
				<!-- Loading /bank can sync and book new transfers. Wait for an actual visit. -->
				<a
					class="button secondary small"
					href="/bank?umsatz={payment.id}"
					data-sveltekit-preload-data="false">In Bank öffnen</a
				>
			</div>
		{/each}
		<dl class="details" aria-live="polite">
			<dt>Gebuchter Saldo</dt>
			<dd><Balance cents={row.balance} overdue={false} label /></dd>
			{#if amount > 0}
				<dt>Saldo im Entwurf</dt>
				<dd><Balance cents={row.balance - amount} overdue={false} label /></dd>
				{#if row.overdue > 0}
					<dt>Heute noch fällig</dt>
					<dd>{formatCents(Math.max(0, row.overdue - amount))}</dd>
				{/if}
			{/if}
		</dl>
		{#if amount > 0}
			<button class="secondary small" type="button" onclick={() => (selected = [])}
				>Entwurf verwerfen</button
			>
		{:else if page.data.role !== 'viewer' && row.rentReceived}
			<p class="small">
				Kein Treffer?
				<a href="/vertraege/{row.leaseId}/mietkonto?neu=zahlung">Zahlung von Hand buchen</a>
			</p>
		{/if}
	</div>
</FormDialog>

<style>
	.payment {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
		padding-block: 0.8rem;
		border-top: 1px solid var(--color-border);
		overflow-wrap: anywhere;
	}
	.payment > div {
		flex: 1 1 15rem;
		min-width: 0;
	}
	.payment label {
		font-weight: 500;
	}
	.details {
		padding: 1rem;
		border-radius: var(--radius);
		background: var(--color-subtle);
	}
</style>
