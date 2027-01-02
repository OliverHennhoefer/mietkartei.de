<script lang="ts">
	import Icon from '#lib/components/Icon.svelte';
	import { formatMonth } from '#lib/dates.ts';
	import { requestDraft, type MonthlyBriefingDraft } from '#lib/assistant-drafts.ts';

	// Collapsible human-in-the-loop AI monthly landlord briefing on /aufgaben.
	let { month }: { month: string } = $props();

	let loading = $state(false);
	let errorMessage = $state('');
	let briefing = $state<MonthlyBriefingDraft | null>(null);

	async function loadBriefing() {
		if (loading) return;
		loading = true;
		errorMessage = '';
		const requestedMonth = month;
		const result = await requestDraft<MonthlyBriefingDraft>({
			kind: 'monthly_briefing',
			month: requestedMonth
		});
		loading = false;
		if (!result.ok) {
			errorMessage = result.error;
			return;
		}
		if (result.draft.kind === 'monthly_briefing') {
			briefing = result.draft;
		}
	}
</script>

<details class="card briefing">
	<summary>
		<Icon name="robot" size={16} />
		<strong>Monatsübersicht (KI)</strong>
		<span class="muted small">{formatMonth(month)}</span>
	</summary>
	<div class="body">
		<div class="toolbar">
			<p class="muted small">
				Fasst offene Rückstände, Aufgaben, Fristen der nächsten 30 Tage und ggf. offene Bankumsätze
				zusammen.
			</p>
			<button type="button" class="secondary small" disabled={loading} onclick={loadBriefing}>
				{loading ? 'Wird erstellt …' : briefing ? 'Aktualisieren' : 'Übersicht erstellen'}
			</button>
		</div>
		{#if errorMessage}
			<p class="error small" role="alert">{errorMessage}</p>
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
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
		cursor: pointer;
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
	.disclaimer {
		margin-top: 0.75rem !important;
	}
</style>
