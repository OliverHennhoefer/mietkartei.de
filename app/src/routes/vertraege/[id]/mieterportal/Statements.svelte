<script lang="ts">
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import Badge from '#lib/components/Badge.svelte';
	import Field from '#lib/components/Field.svelte';
	import Money from '#lib/components/Money.svelte';
	import { formatDate, formatDateTime, today } from '#lib/dates.ts';
	import { inquiryLabels, portalLinkStatus } from '#lib/domain/tenant-portal.ts';
	import { pluralize } from '#lib/format.ts';
	import type { PageProps } from './$types';

	const portal = $derived(page.data as Pick<PageProps['data'], 'lease' | 'link'>);
	const requested = $derived(page.url.searchParams.get('abrechnung'));

	let {
		statements,
		expired,
		viewer,
		form,
		statementQuery
	}: {
		statements: PageProps['data']['statements'];
		expired: boolean;
		viewer: boolean;
		form: PageProps['form'];
		statementQuery: string;
	} = $props();
</script>

<h2 id="abrechnungen">Abrechnungen im Mieterportal</h2>
<p class="muted small">
	{#if expired}
		Die Mieter können Antworten und Belege nicht mehr im Portal abrufen. Antworte ihnen direkt und
		vereinbare die Belegeinsicht mit ihnen. Wenn du deine Antwort im Portal speicherst, erledigst du
		die Erinnerung unter Aufgaben. Bei geändertem Vertragsende können die Mieter deine Antwort und
		freigegebene Belege wieder sehen.
	{:else}
		Jede Freigabe und jede Antwort gilt für alle Personen mit dem Link zu diesem Mietvertrag. Bei
		einer Korrektur gibst du die Belege für die neue Fassung separat frei.
	{/if}
</p>
<!-- Match only versions already loaded for this lease. The query also reaches the server. -->
{const selected = $derived(statements.find((entry) => entry.statementId === requested)?.id)}
{#each statements as statement (statement.id)}
	{@const pending = statement.inquiries.filter((entry) => !entry.repliedAt).length}
	{@const shared = statement.receipts.filter((file) => file.shared).length}
	<!-- Spread open only when true so hydration does not fold back a click made before JS loads. -->
	<details
		class="card"
		id="abrechnung-{statement.statementId}"
		{...(selected ? selected === statement.id : pending > 0) ||
		(form && 'resultId' in form && form.resultId === statement.id) ||
		(form && 'replied' in form && statement.inquiries.some((entry) => entry.id === form.replied)) ||
		(form &&
			'inquiryId' in form &&
			statement.inquiries.some((entry) => entry.id === form.inquiryId))
			? { open: true }
			: {}}
	>
		<summary>
			<strong>Abrechnung {statement.label}</strong>
			{#if statement.superseded}<Badge>Durch Korrektur ersetzt</Badge>{/if}
			{#if pending}<Badge tone="warning"
					>{pluralize(pending, 'offenes Anliegen', 'offene Anliegen')}</Badge
				>{/if}
			{#if statement.receipts.length}
				<span class="small muted"
					>Belege freigegeben · {shared} von {statement.receipts.length}</span
				>
			{/if}
		</summary>
		<p class="small muted">
			Zugestellt am {formatDate(statement.deliveredOn)} ·
			<a href="/betriebskosten/abrechnungen/{statement.statementId}#vertrag-{portal.lease.id}"
				>Abrechnung öffnen</a
			>
		</p>
		{#if selected === statement.id}
			{const status = $derived(
				expired ? 'expired' : portalLinkStatus(portal.lease.endDate, !!portal.link, today())
			)}
			<p class="small">
				{#if status === 'expired'}
					Die Zugangsfrist ist abgelaufen. Vereinbare die Belegeinsicht direkt und antworte den
					Mietern auf anderem Weg.
				{:else if status === 'missing'}
					Es gibt keinen Portallink. Erst mit einem Link können die Mieter deine Freigaben und
					Antworten sehen.
				{:else}
					Alle Personen mit dem Link zu diesem Mietvertrag sehen deine Freigaben und Antworten.
				{/if}
				<a href="#portalzugang">Portalzugang prüfen</a>
			</p>
		{/if}
		<h3>Belegeinsicht</h3>
		{#if statement.receipts.length}
			<p class="small muted">
				Prüfe jede Datei vor der Freigabe auf personenbezogene Daten Dritter. Lade bei Bedarf eine
				geschwärzte Kopie zum Beleg hoch.
			</p>
			<ul>
				{#each statement.receipts as receipt (receipt.id)}
					<li class="row">
						<div>
							<a
								href="/dokumente/{receipt.id}/herunterladen?inline=1"
								target="_blank"
								rel="noopener">{receipt.name}</a
							>
							<div class="small muted">{receipt.line}</div>
						</div>
						{#if viewer}
							<Badge>{receipt.shared ? 'freigegeben' : 'privat'}</Badge>
						{:else}
							<form method="POST" action="?/receipt{statementQuery}" use:enhance>
								<input type="hidden" name="resultId" value={statement.id} />
								<input type="hidden" name="documentId" value={receipt.id} />
								<input type="hidden" name="shared" value={receipt.shared ? '0' : '1'} />
								<button
									type="submit"
									class="secondary small"
									aria-label="{receipt.shared
										? 'Freigabe aufheben'
										: 'Beleg freigeben'} · {receipt.name}"
									>{receipt.shared ? 'Freigabe aufheben' : 'Beleg freigeben'}</button
								>
							</form>
						{/if}
					</li>
				{/each}
			</ul>
		{:else}
			<p class="muted small">Für diese Positionen liegen keine Belegdateien zur Freigabe vor.</p>
		{/if}
		<h3>Anliegen der Mieter</h3>
		{#each statement.inquiries as entry (entry.id)}
			<section>
				<div class="row">
					<strong>{inquiryLabels[entry.kind]} · {entry.line?.label ?? 'Gesamte Abrechnung'}</strong>
					{#if entry.repliedAt}<Badge tone="success">beantwortet</Badge>{:else}<Badge tone="warning"
							>offen</Badge
						>{/if}
				</div>
				<div class="muted small">{entry.reporter} · {formatDateTime(entry.createdAt)}</div>
				{#if entry.line}
					<div class="small">
						Mieteranteil <Money cents={entry.line.amount} /> · {entry.line.keyName} · {entry.line
							.share}
					</div>
				{/if}
				<p class="message">{entry.message}</p>
				{#if form && 'inquiryId' in form && form.inquiryId === entry.id}
					<p class="error" role="alert">{form.replyError}</p>
				{/if}
				{#if entry.repliedAt}
					<div class="muted small">Antwort vom {formatDateTime(entry.repliedAt)}</div>
					<p class="message">{entry.reply}</p>
				{:else if !viewer}
					<form method="POST" action="?/reply{statementQuery}" use:enhance>
						<input type="hidden" name="inquiryId" value={entry.id} />
						<Field label="Antwort im Mieterportal">
							<textarea name="reply" rows="3" required maxlength="2000"></textarea>
						</Field>
						<button type="submit" class="small">
							{expired ? 'Antwort im Portal speichern' : 'Antwort veröffentlichen'}
						</button>
					</form>
				{/if}
			</section>
		{:else}
			<p class="small muted">Noch keine Anliegen zu dieser Abrechnung.</p>
		{/each}
	</details>
{/each}

<style>
	details {
		margin: 0.75rem 0;
		overflow-wrap: anywhere;
		scroll-margin-block-start: calc(var(--header-height) + 0.5rem);
	}
	details:target {
		border-color: var(--color-text);
	}
	summary {
		cursor: pointer;
	}
	summary strong {
		margin-right: 0.75rem;
	}
	.row {
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		align-items: center;
		gap: 0.5rem;
	}
	ul {
		padding: 0;
		margin: 0;
	}
	li,
	section {
		border-top: 1px solid var(--color-border);
		padding-block: 0.75rem;
	}
	.message {
		white-space: pre-wrap;
	}
	section button {
		margin-top: 0.75rem;
	}
</style>
