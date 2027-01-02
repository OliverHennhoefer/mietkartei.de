<script lang="ts">
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import AssistantDraftConsent from '#lib/components/AssistantDraftConsent.svelte';
	import Badge from '#lib/components/Badge.svelte';
	import Field from '#lib/components/Field.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import Money from '#lib/components/Money.svelte';
	import { requestDraft, type InquiryReplyDraft } from '#lib/assistant-drafts.ts';
	import { formatDate, formatDateTime, today } from '#lib/dates.ts';
	import { inquiryLabels, portalLinkStatus } from '#lib/domain/tenant-portal.ts';
	import { pluralize } from '#lib/format.ts';
	import type { PageProps } from './$types';

	const portal = $derived(
		page.data as Pick<PageProps['data'], 'lease' | 'link'> & { aiDrafts?: boolean }
	);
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

	let replyTexts = $state<Record<string, string>>({});
	let draftingId = $state<string | null>(null);
	let draftErrors = $state<Record<string, string>>({});
	let draftConsentNeeded = $state<Record<string, boolean>>({});
	let draftedIds = $state<Record<string, boolean>>({});
	let pendingDrafts = $state<Record<string, string>>({});

	async function draftReply(inquiryId: string, afterConsent = false) {
		if (draftingId) return;
		draftingId = inquiryId;
		draftErrors = { ...draftErrors, [inquiryId]: '' };
		draftConsentNeeded = { ...draftConsentNeeded, [inquiryId]: false };
		const leaseId = portal.lease.id;
		const result = await requestDraft<InquiryReplyDraft>({
			kind: 'inquiry_reply',
			leaseId,
			inquiryId
		});
		draftingId = null;
		if (!result.ok) {
			draftErrors = { ...draftErrors, [inquiryId]: result.error };
			draftConsentNeeded = {
				...draftConsentNeeded,
				[inquiryId]: Boolean(result.consentNeeded) && !afterConsent
			};
			return;
		}
		if (result.draft.kind === 'inquiry_reply') {
			const existing = (replyTexts[inquiryId] ?? '').trim();
			if (existing) {
				pendingDrafts = { ...pendingDrafts, [inquiryId]: result.draft.reply };
			} else {
				replyTexts = { ...replyTexts, [inquiryId]: result.draft.reply };
				draftedIds = { ...draftedIds, [inquiryId]: true };
			}
		}
	}

	function applyPendingDraft(inquiryId: string) {
		const draft = pendingDrafts[inquiryId];
		if (!draft) return;
		replyTexts = { ...replyTexts, [inquiryId]: draft };
		draftedIds = { ...draftedIds, [inquiryId]: true };
		pendingDrafts = { ...pendingDrafts, [inquiryId]: '' };
	}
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
							<textarea
								id="reply-{entry.id}"
								name="reply"
								rows="3"
								required
								maxlength="2000"
								value={replyTexts[entry.id] ?? ''}
								oninput={(event) => {
									replyTexts = { ...replyTexts, [entry.id]: event.currentTarget.value };
								}}></textarea>
						</Field>
						<div class="reply-actions">
							<button type="submit" class="small">
								{expired ? 'Antwort im Portal speichern' : 'Antwort veröffentlichen'}
							</button>
							{#if portal.aiDrafts}
								<button
									type="button"
									class="secondary small ai-draft"
									disabled={draftingId !== null}
									aria-label="Antwort mit KI entwerfen · {inquiryLabels[entry.kind]} · {entry.line
										?.label ?? 'Gesamte Abrechnung'}"
									onclick={() => draftReply(entry.id)}
								>
									<Icon name="robot" size={14} />
									{draftingId === entry.id ? 'Entwurf wird erstellt …' : 'Mit KI entwerfen'}
								</button>
							{/if}
						</div>
						{#if draftErrors[entry.id]}
							<p class="error small" role="alert">{draftErrors[entry.id]}</p>
						{/if}
						{#if draftConsentNeeded[entry.id]}
							<AssistantDraftConsent onconsented={() => draftReply(entry.id, true)} />
						{/if}
						{#if pendingDrafts[entry.id]}
							<div class="draft-preview" role="status">
								<p class="small muted">
									Dein bisheriger Text bleibt erhalten. Möchtest du den KI-Entwurf übernehmen?
								</p>
								<p class="message small">{pendingDrafts[entry.id]}</p>
								<div class="reply-actions">
									<button
										type="button"
										class="secondary small"
										onclick={() => applyPendingDraft(entry.id)}
									>
										In Antwort übernehmen
									</button>
									<button
										type="button"
										class="secondary small"
										onclick={() => {
											pendingDrafts = { ...pendingDrafts, [entry.id]: '' };
										}}
									>
										Verwerfen
									</button>
								</div>
							</div>
						{/if}
						{#if draftedIds[entry.id]}
							<p class="muted small" role="status">
								KI-Entwurf eingefügt – bitte vor dem Veröffentlichen prüfen und bei Bedarf anpassen.
							</p>
						{/if}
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
	.reply-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
		margin-top: 0.75rem;
	}
	.reply-actions button {
		margin-top: 0;
	}
	.ai-draft {
		display: inline-flex;
		align-items: center;
		gap: 0.35rem;
	}
	.draft-preview {
		margin-top: 0.75rem;
		padding: 0.65rem 0.75rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius);
		background: var(--color-subtle);
	}
	.draft-preview p {
		margin: 0;
	}
	.draft-preview .message {
		margin-top: 0.4rem;
	}
</style>
