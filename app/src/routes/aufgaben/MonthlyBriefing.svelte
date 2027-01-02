<script lang="ts">
	import AssistantDraftConsent from '#lib/components/AssistantDraftConsent.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import { formatMonth } from '#lib/dates.ts';
	import {
		requestDraft,
		type DraftProviderInfo,
		type MonthlyBriefingDraft
	} from '#lib/assistant-drafts.ts';

	// Collapsible human-in-the-loop AI monthly landlord briefing on /aufgaben.
	let { month }: { month: string } = $props();

	let loading = $state(false);
	let errorMessage = $state('');
	let consentNeeded = $state(false);
	let consentProvider = $state<DraftProviderInfo | undefined>();
	let consentPrivacyUrl = $state<string | undefined>();
	let briefing = $state<MonthlyBriefingDraft | null>(null);

	async function loadBriefing(afterConsent = false) {
		if (loading) return;
		loading = true;
		errorMessage = '';
		consentNeeded = false;
		consentProvider = undefined;
		consentPrivacyUrl = undefined;
		const requestedMonth = month;
		const result = await requestDraft<MonthlyBriefingDraft>({
			kind: 'monthly_briefing',
			month: requestedMonth
		});
		loading = false;
		if (!result.ok) {
			errorMessage = result.error;
			consentNeeded = Boolean(result.consentNeeded) && !afterConsent;
			consentProvider = result.provider;
			consentPrivacyUrl = result.privacyUrl;
			return;
		}
		if (result.draft.kind === 'monthly_briefing') {
			briefing = result.draft;
		}
	}
</script>

<details class="card briefing">
	<summary>
		<span class="summary-label">
			<Icon name="robot" size={16} />
			<strong>Monatsübersicht (KI)</strong>
			<span class="muted small">{formatMonth(month)}</span>
		</span>
	</summary>
	<div class="body">
		<div class="toolbar">
			<p class="muted small">
				Fasst offene Rückstände, Aufgaben, Fristen der nächsten 30 Tage und (soweit freigegeben)
				offene Bankumsätze zusammen.
			</p>
			<button
				type="button"
				class="secondary small"
				disabled={loading}
				onclick={() => loadBriefing()}
			>
				<Icon name="robot" size={14} />
				{loading ? 'Wird erstellt …' : briefing ? 'Aktualisieren' : 'Mit KI zusammenfassen'}
			</button>
		</div>
		{#if errorMessage}
			<p class="error small" role="alert">{errorMessage}</p>
		{/if}
		{#if consentNeeded}
			<AssistantDraftConsent
				provider={consentProvider}
				privacyUrl={consentPrivacyUrl}
				onconsented={() => loadBriefing(true)}
			/>
		{/if}
		{#if briefing}
			<div class="result" role="status">
				<h3>{briefing.headline}</h3>
				<p>{briefing.summary}</p>
				{#if briefing.priorities.length > 0}
					<ul class="priorities">
						{#each briefing.priorities as priority, index (index)}
							<li>
								<strong>
									{#if priority.href}
										<a href={priority.href}>{priority.title}</a>
									{:else}
										{priority.title}
									{/if}
								</strong>
								<p class="muted small">{priority.detail}</p>
							</li>
						{/each}
					</ul>
				{/if}
				<p class="muted small disclaimer">
					KI-Zusammenfassung – bitte alle Termine und Beträge in den jeweiligen Bereichen prüfen.
				</p>
			</div>
		{/if}
	</div>
</details>

<style>
	.briefing {
		margin-block: 1rem;
	}
	summary {
		cursor: pointer;
	}
	.summary-label {
		display: inline-flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
		vertical-align: middle;
	}
	.body {
		margin-top: 0.75rem;
	}
	.toolbar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
	}
	.toolbar p {
		margin: 0;
	}
	.toolbar button {
		display: inline-flex;
		align-items: center;
		gap: 0.35rem;
	}
	.error {
		margin: 0.5rem 0 0;
	}
	.result {
		margin-top: 0.75rem;
		padding-top: 0.75rem;
		border-top: 1px solid var(--color-border);
	}
	.result h3 {
		margin: 0 0 0.35rem;
	}
	.result p {
		margin: 0;
	}
	.priorities {
		list-style: none;
		padding: 0;
		margin: 0.75rem 0 0;
		display: grid;
		gap: 0.6rem;
	}
	.priorities p {
		margin: 0.2rem 0 0;
	}
	.result .disclaimer {
		margin-top: 0.75rem;
	}
</style>
