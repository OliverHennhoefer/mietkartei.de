<script lang="ts">
	import { formatDate } from '#lib/dates.ts';
	import type { StatementRecipient } from '#lib/domain/statement-recipient.ts';
	import Icon from '#lib/components/Icon.svelte';
	import RecipientSpelling from '#lib/components/RecipientSpelling.svelte';

	let {
		recipient,
		confirmed,
		statementId,
		canEdit
	}: {
		recipient: StatementRecipient;
		confirmed?: boolean;
		statementId: string;
		canEdit: boolean;
	} = $props();
</script>

<RecipientSpelling lines={recipient.lines} />
{#if recipient.reviewReason && recipient.endedOn}
	<p>
		<Icon name="alert" size={16} />
		<strong>Vertragsende am {formatDate(recipient.endedOn)}.</strong>
		{#if recipient.reviewReason === 'incomplete'}
			Die Postanschrift ist unvollständig.
		{:else if recipient.reviewReason === 'same'}
			Die Postanschrift entspricht der Objektadresse.
		{:else}
			Ohne eigene Postanschrift steht die Objektadresse im PDF.
		{/if}
		Ein Brief könnte die falsche Person erreichen.
		{#if canEdit}
			{#if recipient.tenantId}
				<a
					href="/mieter/{recipient.tenantId}/bearbeiten?return=/betriebskosten/abrechnungen/{statementId}#anschrift"
					>Postanschrift von {recipient.tenantName} bearbeiten</a
				>
			{:else}
				<a href="/vertraege/{recipient.leaseId}/bearbeiten">Vertragsparteien prüfen</a>
			{/if}
		{/if}
	</p>
{:else if confirmed}
	<span class="small muted"> · Anschrift bei Freigabe bestätigt</span>
{/if}

<style>
	p {
		margin: 0.25rem 0 0;
	}
</style>
