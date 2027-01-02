<script lang="ts">
	import Badge from '#lib/components/Badge.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import {
		requestDraft,
		type BankMatchConfidence,
		type BankMatchDraft
	} from '#lib/assistant-drafts.ts';
	import { formatCentsPlain } from '#lib/money.ts';

	// Human-in-the-loop fuzzy bank match suggestion: explains the proposed match and pre-selects
	// the corresponding form fields inside the row's booking panel without ever auto-booking.
	let {
		transactionId,
		containerId
	}: {
		transactionId: string;
		containerId: string;
	} = $props();

	let loading = $state(false);
	let errorMessage = $state('');
	let suggestion = $state<BankMatchDraft | null>(null);
	let missingCostItemNotice = $state(false);

	const confidenceLabels: Record<BankMatchConfidence, string> = {
		high: 'hohe Sicherheit',
		medium: 'mittlere Sicherheit',
		low: 'unsicher'
	};
	const confidenceTones: Record<BankMatchConfidence, 'success' | 'warning' | 'neutral'> = {
		high: 'success',
		medium: 'warning',
		low: 'neutral'
	};

	function setSelect(form: HTMLFormElement, name: string, value: string | undefined): boolean {
		if (!value) return false;
		const field = form.elements.namedItem(name);
		if (!(field instanceof HTMLSelectElement)) return false;
		const exists = [...field.options].some((option) => option.value === value);
		if (!exists) return false;
		field.value = value;
		return true;
	}

	function setInput(form: HTMLFormElement, name: string, value: string | undefined): void {
		if (!value) return;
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
		const mode: 'rent' | 'expense' | 'other' =
			draft.suggestionType === 'other'
				? 'other'
				: draft.suggestionType === 'expense' ||
					  (draft.suggestionType === 'split' && hasExpenseSplit)
					? 'expense'
					: 'rent';

		const radio = work.querySelector<HTMLInputElement>(`input[type="radio"][value="${mode}"]`);
		if (radio) radio.checked = true;

		const form = work.querySelector<HTMLFormElement>(`.pane.${mode} form`);
		if (!form) return;

		if (mode === 'rent') {
			setSelect(form, 'leaseId', draft.leaseId ?? draft.splits?.[0]?.leaseId);
			setInput(form, 'rentPeriod', draft.rentPeriod);
			const leaseSplits = (draft.splits ?? []).filter((part) => part.leaseId);
			if (leaseSplits.length >= 2) {
				setSelect(form, 'leaseId', leaseSplits[0].leaseId);
				setInput(form, 'amount', formatCentsPlain(leaseSplits[0].amountCents));
				setSelect(form, 'splitLeaseId', leaseSplits[1].leaseId);
				setInput(form, 'splitAmount', formatCentsPlain(leaseSplits[1].amountCents));
				const splitDetails = form.querySelector<HTMLDetailsElement>('details.split');
				if (splitDetails) splitDetails.open = true;
			}
		} else if (mode === 'expense') {
			setSelect(form, 'contraAccountId', draft.contraAccountId);
			setSelect(form, 'category', draft.category);
			if (draft.propertyId) setSelect(form, 'scope', `property:${draft.propertyId}`);
			if (draft.costItemId && !setSelect(form, 'costItemId', draft.costItemId)) {
				missingCostItemNotice = true;
			}
			const expenseSplits = (draft.splits ?? []).filter(
				(part) => part.contraAccountId || part.category
			);
			if (expenseSplits.length > 0) {
				const splitDetails = form.querySelector<HTMLDetailsElement>('details.split');
				let appliedAny = false;
				expenseSplits.forEach((part, index) => {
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
			setSelect(form, 'contraAccountId', draft.contraAccountId);
			setSelect(form, 'kind', draft.otherKind);
			setSelect(form, 'propertyId', draft.propertyId);
		}
	}

	async function suggest() {
		if (loading) return;
		loading = true;
		errorMessage = '';
		const currentId = transactionId;
		const result = await requestDraft<BankMatchDraft>({
			kind: 'bank_match',
			transactionId: currentId
		});
		if (transactionId !== currentId) return;
		loading = false;
		if (!result.ok) {
			errorMessage = result.error;
			return;
		}
		if (result.draft.kind === 'bank_match') {
			suggestion = result.draft;
			applyToForm(result.draft);
		}
	}
</script>

<div class="ai-match">
	<button type="button" class="secondary small" disabled={loading} onclick={suggest}>
		<Icon name="robot" size={14} />
		{loading ? 'Suche Vorschlag …' : suggestion ? 'Erneut vorschlagen' : 'KI-Vorschlag'}
	</button>
	{#if errorMessage}
		<p class="error small" role="alert">{errorMessage}</p>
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
	p {
		margin: 0.3rem 0 0;
	}
</style>
