<script lang="ts">
	import Badge from '#lib/components/Badge.svelte';
	import Money from '#lib/components/Money.svelte';
	import { formatDate } from '#lib/dates.ts';
	import { balanceLabel } from '#lib/domain/statement.ts';

	let {
		leaseId,
		names,
		units,
		period,
		amount,
		deliveredOn,
		superseded
	}: {
		leaseId: string;
		names: string;
		units: string;
		period: string;
		amount: number;
		/** Undefined on a draft, null if no date has been recorded. */
		deliveredOn?: string | null;
		superseded: boolean;
	} = $props();
</script>

<header>
	<div class="party" id="mietpartei-{leaseId}">
		<h3><a href="/vertraege/{leaseId}">{names || units}</a></h3>
		<div class="occupancy small">
			{#if names}<span>{units}</span>{/if}
			<span class="muted">{period}</span>
		</div>
	</div>
	<div class={['amount', { credit: amount < 0 }]}>
		<span class="small">{balanceLabel(amount)}</span>
		<strong><Money cents={Math.abs(amount)} /></strong>
	</div>
	{#if deliveredOn}
		<Badge tone="success">Zugang am {formatDate(deliveredOn)}</Badge>
	{:else if deliveredOn === null}
		<Badge tone={superseded ? 'neutral' : 'warning'}>
			{superseded ? 'Kein Zugang erfasst' : 'Zugang offen'}
		</Badge>
	{/if}
</header>

<style>
	header {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem 1rem;
	}
	.party {
		flex: 1 1 12rem;
	}
	.occupancy {
		display: flex;
		flex-wrap: wrap;
		column-gap: 1rem;
	}
	h3 {
		margin: 0;
		font-size: var(--text-lg);
	}
	.amount {
		text-align: right;
	}
	strong {
		display: block;
		font-size: var(--text-xl);
		letter-spacing: -0.035em;
	}
	.credit {
		color: var(--color-success);
	}
	@media (max-width: 40rem) {
		header {
			align-items: start;
			gap: 0.5rem;
		}
		strong {
			font-size: var(--text-lg);
		}
	}
</style>
