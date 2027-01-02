<script lang="ts">
	import AssistantDraftConsent from '#lib/components/AssistantDraftConsent.svelte';
	import Badge from '#lib/components/Badge.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import {
		requestDraft,
		type BankMatchConfidence,
		type BankMatchDraft,
		type DraftProviderInfo
	} from '#lib/assistant-drafts.ts';
	import { EXPENSE_SPLITS } from '#lib/expense-splits.ts';
	import { formatCentsPlain } from '#lib/money.ts';

	// Human-in-the-loop fuzzy bank match suggestion: displays the proposed match with an explicit
	// "Übernehmen" button so existing form input is never overwritten silently.
	let {
		transactionId,
		containerId,
		rowLabel
	}: {
		transactionId: string;
		containerId: string;
		rowLabel: string;
	} = $props();

	let loading = $state(false);
	let errorMessage = $state('');
	let consentNeeded = $state(false);
	let consentProvider = $state<DraftProviderInfo | undefined>();
	let consentPrivacyUrl = $state<string | undefined>();
	let suggestion = $state<BankMatchDraft | null>(null);
	let applied = $state(false);
	let missingCostItemNotice = $state(false);

	const confidenceLabels: Record<BankMatchConfidence, string> = {
		high: 'hohe Sicherheit',
		medium: 'mittlere Sicherheit',
		low: 'unsicher'
	};
	const confidenceTones: Record<BankMatchConfidence, 'info' | 'neutral'> = {
		high: 'info',
		medium: 'info',
		low: 'neutral'
	};

	function setSelect(
		form: HTMLFormElement,
		name: string,
		value: string | undefined
	): HTMLSelectElement | undefined {
		if (value === undefined) return;
		const field = form.elements.namedItem(name);
		if (!(field instanceof HTMLSelectElement)) return;
		if (value !== '' && ![...field.options].some((option) => option.value === value)) return;
		field.value = value;
		return field;
	}

	function setInput(form: HTMLFormElement, name: string, value: string): void {
		const field = form.elements.namedItem(name);
		if (field instanceof HTMLInputElement) field.value = value;
	}

	function applyToForm(draft: BankMatchDraft) {
		missingCostItemNotice = false;
		const work = document.getElementById(containerId);
		if (!work) return;
		// Ensure the mobile disclosure is open so the pre-filled form is immediately visible.
		const disclosure = work.previousElementSibling;
		if (disclosure instanceof HTMLDetailsElement) disclosure.open = true;

		const hasExpenseSplit = Boolean(
			draft.splits?.some((part) => part.contraAccountId || part.category)
		);
		const hasLeaseTarget = Boolean(draft.splits?.some((part) => part.leaseId) || draft.leaseId);
		const hasExpenseTarget = Boolean(draft.contraAccountId || draft.category || draft.costItemId);
		const mode: 'rent' | 'expense' | 'other' =
			draft.suggestionType === 'other'
				? 'other'
				: draft.suggestionType === 'expense' ||
					  (draft.suggestionType === 'split' &&
							(hasExpenseSplit || (!hasLeaseTarget && hasExpenseTarget)))
					? 'expense'
					: 'rent';

		const radio = work.querySelector<HTMLInputElement>(`input[type="radio"][value="${mode}"]`);
		if (radio) radio.checked = true;

		const form = work.querySelector<HTMLFormElement>(`.pane.${mode} form`);
		if (!form) return;

		if (mode === 'rent') {
			// Reset untouched fields cleanly before applying the suggestion.
			setSelect(form, 'leaseId', '');
			setSelect(form, 'target', 'rent');
			setInput(form, 'rentPeriod', '');
			setSelect(form, 'splitLeaseId', '');
			setInput(form, 'amount', '');
			setInput(form, 'splitAmount', '');
			const splitDetails = form.querySelector<HTMLDetailsElement>('details.split');
			if (splitDetails) splitDetails.open = false;

			if (draft.target) setSelect(form, 'target', draft.target);
			setSelect(form, 'leaseId', draft.leaseId ?? draft.splits?.[0]?.leaseId);
			if (draft.rentPeriod) setInput(form, 'rentPeriod', draft.rentPeriod);
			const leaseSplits = (draft.splits ?? []).filter((part) => part.leaseId);
			if (leaseSplits.length >= 2) {
				setSelect(form, 'leaseId', leaseSplits[0].leaseId);
				setInput(form, 'amount', formatCentsPlain(leaseSplits[0].amountCents));
				setSelect(form, 'splitLeaseId', leaseSplits[1].leaseId);
				setInput(form, 'splitAmount', formatCentsPlain(leaseSplits[1].amountCents));
				if (splitDetails) splitDetails.open = true;
			}
		} else if (mode === 'expense') {
			setSelect(form, 'contraAccountId', '');
			setSelect(form, 'category', '');
			setSelect(form, 'scope', '');
			setSelect(form, 'serviceProviderId', '');
			setSelect(form, 'costItemId', '');
			for (let slot = 1; slot <= EXPENSE_SPLITS; slot++) {
				setSelect(form, `split${slot}Target`, '');
				setInput(form, `split${slot}Amount`, '');
			}
			const splitDetails = form.querySelector<HTMLDetailsElement>('details.split');
			if (splitDetails) splitDetails.open = false;

			// Start with the same category and scope as a manual selection, then apply explicit fields.
			setSelect(form, 'contraAccountId', draft.contraAccountId)?.dispatchEvent(
				new Event('change', { bubbles: true })
			);
			setSelect(form, 'category', draft.category);
			if (draft.propertyId) setSelect(form, 'scope', `property:${draft.propertyId}`);
			if (draft.costItemId && !setSelect(form, 'costItemId', draft.costItemId)) {
				missingCostItemNotice = true;
			}
			const expenseSplits = (draft.splits ?? []).filter(
				(part) => part.contraAccountId || part.category
			);
			if (expenseSplits.length > 0) {
				let appliedAny = false;
				expenseSplits.slice(0, EXPENSE_SPLITS).forEach((part, index) => {
					const target = part.contraAccountId
						? `contra:${part.contraAccountId}`
						: `category:${part.category}`;
					const slot = index + 1;
					if (setSelect(form, `split${slot}Target`, target)) {
						setInput(form, `split${slot}Amount`, formatCentsPlain(part.amountCents));
						appliedAny = true;
					}
				});
				if (appliedAny && splitDetails) splitDetails.open = true;
			}
		} else {
			setSelect(form, 'contraAccountId', '');
			setSelect(form, 'kind', '');
			setSelect(form, 'propertyId', '');
			setSelect(form, 'contraAccountId', draft.contraAccountId);
			setSelect(form, 'kind', draft.otherKind);
			setSelect(form, 'propertyId', draft.propertyId);
		}
		applied = true;
	}

	async function suggest(afterConsent = false) {
		if (loading) return;
		loading = true;
		errorMessage = '';
		consentNeeded = false;
		consentProvider = undefined;
		consentPrivacyUrl = undefined;
		applied = false;
		missingCostItemNotice = false;
		const currentId = transactionId;
		const result = await requestDraft<BankMatchDraft>({
			kind: 'bank_match',
			transactionId: currentId
		});
		if (transactionId !== currentId) return;
		loading = false;
		if (!result.ok) {
			errorMessage = result.error;
			consentNeeded = Boolean(result.consentNeeded) && !afterConsent;
			consentProvider = result.provider;
			consentPrivacyUrl = result.privacyUrl;
			return;
		}
		if (result.draft.kind === 'bank_match') {
			suggestion = result.draft;
		}
	}
</script>

<div class="ai-match">
	<button
		type="button"
		class="secondary small"
		disabled={loading}
		aria-label="Zuordnung mit KI vorschlagen · {rowLabel}"
		onclick={() => suggest()}
	>
		<Icon name="robot" size={14} />
		{loading ? 'Suche Vorschlag …' : suggestion ? 'Erneut vorschlagen' : 'Mit KI vorschlagen'}
	</button>
	{#if errorMessage}
		<p class="error small" role="alert">{errorMessage}</p>
	{/if}
	{#if consentNeeded}
		<AssistantDraftConsent
			provider={consentProvider}
			privacyUrl={consentPrivacyUrl}
			onconsented={() => suggest(true)}
		/>
	{/if}
	{#if suggestion}
		<div class="suggestion" role="status">
			<div class="head">
				<Badge tone={confidenceTones[suggestion.confidence]}>
					{confidenceLabels[suggestion.confidence]}
				</Badge>
				<span class="muted small">KI-Vorschlag – vor dem Buchen prüfen</span>
			</div>
			<p class="small">{suggestion.reason}</p>
			<div class="actions">
				<button
					type="button"
					class="secondary small"
					onclick={() => suggestion && applyToForm(suggestion)}
				>
					Übernehmen
				</button>
				<button
					type="button"
					class="secondary small"
					onclick={() => {
						suggestion = null;
						applied = false;
						missingCostItemNotice = false;
					}}
				>
					Verwerfen
				</button>
			</div>
			{#if applied}
				<p class="muted small">Vorschlag ins Formular übernommen – bitte vor dem Buchen prüfen.</p>
			{/if}
			{#if missingCostItemNotice}
				<p class="muted small">
					Der vorgeschlagene Beleg steht nicht in der Vorauswahl dieses Umsatzes – bitte prüfe die
					Belegzuordnung manuell.
				</p>
			{/if}
		</div>
	{/if}
</div>

<style>
	.ai-match {
		display: grid;
		gap: 0.4rem;
		justify-items: start;
	}
	.ai-match button {
		display: inline-flex;
		align-items: center;
		gap: 0.35rem;
	}
	.suggestion {
		width: 100%;
		padding: 0.55rem 0.75rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius);
		background: var(--color-surface);
	}
	.head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
	}
	.actions {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
		margin-top: 0.5rem;
	}
	p {
		margin: 0.3rem 0 0;
	}
</style>
