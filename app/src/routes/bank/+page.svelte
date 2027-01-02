<script lang="ts">
	import CreateButton from '#lib/components/CreateButton.svelte';
	import { enhance, type SubmitFunction } from '$app/forms';
	import { page } from '$app/state';
	import { tick } from 'svelte';
	import Alert from '#lib/components/Alert.svelte';
	import ConfirmButton from '#lib/components/ConfirmButton.svelte';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import RentSelection from '#lib/components/RentSelection.svelte';
	import Money from '#lib/components/Money.svelte';
	import { namedRentPeriod } from '#lib/domain/rent-period.ts';
	import { formatDate, formatMonth } from '#lib/dates.ts';
	import { formatIban, suggestionSourceLabels } from '#lib/domain/bank-matching.ts';
	import { pluralize } from '#lib/format.ts';
	import {
		bankTransactionStatusLabels,
		contraAccountKindShortLabels,
		expenseCategoryLabels,
		otherBookingKindLabels
	} from '#lib/labels.ts';
	import { formatCents, formatCentsPlain } from '#lib/money.ts';
	import { EXPENSE_SPLITS, splitTargetValue } from '#lib/expense-splits.ts';
	import { initialScope, PORTFOLIO_SCOPE } from '#lib/expense-scope.ts';
	import AiMatchButton from './AiMatchButton.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	// The row whose form is on its way: its buttons are disabled, so a double click sends one
	// request (the server refuses a second assignment anyway).
	let pending = $state<string | null>(null);
	function submitting(id: string): SubmitFunction {
		return ({ cancel }) => {
			if (pending === id) return cancel();
			pending = id;
			return async ({ update, result, formElement }) => {
				try {
					await update();
					if (result.type === 'failure') {
						await tick();
						formElement.querySelector<HTMLElement>('#booking-error')?.focus();
					}
				} finally {
					pending = null;
				}
			};
		};
	}

	// A native POST leaves e.g. /ignore in the URL. SvelteKit runs the first named action,
	// so keep the filters but drop the previous action before adding the next one.
	const query = $derived(
		new URLSearchParams(
			[...page.url.searchParams].filter(([key]) => !key.startsWith('/'))
		).toString()
	);
	function action(name: string): string {
		return query ? `?${query}&/${name}` : `?/${name}`;
	}

	// The action's answer belongs to one row: errors and values are shown in that row only.
	const formId = $derived(form && 'id' in form ? form.id : undefined);
	const errors = $derived(form && 'errors' in form ? form.errors : undefined);
	const values = $derived(form && 'values' in form ? form.values : undefined);
	const message = $derived(form && 'message' in form ? form.message : undefined);
	const expenseErrors = $derived(
		form && 'expenseErrors' in form ? (form.expenseErrors as Record<string, string>) : undefined
	);
	const otherErrors = $derived(
		form && 'otherErrors' in form ? (form.otherErrors as Record<string, string>) : undefined
	);

	// A native POST lands on the first invalid field via its fragment. Enhanced posts focus
	// that same field after the row and its booking mode have been shown.
	function fieldError(
		transaction: Transaction,
		issues: Record<string, string> | undefined,
		field: string
	) {
		if (formId !== transaction.id || !issues?.[field]) return {};
		return {
			'aria-invalid': 'true' as const,
			id: Object.keys(issues)[0] === field ? 'booking-error' : undefined
		};
	}

	const leases = $derived(new Map(data.leases.map((lease) => [lease.id, lease])));
	const contraAccounts = $derived(
		new Map(data.contraAccounts.map((account) => [account.id, account]))
	);
	const expenseAccounts = $derived(
		data.contraAccounts.filter((account) => account.kind === 'expense')
	);
	const otherKinds = new Set<string>(['capital_income', 'private', 'other_income']);
	const otherAccounts = $derived(
		data.contraAccounts.filter((account) => otherKinds.has(account.kind))
	);
	const otherKindEntries = Object.entries(otherBookingKindLabels);
	const properties = $derived(data.scopes.map((group) => ({ id: group.id, label: group.label })));

	const filters = $derived([
		{ status: 'unmatched', label: bankTransactionStatusLabels.unmatched },
		...(data.role === 'viewer'
			? []
			: [{ status: 'vorschlaege', label: 'Mit Zuordnungsvorschlag' }]),
		{ status: 'matched', label: bankTransactionStatusLabels.matched },
		{ status: 'ignored', label: bankTransactionStatusLabels.ignored },
		{ status: 'all', label: 'Alle' }
	] as const);

	function filterHref(status: string, bankAccountId: string | null = data.bankAccountId): string {
		const params: string[] = [];
		if (status !== 'unmatched') params.push(`status=${status}`);
		if (bankAccountId) params.push(`konto=${encodeURIComponent(bankAccountId)}`);
		return params.length ? `/bank?${params.join('&')}` : '/bank';
	}

	/** The lease preselected in a row: what was typed before an error, else the suggestion. */
	function preselected(transaction: (typeof data.transactions)[number]): string {
		if (formId === transaction.id && values?.leaseId !== undefined) return values.leaseId;
		return transaction.suggestion?.leaseId ?? '';
	}

	function rowValue(transaction: { id: string }, name: string): string {
		return formId === transaction.id ? (values?.[name] ?? '') : '';
	}

	/**
	 * A field of the expense form: what was typed before an error, else what the last expense to
	 * the same counterpart was booked as.
	 */
	function expenseValue(
		transaction: (typeof data.transactions)[number],
		name: 'category' | 'scope' | 'serviceProviderId' | 'contraAccountId'
	): string {
		if (formId === transaction.id) return values?.[name] ?? '';
		const preset = presetOf(transaction);
		if (name === 'serviceProviderId' && preset?.serviceProviderId) return preset.serviceProviderId;
		const suggested = suggestedContra(transaction);
		if (suggested?.kind === 'expense') {
			if (name === 'contraAccountId') return suggested.id;
			if (name === 'category') return suggested.expenseCategory ?? '';
			if (name === 'scope' && suggested.propertyId) return `property:${suggested.propertyId}`;
		}
		return transaction.expensePreset?.[name] ?? (name === 'scope' ? initialScope(data.scopes) : '');
	}

	/**
	 * The Beleg of the expense form: what was chosen before an error, else the one Beleg whose
	 * open amount is exactly the transaction's.
	 */
	function costItemValue(transaction: (typeof data.transactions)[number]): string {
		if (formId === transaction.id) return values?.costItemId ?? '';
		const exact = transaction.costItemSuggestions.filter((item) => item.exact);
		return exact.length === 1 ? exact[0].id : '';
	}

	/** A further part of the expense form: what was typed before an error, else last time's. */
	function splitValue(
		transaction: (typeof data.transactions)[number],
		index: number,
		field: 'Target' | 'Amount'
	): string {
		if (formId === transaction.id) return values?.[`split${index}${field}`] ?? '';
		const split = transaction.expensePreset?.splits[index - 1];
		if (!split) return '';
		return field === 'Amount' ? formatCentsPlain(split.amount) : splitTargetValue(split);
	}

	/** What the landlord came back with after creating a Gegenkonto or Dienstleister for the row. */
	function presetOf(transaction: Transaction) {
		return data.preset?.transactionId === transaction.id ? data.preset : undefined;
	}

	/** The Gegenkonto a row starts with: one just created for it, else the rule's. */
	function suggestedContra(transaction: Transaction) {
		const id = presetOf(transaction)?.contraAccountId ?? transaction.contraSuggestion;
		return id ? contraAccounts.get(id) : undefined;
	}

	/**
	 * Where creating a Gegenkonto or Dienstleister for a row leads: the dialog on its page, which
	 * then comes back to this row with the new entry chosen.
	 */
	function createHref(transaction: Transaction, target: string, mode: Mode, kind?: string): string {
		// What was created for the row before stays chosen; what is created now comes on top.
		const preset = presetOf(transaction);
		const kept =
			target === '/dienstleister'
				? preset?.contraAccountId && `&gegenkonto=${encodeURIComponent(preset.contraAccountId)}`
				: preset?.serviceProviderId &&
					`&dienstleister=${encodeURIComponent(preset.serviceProviderId)}`;
		const back = `/bank?umsatz=${encodeURIComponent(transaction.id)}&buchen=${mode}${kept || ''}`;
		const art = kind ? `&art=${kind}` : '';
		return `${target}?neu${art}&return=${encodeURIComponent(back)}`;
	}

	/** A field of the other booking form: what was typed before an error, else the suggestion. */
	function otherValue(
		transaction: (typeof data.transactions)[number],
		name: 'contraAccountId' | 'kind' | 'propertyId'
	): string {
		if (formId === transaction.id) return values?.[name] ?? '';
		const suggested = suggestedContra(transaction);
		if (!suggested || !otherKinds.has(suggested.kind)) return '';
		if (name === 'contraAccountId') return suggested.id;
		if (name === 'kind') return suggested.kind;
		return suggested.propertyId ?? '';
	}

	/**
	 * Choosing a Gegenkonto in the expense form fills in its category and property, so the landlord
	 * sees what is booked. Without JavaScript the server does the same for empty fields.
	 */
	function applyContraAccount(event: Event & { currentTarget: HTMLSelectElement }) {
		const account = contraAccounts.get(event.currentTarget.value);
		const fields = event.currentTarget.form?.elements;
		if (!account || !fields) return;
		const category = fields.namedItem('category');
		const scope = fields.namedItem('scope');
		if (category instanceof HTMLSelectElement && account.expenseCategory) {
			category.value = account.expenseCategory;
		}
		if (scope instanceof HTMLSelectElement) {
			scope.value = account.propertyId
				? `property:${account.propertyId}`
				: initialScope(data.scopes);
		}
	}

	type Mode = 'rent' | 'expense' | 'other';

	/**
	 * The booking chosen when the row shows: the form an error belongs to, the one the landlord came
	 * back to after creating a Gegenkonto or Dienstleister, else the one that fits the transaction.
	 */
	function bookingMode(transaction: Transaction): Mode {
		if (formId === transaction.id) {
			if (expenseErrors) return 'expense';
			if (otherErrors) return 'other';
			if (errors) return 'rent';
		}
		if (data.preset?.transactionId === transaction.id && data.preset.mode) return data.preset.mode;
		return leadingForm(transaction);
	}

	/** Show possible duplicates first, before suggesting a new booking on a phone. */
	function bookingHint(transaction: Transaction): string {
		if (transaction.handEntries.length) return 'Schon von Hand erfasst?';
		const contra = suggestedContra(transaction);
		if (contra) return `Vorschlag: ${contra.label}`;
		const suggestion = transaction.suggestion;
		if (suggestion) {
			return `Vorschlag: ${leases.get(suggestion.leaseId)?.label ?? suggestionSourceLabels[suggestion.source]}`;
		}
		if (transaction.costItemSuggestions.length) {
			return pluralize(
				transaction.costItemSuggestions.length,
				'passender Beleg',
				'passende Belege'
			);
		}
		return transaction.expensePreset
			? `Wie zuletzt: ${expenseCategoryLabels[transaction.expensePreset.category]}`
			: '';
	}

	/** The choices of an open row; their words follow the direction of the money. */
	function bookingModes(transaction: Transaction): { mode: Mode; label: string }[] {
		const incoming = transaction.amount > 0;
		return [
			{ mode: 'rent', label: data.depositAgreed ? 'Miete oder Kaution' : 'Miete' },
			{ mode: 'expense', label: incoming ? 'Erstattung einer Ausgabe' : 'Ausgabe' },
			{
				mode: 'other',
				label: incoming ? 'Zinsen, Privat oder Sonstiges' : 'Privat oder Sonstiges'
			}
		];
	}

	/** Which form fits an open row: a Gegenkonto rule's kind, else rent or expense as before. */
	function leadingForm(transaction: Transaction): Mode {
		const suggested = suggestedContra(transaction);
		if (suggested && otherKinds.has(suggested.kind)) return 'other';
		if (suggested?.kind === 'expense') return 'expense';
		return expenseFirst(transaction) ? 'expense' : 'rent';
	}

	function expenseDescription(transaction: (typeof data.transactions)[number]): string {
		if (formId === transaction.id && values?.description !== undefined) return values.description;
		return (
			transaction.expensePreset?.description ??
			(transaction.counterpartName || transaction.purpose)
		).slice(0, 200);
	}

	type Transaction = (typeof data.transactions)[number];

	/**
	 * The expense form leads for money paid out, or from a counterpart booked as an expense before,
	 * that no lease is suggested for; otherwise the lease assignment is what the row is usually for.
	 */
	function expenseFirst(transaction: Transaction): boolean {
		return (
			(transaction.amount < 0 || transaction.expensePreset !== null) && !transaction.suggestion
		);
	}

	/** Money paid out is an expense; money coming in is booked as a refund, a negative expense. */
	function expenseLabel(transaction: (typeof data.transactions)[number]): string {
		return transaction.amount < 0 ? 'Als Ausgabe buchen' : 'Als Erstattung buchen';
	}

	const categoryEntries = Object.entries(expenseCategoryLabels);

	/**
	 * The second line of an assignment: what it was booked as and where, „Miete · Parkallee 8“,
	 * „Ausgabe · Lindenstraße 12 (ganzes Objekt)“; the share of the amount when it is split.
	 */
	function assignmentDetail(
		transaction: (typeof data.transactions)[number],
		assignment: (typeof data.transactions)[number]['assignments'][number]
	): string {
		const contra =
			'contraAccountId' in assignment && assignment.contraAccountId
				? contraAccounts.get(assignment.contraAccountId)
				: undefined;
		const kind = contra
			? contraAccountKindShortLabels[contra.kind]
			: { rent: 'Miete', deposit: 'Kaution', expense: 'Ausgabe', other: 'Sonstige Buchung' }[
					assignment.kind
				];
		const share =
			transaction.assignments.length > 1 ? ` ${formatCents(Math.abs(assignment.amount))}` : '';
		const where =
			assignment.kind === 'expense' || assignment.kind === 'other'
				? assignment.scope
				: leases.get(assignment.leaseId)?.property;
		const parts = [
			`${kind}${share}`,
			assignment.kind === 'rent' && assignment.rentPeriod
				? formatMonth(assignment.rentPeriod)
				: null,
			contra?.label,
			where
		].filter(Boolean);
		return parts.join(' · ');
	}
</script>

<!-- The three forms of an open transaction: the lease assignment, the expense and the other
	booking. „Buchen als“ above them shows one at a time; each can also ignore the transaction. -->
{#snippet rentForm(transaction: Transaction)}
	<form
		method="POST"
		action="{action('assign')}#booking-error"
		class="assign rent"
		use:enhance={submitting(transaction.id)}
	>
		<input type="hidden" name="id" value={transaction.id} />
		<label>
			Mietvertrag
			<select name="leaseId" {...fieldError(transaction, errors, 'leaseId')}>
				<option value="" selected={preselected(transaction) === ''}>– bitte wählen –</option>
				{#each data.leases as lease (lease.id)}
					<option value={lease.id} selected={preselected(transaction) === lease.id}>
						{lease.label}{transaction.suggestion?.leaseId === lease.id ? ' (Vorschlag)' : ''}
					</option>
				{/each}
			</select>
			{#if formId === transaction.id && errors?.leaseId}
				<span class="error">{errors.leaseId}</span>
			{/if}
		</label>
		<label>
			Zahlung als
			<select name="target">
				<option value="rent" selected={rowValue(transaction, 'target') !== 'deposit'}>
					Miete (Zahlung)
				</option>
				{#if data.depositAgreed}
					<option value="deposit" selected={rowValue(transaction, 'target') === 'deposit'}>
						Kaution
					</option>
				{/if}
			</select>
		</label>
		{#if transaction.amount > 0}
			<label>
				Mietmonat laut Verwendungszweck
				<input
					type="month"
					name="rentPeriod"
					{...fieldError(transaction, errors, 'rentPeriod')}
					value={formId === transaction.id
						? rowValue(transaction, 'rentPeriod')
						: (namedRentPeriod(transaction.purpose, transaction.bookingDate) ?? '')}
				/>
				<span class="muted small">Leer lassen, wenn kein Monat bestimmt ist.</span>
				{#if formId === transaction.id && errors?.rentPeriod}<span class="error"
						>{errors.rentPeriod}</span
					>{/if}
			</label>
		{/if}
		{@render submitRow(transaction, 'Zuordnen')}
		{#if transaction.suggestion}
			<p class="muted small hint">
				Vorschlag: {suggestionSourceLabels[transaction.suggestion.source]}
			</p>
		{/if}
		{#if data.leases.length > 1}
			<!-- Spread open only when true so hydration does not fold back a click made before JS loads. -->
			<details
				class="split"
				{...rowValue(transaction, 'splitLeaseId') !== '' ? { open: true } : {}}
			>
				<summary>Zahlung für zwei Verträge? Betrag aufteilen</summary>
				<div class="split-fields">
					<label>
						Zweiter Mietvertrag
						<select name="splitLeaseId" {...fieldError(transaction, errors, 'splitLeaseId')}>
							<option value="" selected={rowValue(transaction, 'splitLeaseId') === ''}>
								– keine Aufteilung –
							</option>
							{#each data.leases as lease (lease.id)}
								<option
									value={lease.id}
									selected={rowValue(transaction, 'splitLeaseId') === lease.id}
								>
									{lease.label}
								</option>
							{/each}
						</select>
						{#if formId === transaction.id && errors?.splitLeaseId}
							<span class="error">{errors.splitLeaseId}</span>
						{/if}
					</label>
					<label>
						Betrag erster Vertrag
						<input
							name="amount"
							{...fieldError(transaction, errors, 'amount')}
							inputmode="decimal"
							defaultValue={rowValue(transaction, 'amount')}
							placeholder={formatCents(Math.abs(transaction.amount))}
						/>
						{#if formId === transaction.id && errors?.amount}
							<span class="error">{errors.amount}</span>
						{/if}
					</label>
					<label>
						Betrag zweiter Vertrag
						<input
							name="splitAmount"
							{...fieldError(transaction, errors, 'splitAmount')}
							inputmode="decimal"
							defaultValue={rowValue(transaction, 'splitAmount')}
							placeholder="0"
						/>
						{#if formId === transaction.id && errors?.splitAmount}
							<span class="error">{errors.splitAmount}</span>
						{/if}
					</label>
				</div>
			</details>
		{/if}
	</form>
{/snippet}

{#snippet expenseForm(transaction: Transaction)}
	<form
		method="POST"
		action="{action('expense')}#booking-error"
		class="assign"
		use:enhance={submitting(transaction.id)}
	>
		<input type="hidden" name="id" value={transaction.id} />
		{#if transaction.expensePreset}
			<p class="muted small preset">Vorbelegt wie die letzte Ausgabe an diesen Empfänger.</p>
		{/if}
		<div class="field">
			<label>
				Gegenkonto
				<select
					name="contraAccountId"
					onchange={applyContraAccount}
					{...fieldError(transaction, expenseErrors, 'contraAccountId')}
				>
					<option value="" selected={expenseValue(transaction, 'contraAccountId') === ''}>
						– ohne –
					</option>
					{#each expenseAccounts as account (account.id)}
						<option
							value={account.id}
							selected={expenseValue(transaction, 'contraAccountId') === account.id}
						>
							{account.label}
						</option>
					{/each}
				</select>
				{#if formId === transaction.id && expenseErrors?.contraAccountId}
					<span class="error">{expenseErrors.contraAccountId}</span>
				{/if}
			</label>
			<a
				class="small create"
				href={createHref(transaction, '/bank/gegenkonten', 'expense', 'expense')}
				>Neues Gegenkonto</a
			>
		</div>
		<label>
			Kategorie
			<select name="category" {...fieldError(transaction, expenseErrors, 'category')}>
				<option value="" selected={expenseValue(transaction, 'category') === ''}>
					– bitte wählen –
				</option>
				{#each categoryEntries as [value, label] (value)}
					<option {value} selected={expenseValue(transaction, 'category') === value}>
						{label}
					</option>
				{/each}
			</select>
			{#if formId === transaction.id && expenseErrors?.category}
				<span class="error">{expenseErrors.category}</span>
			{/if}
		</label>
		<label>
			Betrifft
			<select name="scope" {...fieldError(transaction, expenseErrors, 'scope')}>
				<option value="" selected={expenseValue(transaction, 'scope') === ''}>
					– bitte wählen –
				</option>
				<option
					value={PORTFOLIO_SCOPE}
					selected={expenseValue(transaction, 'scope') === PORTFOLIO_SCOPE}
				>
					Gesamter Bestand
				</option>
				{#each data.scopes as group (group.id)}
					<optgroup label={group.label}>
						{#each group.options as option (option.value)}
							<option
								value={option.value}
								selected={expenseValue(transaction, 'scope') === option.value}
							>
								{option.label}
							</option>
						{/each}
					</optgroup>
				{/each}
			</select>
			{#if formId === transaction.id && expenseErrors?.scope}
				<span class="error">{expenseErrors.scope}</span>
			{/if}
		</label>
		{#if transaction.costItemSuggestions.length > 0}
			{@const chosen = costItemValue(transaction)}
			<label>
				Bezahlt den Beleg
				<select name="costItemId" {...fieldError(transaction, expenseErrors, 'costItemId')}>
					<option value="" selected={chosen === ''}>– keinen –</option>
					{#each transaction.costItemSuggestions as item (item.id)}
						<option value={item.id} selected={chosen === item.id}>
							{item.description} · offen {formatCents(item.open)}
						</option>
					{/each}
				</select>
				{#if formId === transaction.id && expenseErrors?.costItemId}
					<span class="error">{expenseErrors.costItemId}</span>
				{/if}
			</label>
		{/if}
		<div class="field">
			<label>
				Dienstleister
				<select
					name="serviceProviderId"
					{...fieldError(transaction, expenseErrors, 'serviceProviderId')}
				>
					<option value="" selected={expenseValue(transaction, 'serviceProviderId') === ''}>
						Unbekannt
					</option>
					{#each data.serviceProviders as provider (provider.id)}
						<option
							value={provider.id}
							selected={expenseValue(transaction, 'serviceProviderId') === provider.id}
						>
							{provider.name}
						</option>
					{/each}
				</select>
				{#if formId === transaction.id && expenseErrors?.serviceProviderId}
					<span class="error">{expenseErrors.serviceProviderId}</span>
				{/if}
			</label>
			<a class="small create" href={createHref(transaction, '/dienstleister', 'expense')}
				>Neuer Dienstleister</a
			>
		</div>
		<!-- Spread open only when true so hydration does not fold back a click made before JS loads. -->
		<details
			class="split"
			{...splitValue(transaction, 1, 'Target') !== '' ||
			(formId === transaction.id &&
				Object.keys(expenseErrors ?? {}).some((key) => key.startsWith('split')))
				? { open: true }
				: {}}
		>
			<summary>Auf mehrere Konten aufteilen? Etwa Hausgeld oder Darlehensrate</summary>
			<p class="muted small hint">
				Trage die weiteren Teile ein, etwa die Rücklage oder die Tilgung. Der Rest bleibt auf dem
				Konto oben.
			</p>
			{#each Array.from({ length: EXPENSE_SPLITS }, (_, index) => index + 1) as index (index)}
				{@const targetField = `split${index}Target`}
				{@const amountField = `split${index}Amount`}
				<div class="split-fields">
					<label>
						Teil {index + 1}
						<select name={targetField} {...fieldError(transaction, expenseErrors, targetField)}>
							<option value="" selected={splitValue(transaction, index, 'Target') === ''}>
								– kein weiterer Teil –
							</option>
							{#if expenseAccounts.length > 0}
								<optgroup label="Gegenkonten">
									{#each expenseAccounts as account (account.id)}
										<option
											value="contra:{account.id}"
											selected={splitValue(transaction, index, 'Target') === `contra:${account.id}`}
										>
											{account.label}
										</option>
									{/each}
								</optgroup>
							{/if}
							<optgroup label="Kategorien">
								{#each categoryEntries as [value, label] (value)}
									<option
										value="category:{value}"
										selected={splitValue(transaction, index, 'Target') === `category:${value}`}
									>
										{label}
									</option>
								{/each}
							</optgroup>
						</select>
						{#if formId === transaction.id && expenseErrors?.[targetField]}
							<span class="error">{expenseErrors[targetField]}</span>
						{/if}
					</label>
					<label>
						Betrag Teil {index + 1}
						<input
							name={amountField}
							inputmode="decimal"
							defaultValue={splitValue(transaction, index, 'Amount')}
							placeholder="0"
							{...fieldError(transaction, expenseErrors, amountField)}
						/>
						{#if formId === transaction.id && expenseErrors?.[amountField]}
							<span class="error">{expenseErrors[amountField]}</span>
						{/if}
					</label>
				</div>
			{/each}
		</details>
		<label class="wide">
			Beschreibung
			<input
				name="description"
				maxlength="200"
				defaultValue={expenseDescription(transaction)}
				{...fieldError(transaction, expenseErrors, 'description')}
			/>
			{#if formId === transaction.id && expenseErrors?.description}
				<span class="error">{expenseErrors.description}</span>
			{/if}
		</label>
		{@render submitRow(transaction, expenseLabel(transaction))}
	</form>
{/snippet}

{#snippet otherForm(transaction: Transaction)}
	<form
		method="POST"
		action="{action('other')}#booking-error"
		class="assign"
		use:enhance={submitting(transaction.id)}
	>
		<input type="hidden" name="id" value={transaction.id} />
		<div class="field">
			<label>
				Gegenkonto
				<select name="contraAccountId" {...fieldError(transaction, otherErrors, 'contraAccountId')}>
					<option value="" selected={otherValue(transaction, 'contraAccountId') === ''}>
						– nach Art –
					</option>
					{#each otherAccounts as account (account.id)}
						<option
							value={account.id}
							selected={otherValue(transaction, 'contraAccountId') === account.id}
						>
							{account.label}
						</option>
					{/each}
				</select>
				{#if formId === transaction.id && otherErrors?.contraAccountId}
					<span class="error">{otherErrors.contraAccountId}</span>
				{/if}
			</label>
			<a
				class="small create"
				href={createHref(transaction, '/bank/gegenkonten', 'other', 'private')}>Neues Gegenkonto</a
			>
		</div>
		<label>
			Art (ohne Gegenkonto)
			<select name="kind" {...fieldError(transaction, otherErrors, 'kind')}>
				<option value="" selected={otherValue(transaction, 'kind') === ''}>– bitte wählen –</option>
				{#each otherKindEntries as [value, label] (value)}
					<option {value} selected={otherValue(transaction, 'kind') === value}>{label}</option>
				{/each}
			</select>
			{#if formId === transaction.id && otherErrors?.kind}
				<span class="error">{otherErrors.kind}</span>
			{/if}
		</label>
		{#if properties.length > 0}
			<label>
				Objekt
				<select name="propertyId" {...fieldError(transaction, otherErrors, 'propertyId')}>
					<option value="" selected={otherValue(transaction, 'propertyId') === ''}>
						– keins –
					</option>
					{#each properties as property (property.id)}
						<option
							value={property.id}
							selected={otherValue(transaction, 'propertyId') === property.id}
						>
							{property.label}
						</option>
					{/each}
				</select>
				{#if formId === transaction.id && otherErrors?.propertyId}
					<span class="error">{otherErrors.propertyId}</span>
				{/if}
			</label>
		{/if}
		<label class="wide">
			Beschreibung
			<input
				name="description"
				maxlength="200"
				defaultValue={formId === transaction.id
					? (values?.description ?? '')
					: transaction.purpose.slice(0, 200)}
			/>
		</label>
		{@render submitRow(transaction, 'Buchen')}
		<p class="muted small hint">
			Kapitalerträge, Privatentnahmen und -einlagen zählen nicht als Mieteinnahme oder Ausgabe.
			Steuern auf dein Einkommen zahlst du privat: Buche sie als Privatentnahme. Die Grundsteuer
			dagegen ist eine Ausgabe (Betriebskosten).
		</p>
	</form>
{/snippet}

{#snippet submitRow(transaction: Transaction, label: string)}
	<div class="row buttons">
		<button type="submit" disabled={pending === transaction.id}>{label}</button>
		<button
			type="submit"
			class="secondary"
			formaction={action('ignore')}
			disabled={pending === transaction.id}
		>
			Ignorieren
		</button>
	</div>
{/snippet}

<!-- The heading and the tab bar come from +layout.svelte; this page is the "Umsätze" tab. -->
<h2 class="visually-hidden">Umsätze</h2>

<div class="toolbar">
	<strong>{pluralize(data.openCount, 'offener Umsatz', 'offene Umsätze')}</strong>
	<nav class="row" aria-label="Status">
		{#each filters as filter (filter.status)}
			<a
				href={filterHref(filter.status)}
				class="button small {data.status === filter.status ? '' : 'secondary'}"
				aria-current={data.status === filter.status ? 'page' : undefined}
			>
				{filter.label}
			</a>
		{/each}
	</nav>
	{#if data.bankAccounts.length > 1}
		<form method="GET" class="row account-filter">
			{#if data.status !== 'unmatched'}<input
					type="hidden"
					name="status"
					value={data.status}
				/>{/if}
			<label class="inline">
				Konto
				<select name="konto" onchange={(event) => event.currentTarget.form?.requestSubmit()}>
					<option value="" selected={!data.bankAccountId}>alle</option>
					{#each data.bankAccounts as account (account.id)}
						<option value={account.id} selected={data.bankAccountId === account.id}>
							{account.name}
						</option>
					{/each}
				</select>
			</label>
			<noscript><button type="submit" class="secondary small">Anzeigen</button></noscript>
		</form>
	{/if}
</div>

{#if message}
	<Alert tone="danger"><p id="rent-result" tabindex="-1">{message}</p></Alert>
{:else if form?.booked}
	<Alert tone="success"
		><p id="rent-result" tabindex="-1">
			{pluralize(form.booked.count, 'Umsatz', 'Umsätze')} über insgesamt {formatCents(
				form.booked.amount
			)} als Miete zugeordnet. <a href={filterHref('matched')}>Zugeordnete Umsätze anzeigen</a>
		</p></Alert
	>
{/if}

<!-- An ignored transaction leaves the list of open ones; this brings it back at once. Later it is
     under the filter „Ignoriert“ with „Wieder öffnen“. -->
{#if form && 'ignored' in form}
	<Alert tone="success">
		<form method="POST" action={action('reopen')} class="row" use:enhance>
			<input type="hidden" name="id" value={form.ignored} />
			<span>
				Der Umsatz wird ignoriert. Du findest ihn unter
				<a href={filterHref('ignored')}>{bankTransactionStatusLabels.ignored}</a>.
			</span>
			<button type="submit" class="secondary small">Rückgängig</button>
		</form>
	</Alert>
{:else if form && 'reopened' in form}
	<Alert tone="success"><p>Der Umsatz ist wieder offen.</p></Alert>
{/if}

{#if data.transactionId}
	<Alert tone="info">
		<p>
			{data.preset?.mode
				? 'Es wird nur der Umsatz angezeigt, den du gerade buchst.'
				: 'Es wird nur ein Umsatz angezeigt, der aus dem Mietkonto oder der Kaution verlinkt ist.'}
			<a href={data.preset?.mode ? '/bank' : '/bank?status=all'}>Alle Umsätze anzeigen</a>
		</p>
	</Alert>
{/if}

{#if data.bankAccounts.length === 0}
	<EmptyState
		title="Noch keine Bankverbindung"
		text="Lege zuerst das Konto an, auf dem die Mieten eingehen; danach kannst du Kontoauszüge importieren."
	>
		<CreateButton href="/bank/konten?neu" label="Bankverbindung anlegen" />
	</EmptyState>
{:else if data.status === 'vorschlaege'}
	{#if data.page > 1 || data.more}
		<nav class="row small" aria-label="Seiten mit offenen Umsätzen">
			{#if data.page > 1}<a href="{filterHref(data.status)}&seite={data.page - 1}">Neuere Umsätze</a
				>{/if}
			<span>Seite {data.page} · bis zu 200 offene Umsätze je Seite</span>
			{#if data.more}<a href="{filterHref(data.status)}&seite={data.page + 1}">Ältere Umsätze</a
				>{/if}
		</nav>
	{/if}
	{#if data.offers.length}
		<p class="muted small">
			Wähle die passenden Mieteingänge aus. Der Buchungstag bleibt erhalten. Es entstehen keine
			neuen Regeln. <a href={filterHref('unmatched')}>Offene Umsätze einzeln prüfen</a>
		</p>
		<RentSelection offers={data.offers} action={action('assignSelected')} />
	{:else}
		<p class="muted">
			Hier gibt es keine eindeutigen Vorschläge für Mieteingänge. <a href={filterHref('unmatched')}
				>Offene Umsätze prüfen</a
			>
		</p>
	{/if}
{:else if data.transactions.length === 0}
	{#if data.transactionId}
		<p>Diesen Umsatz gibt es nicht mehr.</p>
	{:else if data.status === 'unmatched'}
		<p>Alle Umsätze sind zugeordnet oder ignoriert.</p>
	{:else}
		<p>Keine Umsätze mit diesem Status.</p>
	{/if}
{:else}
	{#if data.more}
		<Alert tone="info">
			<p>
				Es werden nur die neuesten 200 Umsätze angezeigt. Grenze die Liste über den Status oder das
				Konto ein.
			</p>
		</Alert>
	{/if}
	<p class="muted small">
		Ordnest du einen Umsatz als Miete einem Mietvertrag zu, merkt sich Mietkartei den Zahler für den
		nächsten Import.
	</p>
	<!-- One row per transaction, like a bank statement: the status, the date, who and what for, where
	     the money was booked and the amount. An open row has its assignment forms below it. -->
	<ul
		class="transactions card"
		class:trailing={data.transactions.some((transaction) => transaction.status !== 'unmatched')}
		aria-label="Umsätze"
	>
		{#each data.transactions as transaction (transaction.id)}
			<li class="transaction {transaction.status}">
				<div class="line">
					<span class="status" title={bankTransactionStatusLabels[transaction.status]}
						><span class="visually-hidden">{bankTransactionStatusLabels[transaction.status]}</span
						></span
					>
					<span class="date">{formatDate(transaction.bookingDate)}</span>
					<div class="who">
						<strong
							title={transaction.counterpartIban
								? formatIban(transaction.counterpartIban)
								: undefined}>{transaction.counterpartName || 'ohne Namen'}</strong
						>
						<span class="muted small purpose">{transaction.purpose || '–'}</span>
					</div>
					{#if transaction.status === 'matched'}
						<ul class="assignments">
							{#each transaction.assignments as assignment (assignment.id)}
								{@const lease =
									assignment.kind === 'expense' || assignment.kind === 'other'
										? undefined
										: leases.get(assignment.leaseId)}
								<li>
									<span class="target"
										>{assignment.kind === 'expense'
											? expenseCategoryLabels[assignment.category]
											: assignment.kind === 'other'
												? otherBookingKindLabels[assignment.otherKind]
												: (lease?.unit ?? 'Unbekannter Mietvertrag')}</span
									>
									<span class="muted small">{assignmentDetail(transaction, assignment)}</span>
								</li>
							{/each}
						</ul>
					{/if}
					<Money cents={transaction.amount} signed />
					<!-- The account only where the list mixes several. -->
					{#if data.bankAccounts.length > 1 && !data.bankAccountId}
						<span class="muted small account" title={transaction.bankAccountName}
							>{transaction.bankAccountName}</span
						>
					{/if}
					{#if transaction.status === 'matched'}
						<div class="trailing-action">
							<ConfirmButton
								action={action('undo')}
								label="Zuordnung aufheben"
								tone="secondary"
								small
								message="Zuordnung aufheben? Die gebuchten Zahlungen, Kautionsbewegungen, Ausgaben oder sonstigen Buchungen werden gelöscht. Von Hand erfasste und nur verbundene Ausgaben bleiben."
							>
								<input type="hidden" name="id" value={transaction.id} />
							</ConfirmButton>
						</div>
					{:else if transaction.status === 'ignored'}
						<form
							method="POST"
							action={action('reopen')}
							class="trailing-action"
							use:enhance={submitting(transaction.id)}
						>
							<input type="hidden" name="id" value={transaction.id} />
							<button type="submit" class="secondary small" disabled={pending === transaction.id}>
								Wieder öffnen
							</button>
						</form>
					{/if}
				</div>

				{#if transaction.status === 'unmatched'}
					{@const mode = bookingMode(transaction)}
					<!-- A named disclosure selects one row on phones, even without JS. Keep the forms
					     beside it so they can stay visible on desktop and retain input when switching rows. -->
					<details
						class="booking"
						name="booking"
						{...(formId ?? data.transactionId) === transaction.id ? { open: true } : {}}
					>
						<summary aria-controls="booking-{transaction.id}">
							Zuordnung prüfen
							<span class="visually-hidden">
								{transaction.counterpartName} · {formatDate(transaction.bookingDate)} · {formatCents(
									transaction.amount
								)}
							</span>
							<span class="muted small preview">{bookingHint(transaction)}</span>
						</summary>
						{#if transaction.counterpartIban}
							<span class="muted small">{formatIban(transaction.counterpartIban)}</span>
						{/if}
					</details>
					<div class="work" id="booking-{transaction.id}">
						{#if transaction.handEntries.length > 0}
							<div class="hand-entries">
								<p class="small">
									<strong>Schon von Hand erfasst?</strong> Verbinde den Umsatz mit der Ausgabe, statt
									ihn noch einmal zu buchen.
								</p>
								<ul>
									{#each transaction.handEntries as entry (entry.id)}
										<li>
											<span>
												{entry.description} · {formatDate(entry.date)} · {entry.scopeLabel}
											</span>
											<form
												method="POST"
												action={action('match')}
												use:enhance={submitting(transaction.id)}
											>
												<input type="hidden" name="id" value={transaction.id} />
												<input type="hidden" name="expenseId" value={entry.id} />
												<button
													type="submit"
													class="secondary small"
													disabled={pending === transaction.id}
												>
													Verbinden
												</button>
											</form>
										</li>
									{/each}
								</ul>
							</div>
						{/if}
						{#if data.role !== 'viewer' && data.aiDrafts}
							<AiMatchButton
								transactionId={transaction.id}
								containerId="booking-{transaction.id}"
								rowLabel={`${transaction.counterpartName || 'ohne Namen'} · ${formatDate(transaction.bookingDate)} · ${formatCents(transaction.amount)}`}
							/>
						{/if}
						<fieldset class="modes">
							<legend>Buchen als</legend>
							{#each bookingModes(transaction) as option (option.mode)}
								<label class="mode">
									<input
										type="radio"
										name="mode-{transaction.id}"
										value={option.mode}
										defaultChecked={mode === option.mode}
									/>
									<span>{option.label}</span>
								</label>
							{/each}
						</fieldset>
						<div class="pane rent">{@render rentForm(transaction)}</div>
						<div class="pane expense">{@render expenseForm(transaction)}</div>
						<div class="pane other">{@render otherForm(transaction)}</div>
					</div>
				{/if}
			</li>
		{/each}
	</ul>
{/if}

<style>
	/* The list is a container: a wide one lays each row out in aligned columns (status, date, who,
	   booked to, amount, action); a narrow one stacks them under the name and amount. */
	.transactions {
		container-type: inline-size;
		list-style: none;
		margin: 0;
		padding: 0;
	}
	.transaction {
		padding: 0.9rem 1.25rem;
	}
	.transaction + .transaction {
		border-top: 1px solid var(--color-border);
	}
	.line {
		display: grid;
		grid-template-columns: 0.625rem minmax(0, 1fr) auto;
		grid-template-areas:
			'status who amount'
			'. date date'
			'. assignments assignments'
			'. action action';
		gap: 0.15rem 0.75rem;
		align-items: start;
	}
	/* The status as a dot, the word for screen readers and on hover: a ring while the transaction is
	   open, a green dot once assigned, a grey dot when ignored. */
	.status {
		grid-area: status;
		width: 0.625rem;
		height: 0.625rem;
		margin-top: 0.4rem;
		border-radius: 50%;
		box-sizing: border-box;
	}
	.unmatched .status {
		border: 2px solid var(--color-text);
	}
	.matched .status {
		background: var(--color-success);
		box-shadow: 0 0 0 3px var(--color-success-subtle);
	}
	.ignored .status {
		background: var(--color-muted);
		opacity: 0.6;
	}
	.date {
		grid-area: date;
		font-variant-numeric: tabular-nums;
		color: var(--color-muted);
		font-size: var(--text-sm);
	}
	.who {
		grid-area: who;
		min-width: 0;
	}
	.who strong,
	.purpose,
	.target {
		display: block;
	}
	.who strong {
		font-weight: 600;
	}
	.purpose {
		overflow-wrap: anywhere;
	}
	.ignored .who strong,
	.ignored .line > :global(.money) {
		color: var(--color-muted);
		font-weight: 400;
	}
	.assignments {
		grid-area: assignments;
		display: grid;
		gap: 0.35rem;
		min-width: 0;
		margin: 0.35rem 0 0;
		padding: 0;
		list-style: none;
	}
	.line > :global(.money) {
		grid-area: amount;
		justify-self: end;
		font-weight: 500;
	}
	/* A long account name is cut on desktop, whole on hover. On a phone it wraps
	   at the right end of the date's line. */
	.account {
		grid-area: date;
		justify-self: end;
		max-width: calc(100% - 6.5rem);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-weight: 400;
	}
	.trailing-action {
		grid-area: action;
		margin-top: 0.5rem;
	}
	.account-filter,
	.account-filter label {
		min-width: 0;
		max-width: 100%;
	}
	.booking {
		display: none;
	}
	/* What to do with an open transaction: a quiet panel under its row. */
	.work {
		display: grid;
		gap: 0.75rem;
		min-width: 0;
		margin-top: 0.75rem;
		padding: 1rem;
		border-radius: var(--radius);
		background: var(--color-subtle);
	}
	.assign {
		display: grid;
		gap: 0.5rem;
		grid-template-columns: repeat(auto-fit, minmax(min(14rem, 100%), 1fr));
		align-items: start;
	}
	/* The description is free text: it takes the whole width, the selects share a line. */
	.assign .wide,
	.assign .split,
	.assign .row,
	.assign .hint,
	.assign .error,
	.assign .preset {
		grid-column: 1 / -1;
	}
	.split-fields {
		display: grid;
		gap: 0.5rem;
		grid-template-columns: repeat(auto-fit, minmax(min(12rem, 100%), 1fr));
		margin-top: 0.5rem;
	}
	.preset,
	.hint {
		margin: 0;
	}
	.hand-entries {
		border: 1px solid var(--color-border);
		border-radius: var(--radius);
		padding: 0.5rem 0.75rem;
		margin-bottom: 0.75rem;
	}
	.hand-entries p {
		margin: 0 0 0.25rem;
	}
	.hand-entries ul {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: 0.25rem;
	}
	.hand-entries li {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
	}
	/* „Buchen als“: three pills, the chosen one filled; its form shows below. */
	.modes {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.4rem;
		margin: 0;
		padding: 0;
		border: 0;
		min-width: 0;
	}
	.modes legend {
		float: left;
		margin-right: 0.35rem;
		padding: 0;
		font-weight: 600;
	}
	.mode {
		position: relative;
		display: inline-flex;
		margin: 0;
		font-weight: 400;
	}
	.mode input {
		position: absolute;
		opacity: 0;
		inset: 0;
		margin: 0;
		cursor: pointer;
	}
	.mode span {
		padding: 0.3rem 0.8rem;
		border: 1px solid var(--color-border);
		border-radius: 999px;
		background: var(--color-surface);
		font-size: var(--text-sm);
		white-space: nowrap;
	}
	.mode input:checked + span {
		border-color: var(--color-accent);
		background: var(--color-accent);
		color: var(--color-accent-text);
		font-weight: 600;
	}
	.mode input:focus-visible + span {
		outline: 2px solid var(--color-text);
		outline-offset: 2px;
	}
	.pane {
		display: none;
	}
	.work:has(input[value='rent']:checked) .pane.rent,
	.work:has(input[value='expense']:checked) .pane.expense,
	.work:has(input[value='other']:checked) .pane.other {
		display: block;
	}
	.field {
		display: grid;
		gap: 0.2rem;
		min-width: 0;
	}
	.create {
		justify-self: start;
		color: var(--color-muted);
		text-decoration: underline;
		text-underline-offset: 2px;
	}
	nav a[aria-current='page'] {
		font-weight: 600;
	}
	@media (max-width: 40rem), (width < 60rem) and (pointer: coarse) {
		.account-filter,
		.account-filter label.inline {
			display: grid;
			grid-template-columns: minmax(0, 1fr);
			width: 100%;
		}
		@container (width < 52rem) {
			.line {
				grid-template-areas:
					'status who amount'
					'. purpose purpose'
					'. date date'
					'. assignments assignments'
					'. action action';
			}
			.who {
				display: contents;
			}
			.who strong {
				grid-area: who;
			}
			.purpose {
				grid-area: purpose;
			}
			.account {
				white-space: normal;
				text-align: right;
			}
		}
		/* Keep the selected summary in view when a taller form above it closes. */
		.transaction:not(:focus-within) {
			overflow-anchor: none;
		}
		.booking {
			display: block;
		}
		.booking summary {
			font-weight: 600;
			cursor: pointer;
		}
		.preview {
			display: block;
			margin-left: 1.375rem;
			font-weight: 400;
		}
		.booking:not([open]) + .work {
			display: none;
		}
		.work {
			grid-template-columns: minmax(0, 1fr);
			margin-top: 0.25rem;
		}
		.mode span {
			white-space: normal;
		}
	}
	@container (min-width: 52rem) {
		.line {
			grid-template-columns: 0.625rem 5.5rem minmax(0, 3fr) minmax(0, 2fr) 11rem;
			grid-template-areas:
				'status date who assignments amount'
				'. . who assignments account';
			/* A taller name or assignment leaves the account right under the amount. */
			grid-template-rows: auto 1fr;
			gap: 0 1rem;
		}
		.trailing .line {
			grid-template-columns: 0.625rem 5.5rem minmax(0, 3fr) minmax(0, 2fr) 11rem 11rem;
			grid-template-areas:
				'status date who assignments amount action'
				'. . who assignments account action';
		}
		/* Without an assignment the name and purpose take its column too. */
		.unmatched .who,
		.ignored .who {
			grid-area: who-start / who-start / who-end / assignments-end;
		}
		.date {
			color: inherit;
			font-size: inherit;
		}
		.account {
			grid-area: account;
			max-width: 100%;
		}
		.assignments {
			margin-top: 0;
		}
		.trailing-action {
			margin-top: 0;
			justify-self: end;
		}
		/* The forms line up with the name above them. */
		.work {
			margin-left: calc(0.625rem + 5.5rem + 2rem);
		}
		/* Lease labels are long, so the lease gets the wider column; the buttons sit beside the
		   selects. */
		.rent {
			grid-template-columns: minmax(0, 2fr) minmax(10rem, 1fr) auto;
			align-items: end;
		}
		.rent .buttons {
			grid-column: auto;
		}
	}
</style>
