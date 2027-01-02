<script lang="ts">
	import Alert from '#lib/components/Alert.svelte';
	import AssistantDraftConsent from '#lib/components/AssistantDraftConsent.svelte';
	import Badge from '#lib/components/Badge.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import {
		requestDraft,
		type AuditFindingSeverity,
		type DraftProviderInfo,
		type StatementAuditDraft
	} from '#lib/assistant-drafts.ts';

	// Human-in-the-loop pre-flight AI audit for operating cost statement drafts.
	let { statementId }: { statementId: string } = $props();

	let loading = $state(false);
	let errorMessage = $state('');
	let consentNeeded = $state(false);
	let consentProvider = $state<DraftProviderInfo | undefined>();
	let consentPrivacyUrl = $state<string | undefined>();
	let audit = $state<StatementAuditDraft | null>(null);

	const severityLabels: Record<AuditFindingSeverity, string> = {
		action: 'Handlungsbedarf',
		warning: 'Hinweis',
		info: 'Info'
	};
	const severityTones: Record<AuditFindingSeverity, 'danger' | 'warning' | 'info'> = {
		action: 'danger',
		warning: 'warning',
		info: 'info'
	};

	async function runAudit(afterConsent = false) {
		if (loading) return;
		loading = true;
		errorMessage = '';
		consentNeeded = false;
		consentProvider = undefined;
		consentPrivacyUrl = undefined;
		const currentId = statementId;
		const result = await requestDraft<StatementAuditDraft>({
			kind: 'statement_audit',
			statementId: currentId
		});
		if (statementId !== currentId) return;
		loading = false;
		if (!result.ok) {
			errorMessage = result.error;
			consentNeeded = Boolean(result.consentNeeded) && !afterConsent;
			consentProvider = result.provider;
			consentPrivacyUrl = result.privacyUrl;
			return;
		}
		if (result.draft.kind === 'statement_audit') {
			audit = result.draft;
		}
	}
</script>

<section class="audit card" aria-label="KI-Vorprüfung">
	<div class="head">
		<div>
			<h3>KI-Vorprüfung</h3>
			<p class="muted small">
				Fasst Auffälligkeiten zum Vorjahr, Vergleichswerte, offene Zahlungen und Prüfpunkte
				zusammen. Es wird nichts verändert.
			</p>
		</div>
		<button type="button" class="secondary small" disabled={loading} onclick={() => runAudit()}>
			<Icon name="robot" size={14} />
			{loading ? 'Prüfung läuft …' : audit ? 'Erneut prüfen' : 'Mit KI prüfen'}
		</button>
	</div>

	{#if errorMessage}
		<p class="error small" role="alert">{errorMessage}</p>
	{/if}
	{#if consentNeeded}
		<AssistantDraftConsent
			provider={consentProvider}
			privacyUrl={consentPrivacyUrl}
			onconsented={() => runAudit(true)}
		/>
	{/if}

	{#if audit}
		<div class="result">
			<Alert tone="info">
				<p>{audit.summary}</p>
			</Alert>
			{#if audit.findings.length > 0}
				<ul class="findings">
					{#each audit.findings as finding, index (index)}
						<li>
							<div class="finding-head">
								<Badge tone={severityTones[finding.severity]}>
									{severityLabels[finding.severity]}
								</Badge>
								<strong>{finding.title}</strong>
							</div>
							<p class="small">{finding.detail}</p>
						</li>
					{/each}
				</ul>
			{:else}
				<p class="muted small">Keine zusätzlichen Auffälligkeiten gemeldet.</p>
			{/if}
			<p class="muted small disclaimer">
				KI-Vorprüfung – bitte alle Zahlen, Belege und Hinweise vor der Freigabe selbst prüfen.
			</p>
		</div>
	{/if}
</section>

<style>
	.audit {
		margin-block: 1rem;
	}
	.head {
		display: flex;
		flex-wrap: wrap;
		align-items: flex-start;
		justify-content: space-between;
		gap: 0.75rem;
	}
	.head h3,
	.head p {
		margin: 0;
	}
	.head p {
		margin-top: 0.25rem;
	}
	.head button {
		display: inline-flex;
		align-items: center;
		gap: 0.35rem;
	}
	.error {
		margin: 0.75rem 0 0;
	}
	.result {
		margin-top: 1rem;
	}
	.findings {
		list-style: none;
		padding: 0;
		margin: 0;
		display: grid;
		gap: 0.75rem;
	}
	.findings li {
		padding-top: 0.75rem;
		border-top: 1px solid var(--color-border);
	}
	.findings p {
		margin: 0.35rem 0 0;
	}
	.finding-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
	}
	.disclaimer {
		margin: 0.75rem 0 0;
	}
</style>
