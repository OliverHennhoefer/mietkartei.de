<script lang="ts">
	import { enhance, type SubmitFunction } from '$app/forms';
	import { page } from '$app/state';
	import Alert from '#lib/components/Alert.svelte';
	import Badge from '#lib/components/Badge.svelte';
	import Field from '#lib/components/Field.svelte';
	import GuestFooter from '#lib/components/GuestFooter.svelte';
	import Money from '#lib/components/Money.svelte';
	import { formatDate, formatDateTime } from '#lib/dates.ts';
	import { balanceLabel } from '#lib/domain/statement.ts';
	import { inquiryLabels, portalPath } from '#lib/domain/tenant-portal.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	const statement = $derived(data.statement);
	const portal = $derived(portalPath(page.params.token!));
	const base = $derived(`${portal}/abrechnungen/${page.params.id}`);
	const errors = $derived<Partial<Record<string, string>>>(form?.errors ?? {});
	let selected = $derived(form?.values.itemId ?? page.url.searchParams.get('position') ?? '');
	const history = $derived(statement.inquiries);

	let sending = $state(false);
	const send: SubmitFunction = ({ formElement }) => {
		sending = true;
		return async ({ result, update }) => {
			try {
				await update();
				// The confirmation redirects to this same page, so SvelteKit keeps the form.
				if (result.type === 'redirect') formElement.reset();
			} finally {
				sending = false;
			}
		};
	};
</script>

<svelte:head>
	<title>Abrechnung {statement.label} | Mieterportal</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<div class="narrow statement">
	<div class="row small">
		<a href={portal}>← Mieterportal</a>
		<a href={base} target="_blank" rel="noopener">Abrechnung als PDF</a>
	</div>
	<h1>Abrechnung {statement.label}</h1>
	<p class="muted small">Betriebskosten · Zugestellt am {formatDate(statement.deliveredOn)}</p>
	{#if statement.superseded}
		<Alert tone="warning"
			><p>
				Diese Abrechnung wurde korrigiert. Die neuere Fassung finden Sie im <a href={portal}
					>Mieterportal</a
				>.
			</p></Alert
		>
	{/if}
	<div class="card">
		<div class="row">Ihre Kosten <Money cents={statement.costsTotal} /></div>
		<div class="row">Geleistete Vorauszahlungen <Money cents={statement.prepaymentsTotal} /></div>
		{#if statement.superseded || statement.balance !== statement.claim}
			<div class="row total">
				Rechnerische Differenz
				<Money cents={statement.balance} />
			</div>
		{/if}
		{#if !statement.superseded}
			<strong class="row" class:total={statement.balance === statement.claim}>
				{balanceLabel(statement.claim)}
				<Money cents={Math.abs(statement.claim)} />
			</strong>
			{#if statement.balance !== statement.claim}
				<p class="small muted">
					Die Nachforderung wurde wegen der Abrechnungsfrist begrenzt (§ 556 Abs. 3 BGB).
				</p>
			{/if}
		{/if}
	</div>
	<div class="toolbar small">
		<a href="#anliegen">Anliegen senden</a>
		{#if history.length}<a href="#nachrichten">Nachrichten und Antworten ({history.length})</a>{/if}
	</div>

	<h2>Positionen und Belege</h2>
	<div class="card">
		{#each statement.lines as line (line.itemId)}
			<section>
				<div class="row">
					<strong>{line.label}</strong>
					<strong><Money cents={line.amount} /></strong>
				</div>
				<div class="muted small">
					{#if line.associationTotal !== undefined}
						Gesamtkosten der WEG <Money cents={line.associationTotal} />
					{:else}
						Gesamtkosten <Money cents={line.itemTotal} />
					{/if}
					{#if line.allocated !== line.itemTotal}
						· davon umgelegt <Money cents={line.allocated} />{/if}
					<div>{line.keyName} · {line.keyTotal}</div>
					<div>{line.share}</div>
				</div>
				<div class="toolbar small">
					{#each line.receipts as receipt (receipt.id)}
						<a href="{base}/belege/{receipt.id}" target="_blank" rel="noopener">{receipt.name}</a>
					{/each}
					<a
						href="?position={encodeURIComponent(line.itemId)}#anliegen"
						onclick={() => (selected = line.itemId)}>Zu dieser Position schreiben</a
					>
				</div>
			</section>
		{:else}
			<p>Diese Abrechnung enthält keine einzelnen Kostenpositionen.</p>
		{/each}
	</div>

	<h2 id="anliegen">Anliegen zur Abrechnung</h2>
	<p class="muted">
		Sie können eine Frage stellen, Belegeinsicht anfordern oder eine Einwendung einreichen.
		Beschreiben Sie bei einer Einwendung bitte genau, was Sie beanstanden.
	</p>
	<form method="POST" action="{base}/details#anliegen" class="card" use:enhance={send}>
		<Field label="Position" error={errors.itemId}>
			<select name="itemId" bind:value={selected}>
				<option value="">Gesamte Abrechnung</option>
				{#each statement.lines as line (line.itemId)}
					<option value={line.itemId}>{line.label}</option>
				{/each}
			</select>
		</Field>
		<Field label="Art des Anliegens" error={errors.kind}>
			<select name="kind" required>
				{#each Object.entries(inquiryLabels) as [kind, label] (kind)}
					<option value={kind} selected={form?.values.kind === kind}>{label}</option>
				{/each}
			</select>
		</Field>
		<Field label="Ihr Name" error={errors.reporter}>
			<input
				name="reporter"
				required
				maxlength="100"
				autocomplete="name"
				defaultValue={form?.values.reporter ?? ''}
			/>
		</Field>
		<Field label="Ihre Nachricht" error={errors.message}>
			<textarea name="message" rows="4" required maxlength="2000"
				>{form?.values.message ?? ''}</textarea
			>
		</Field>
		<div class="muted small">
			Alle Personen mit dem Link zu diesem Mietvertrag sehen Ihren Namen, Ihre Nachricht und die
			Antwort. Bitte achten Sie auf geltende Fristen. Die Nachricht ändert keine Beträge oder
			Fälligkeiten.
		</div>
		<div class="form-actions">
			<button type="submit" disabled={sending}>Anliegen senden</button>
		</div>
	</form>

	{#if history.length}
		<h2 id="nachrichten">Nachrichten und Antworten</h2>
		{#if data.sent && history.some((entry) => entry.id === data.sent && !entry.repliedAt)}
			<Alert tone="success"
				><p>Ihr Anliegen ist eingegangen. Die Antwort finden Sie später auf dieser Seite.</p></Alert
			>
		{/if}
		<div class="card">
			{#each history as entry (entry.id)}
				<section>
					<div class="row">
						<strong
							>{inquiryLabels[entry.kind]} · {statement.lines.find(
								(line) => line.itemId === entry.itemId
							)?.label ?? 'Gesamte Abrechnung'}</strong
						>
						{#if entry.repliedAt}<Badge tone="success">beantwortet</Badge>{:else}<Badge
								>eingegangen</Badge
							>{/if}
					</div>
					<div class="small muted">{entry.reporter} · {formatDateTime(entry.createdAt)}</div>
					<p class="message">{entry.message}</p>
					{#if entry.repliedAt}
						<div class="reply">
							<strong>Antwort des Vermieters</strong> · {formatDateTime(entry.repliedAt)}
							<p class="message">{entry.reply}</p>
						</div>
					{/if}
				</section>
			{/each}
		</div>
	{/if}
	<GuestFooter hosted={data.hosted} />
</div>

<style>
	.statement {
		max-width: 44rem;
		overflow-wrap: anywhere;
	}
	.statement > h1 {
		margin-top: 1.5rem;
		text-align: left;
	}
	.statement > .row {
		align-items: center;
	}
	.row {
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		align-items: baseline;
		gap: 0.25rem 1rem;
	}
	.row + .row,
	.toolbar,
	.reply {
		margin-top: 0.75rem;
	}
	.toolbar {
		margin-bottom: 0;
	}
	.total,
	section + section {
		border-top: 1px solid var(--color-border);
		padding-top: 1rem;
	}
	section + section {
		margin-top: 1rem;
	}
	.message {
		white-space: pre-wrap;
		margin: 0.5rem 0;
	}
	.reply {
		padding: 0.75rem 1rem;
		background: var(--color-subtle);
		border-left: 3px solid var(--color-border);
	}
	h2 {
		scroll-margin-top: 1rem;
	}
	select {
		max-width: 100%;
	}
</style>
