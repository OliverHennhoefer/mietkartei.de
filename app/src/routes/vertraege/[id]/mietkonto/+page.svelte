<script lang="ts">
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { page } from '$app/state';
	import Alert from '#lib/components/Alert.svelte';
	import Badge from '#lib/components/Badge.svelte';
	import Balance from '#lib/components/Balance.svelte';
	import CreateButton from '#lib/components/CreateButton.svelte';
	import FormDialog from '#lib/components/FormDialog.svelte';
	import Field from '#lib/components/Field.svelte';
	import Money from '#lib/components/Money.svelte';
	import PreviewLink from '#lib/components/PreviewLink.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import SortHeader from '#lib/components/SortHeader.svelte';
	import { formatDate, formatMonth } from '#lib/dates.ts';
	import { formatRate } from '#lib/domain/default-interest.ts';
	import { reminderLevelLabels } from '#lib/domain/reminders.ts';
	import { formatCents, formatCentsPlain } from '#lib/money.ts';
	import { byDate, byNumber, bySeverity, byText, TableSort } from '#lib/table-sort.svelte.ts';
	import type { PageProps } from './$types';
	import BankReview from './BankReview.svelte';
	import Instalments from './Instalments.svelte';

	let { data, form }: PageProps = $props();

	// Each form keeps its own errors and values; the other one re-renders with its defaults.
	const failed = $derived(form && 'errors' in form ? form : undefined);
	const paymentErrors = $derived(failed?.form === 'payment' ? failed.errors : undefined);
	const paymentValues = $derived(failed?.form === 'payment' ? failed.values : undefined);
	const adjustmentErrors = $derived(failed?.form === 'adjustment' ? failed.errors : undefined);
	const adjustmentValues = $derived(failed?.form === 'adjustment' ? failed.values : undefined);
	const editErrors = $derived(failed?.form === 'edit' ? failed.errors : undefined);
	// After a refused save the typed values win; otherwise the dialog shows the line as stored.
	const editValues = $derived(
		(failed?.form === 'edit' ? failed.values : undefined) ??
			(data.editing && {
				date: data.editing.date,
				amount: formatCentsPlain(Math.abs(data.editing.amount)),
				note: data.editing.note ?? '',
				side:
					data.editing.kind === 'payment'
						? data.editing.amount < 0
							? 'refund'
							: 'received'
						: data.editing.amount < 0
							? 'credit'
							: 'claim'
			})
	);
	const base = $derived(`/vertraege/${data.lease.id}/mietkonto`);
	/** The page with the shown months kept and another parameter, for the dialogs' links. */
	const withRange = (name?: string, value?: string) => {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- built and read once, for a link
		const query = new URLSearchParams({ from: data.range.from, to: data.range.to });
		if (name && value) query.set(name, value);
		return `${base}?${query}`;
	};
	// ?neu=zahlung and ?neu=korrektur open the dialog that books one; it stays open while the
	// server refuses the input.
	const creating = $derived(form && 'booked' in form ? null : page.url.searchParams.get('neu'));
	// What the dialog booked, confirmed above the balance once it has closed.
	let booked = $state<string>();
	$effect(() => {
		if (creating) booked = undefined;
	});
	const bookedShown = $derived(
		creating ? undefined : (booked ?? (form && 'booked' in form ? form.booked : undefined))
	);
	const reminderErrors = $derived(failed?.form === 'reminder' ? failed.errors : undefined);
	const refused = $derived(form?.form === 'reminderRefused' ? form : undefined);
	const reminderValues = $derived(failed?.form === 'reminder' ? failed.values : refused?.values);
	const bankReview = $derived(refused?.values.bankReview ?? data.bankReview);

	const reminderPdf = (id: string) => `/vertraege/${data.lease.id}/mietkonto/schreiben/${id}`;
	const reminderTitle = (reminder: (typeof data.reminders.reminders)[number]) =>
		`${reminderLevelLabels[reminder.level]} vom ${formatDate(reminder.date)}`;
	const created = $derived(
		form?.reminderId
			? data.reminders.reminders.find((reminder) => reminder.id === form.reminderId)
			: undefined
	);
	const latest = $derived(data.reminders.current[0]);
	const hasInstalments = $derived(data.reminders.items.some((item) => item.instalment));
	const rowSort = new TableSort<PageProps['data']['rows'][number]>({
		date: byDate((row) => row.date),
		label: byText((row) => row.label),
		debit: byNumber((row) => (row.credit === 0 ? row.debit : null)),
		credit: byNumber((row) => (row.credit > 0 ? row.credit : null)),
		balance: byNumber((row) => row.balance)
	});
	type Reminders = PageProps['data']['reminders'];
	const itemSort = new TableSort<Reminders['items'][number]>({
		due: byDate((item) => item.dueDate),
		label: byText((item) => item.label),
		amount: byNumber((item) => item.amount),
		open: byNumber((item) => item.open)
	});
	const reminderSort = new TableSort<Reminders['reminders'][number]>({
		date: byDate((reminder) => reminder.date),
		level: bySeverity((reminder) => reminder.level),
		amount: byNumber((reminder) => reminder.amount),
		deadline: byDate((reminder) => reminder.paymentDeadline)
	});
	const interestBasis = $derived.by(() => {
		const rate = data.reminders.baseRates.latest;
		const basis = 'Fünf Prozentpunkte über dem Basiszinssatz (§ 288 Abs. 1 BGB)';
		return rate
			? `${basis}, der seit ${formatDate(rate.validFrom)} ${formatRate(rate.rate)} beträgt (Quelle: Deutsche Bundesbank).`
			: `${basis}.`;
	});
	const baseRateError = $derived(
		data.reminders.baseRates.error ? ` (${data.reminders.baseRates.error})` : ''
	);

	/** Fills the payment form like the last payment: today, its amount and its note. */
	function repeatLastPayment(paymentForm: HTMLFormElement | null) {
		const last = data.lastPayment;
		if (!last || !paymentForm) return;
		const amount = paymentForm.elements.namedItem('amount');
		const note = paymentForm.elements.namedItem('note');
		const side = paymentForm.elements.namedItem('side');
		if (amount instanceof HTMLInputElement) amount.value = formatCentsPlain(Math.abs(last.amount));
		if (note instanceof HTMLInputElement) note.value = last.note ?? '';
		if (side instanceof HTMLSelectElement) side.value = last.amount < 0 ? 'refund' : 'received';
	}
</script>

<!-- The heading and tab bar come from +layout.svelte; this page is the "Mietkonto" tab. -->
<h2 class="visually-hidden">Mietkonto</h2>

<div class="toolbar">
	<form method="GET" class="row" aria-label="Zeitraum">
		<label class="inline">
			von
			<input type="month" name="from" value={data.range.from} required />
		</label>
		<label class="inline">
			bis
			<input type="month" name="to" value={data.range.to} required />
		</label>
		<button type="submit" class="secondary small">Anzeigen</button>
	</form>
	<a class="small" href="/mietkonto?filter=alle">Alle Mietkonten</a>
</div>

{#if form && 'message' in form && !refused}
	<Alert tone="danger"><p>{form.message}</p></Alert>
{:else if bookedShown}
	<Alert tone="success">
		<p>{bookedShown === 'payment' ? 'Zahlung gebucht.' : 'Korrektur gebucht.'}</p>
	</Alert>
{:else if form?.reminderId}
	<Alert tone="success">
		<p>
			Schreiben erstellt.
			<PreviewLink
				href={reminderPdf(form.reminderId)}
				text="{reminderPdf(form.reminderId)}/text"
				title={created ? reminderTitle(created) : 'Schreiben'}>Schreiben ansehen</PreviewLink
			>
		</p>
	</Alert>
{/if}

<p class="balance">
	<strong
		>Saldo <Balance
			cents={data.balance}
			overdue={!data.reminders.instalmentActive || data.reminders.overdue === data.balance}
			provisional={data.reminders.instalmentReview}
			label
		/></strong
	>
	<span class="muted small">
		über alle Buchungen · {formatMonth(data.range.from)} bis {formatMonth(data.range.to)} unten
	</span>
</p>
<div class="toolbar">
	<CreateButton
		href={withRange('neu', 'zahlung')}
		label="Zahlung buchen"
		data-sveltekit-reset={false}
	/>
	<CreateButton
		href={withRange('neu', 'korrektur')}
		label="Korrektur oder Anfangssaldo"
		secondary
		data-sveltekit-reset={false}
	/>
</div>

{#if data.rows.length === 0}
	<p class="muted">In diesem Zeitraum gibt es keine Buchungen.</p>
{:else}
	<div class="table-wrap">
		<table class="table ledger" aria-label="Buchungen">
			<thead>
				<tr>
					<SortHeader sort={rowSort} key="date">Datum</SortHeader>
					<SortHeader sort={rowSort} key="label">Buchung</SortHeader>
					<SortHeader sort={rowSort} key="debit" class="num">Soll</SortHeader>
					<SortHeader sort={rowSort} key="credit" class="num">Haben</SortHeader>
					<SortHeader sort={rowSort} key="balance" class="num">
						Saldo
						{#snippet after()}<span class="legend">+ Guthaben · − Rückstand</span>{/snippet}
					</SortHeader>
				</tr>
			</thead>
			<tbody>
				{#each rowSort.rows(data.rows) as row (row.id)}
					<tr
						id={row.kind === 'payment' ? `zahlung-${row.id}` : undefined}
						aria-current={row.kind === 'payment' && page.url.hash === `#zahlung-${row.id}`
							? 'location'
							: undefined}
					>
						<td>
							{#if row.deletable}
								<a href={withRange('bearbeiten', row.id)} data-sveltekit-reset="false"
									>{formatDate(row.date)}</a
								>
							{:else}
								{formatDate(row.date)}
							{/if}
						</td>
						<td>
							{row.label}
							{#if row.fromBank}
								<!-- Changed or undone at the bank transaction, so the badge leads there. -->
								<a
									class="from-bank"
									href={row.bankTransactionId
										? `/bank?umsatz=${row.bankTransactionId}`
										: '/bank?status=matched'}
									title="Aus einem Umsatz, dort lässt sich die Zuordnung aufheben"
									><Badge tone="info">Umsatz</Badge></a
								>
							{/if}
						</td>
						<!-- A credit stands in Haben and a refund in Soll, so neither column needs a sign. -->
						<td class="num"
							>{#if row.credit === 0}<Money cents={row.debit} />{/if}</td
						>
						<td class="num"
							>{#if row.credit > 0}<Money cents={row.credit} />{/if}</td
						>
						<td class="num"><Balance cents={row.balance} tone={false} /></td>
					</tr>
				{/each}
			</tbody>
			<tfoot>
				<tr>
					<td colspan="2">Summe {formatMonth(data.range.from)} bis {formatMonth(data.range.to)}</td>
					<td class="num"><Money cents={data.debit} /></td>
					<td class="num"><Money cents={data.credit} /></td>
					<td class="num"
						><Balance
							cents={data.windowBalance}
							overdue={!data.reminders.instalmentActive}
							provisional={data.reminders.instalmentReview}
							tone={false}
							label
						/></td
					>
				</tr>
			</tfoot>
		</table>
	</div>
{/if}

<Instalments {data} {form} />

<h2 id="zahlungserinnerung">Zahlungserinnerung und Mahnung</h2>
{#if refused}
	<Alert tone="danger"><p>{refused.message}</p></Alert>
{/if}
{#if data.reminders.items.length === 0}
	<p class="muted">
		{data.reminders.instalmentReview
			? 'Bis zur Klärung der Ratenvereinbarung sind Zahlungserinnerungen und Mahnungen gesperrt.'
			: 'Heute ist nichts überfällig.'}
	</p>
{:else}
	<p>
		{data.reminders.instalmentReview ? 'Vorläufig fällig' : 'Heute überfällig'}:
		{#if data.reminders.instalmentReview}
			<strong><Money cents={data.reminders.overdue} /></strong>
		{:else}
			<strong><Balance cents={data.reminders.overdue} /></strong>
		{/if}
		{#if latest}
			<span class="muted">
				· zuletzt {reminderLevelLabels[latest.level]} vom {formatDate(latest.date)}, Frist bis
				{formatDate(latest.paymentDeadline)}
			</span>
			{#if latest.paymentDeadline < data.today}
				<Badge tone="danger">Frist abgelaufen</Badge>
			{/if}
		{/if}
	</p>
	{#if !data.reminders.instalmentReview && data.reminders.interest.amount > 0 && !data.reminders.baseRates.outdated}
		<p>
			Verzugszinsen bis heute: <strong><Money cents={data.reminders.interest.amount} /></strong>
			<span class="muted"
				>· {interestBasis}
				{hasInstalments
					? 'Ohne Raten. Das Schreiben nennt keinen Zinsbetrag.'
					: 'Ab der Mahnung nennt das Schreiben den Betrag.'}</span
			>
		</p>
	{/if}
	{#if data.reminders.baseRates.outdated}
		<Alert tone="warning">
			<p>
				Der Basiszinssatz für das laufende Halbjahr liegt noch nicht vor{baseRateError}. Bis dahin
				nennt eine Mahnung für dieses Halbjahr keinen Zinsbetrag.
			</p>
		</Alert>
	{/if}
	<div class="table-wrap">
		<table class="table" aria-label="Offene Posten">
			<thead>
				<tr>
					<SortHeader sort={itemSort} key="due">Fällig am</SortHeader>
					<SortHeader sort={itemSort} key="label">Buchung</SortHeader>
					<SortHeader sort={itemSort} key="amount" class="num">Betrag</SortHeader>
					<SortHeader sort={itemSort} key="open" class="num">Offen</SortHeader>
				</tr>
			</thead>
			<tbody>
				{#each itemSort.rows(data.reminders.items) as item, index (index)}
					<tr>
						<td>{formatDate(item.dueDate)}</td>
						<td>{item.label}</td>
						<td class="num"><Money cents={item.amount} /></td>
						<td class="num"><Money cents={item.open} /></td>
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
	{#if !data.reminders.instalmentReview}
		<form
			method="POST"
			action="?/reminder"
			class="card"
			aria-label="Zahlungserinnerung erstellen"
			use:enhance={() =>
				async ({ result, update }) => {
					// A payment may have arrived in another tab. Refresh the open items on refusal too.
					if (result.type === 'failure') await invalidateAll();
					await update();
				}}
		>
			<input type="hidden" name="revision" value={data.instalments.revision} />
			{#if bankReview}
				<BankReview review={bankReview} />
			{/if}
			<Field
				label="Art des Schreibens"
				error={reminderErrors?.level}
				hint={hasInstalments
					? 'Prüfe die vereinbarten Termine und die passende Mahnstufe.'
					: 'Vorgeschlagen ist die Stufe nach dem letzten Schreiben zu diesem Rückstand. Verzug tritt bei der Miete auch ohne Mahnung ein.'}
			>
				<select name="level" required>
					{#each [1, 2, 3] as const as level (level)}
						<option
							value={String(level)}
							selected={(reminderValues?.level ?? String(data.reminders.suggestedLevel)) ===
								String(level)}
						>
							{reminderLevelLabels[level]}
						</option>
					{/each}
				</select>
			</Field>
			<Field
				label="Datum des Schreibens"
				error={reminderErrors?.date}
				hint="Aufgeführt wird, was an diesem Tag offen ist."
			>
				<input
					type="date"
					name="date"
					max={data.today}
					defaultValue={reminderValues?.date ?? data.today}
					aria-invalid={reminderErrors?.date ? 'true' : undefined}
					required
				/>
			</Field>
			<Field label="Zahlungsfrist" error={reminderErrors?.paymentDeadline}>
				<input
					type="date"
					name="paymentDeadline"
					defaultValue={reminderValues?.paymentDeadline ?? data.paymentDeadlineDefault}
					aria-invalid={reminderErrors?.paymentDeadline ? 'true' : undefined}
					required
				/>
			</Field>
			{#if data.missingBank}
				<div class="form-wide">
					<Alert tone="warning"
						><p>
							Mietkonto oder Kontoinhaber fehlt. Das Schreiben enthält keine IBAN und keinen
							GiroCode.
							{#if data.role === 'owner'}<a href="/vertraege/{data.lease.id}#mietkonto"
									>Mietkonto wählen</a
								>{/if}
						</p></Alert
					>
				</div>
			{/if}
			{#if !data.landlordComplete}
				<div class="form-wide">
					<Alert tone="warning">
						<p>
							Der Absender für das Schreiben ist unvollständig.
							<a href="/einstellungen/profil">Vermieterdaten ergänzen</a>
						</p>
					</Alert>
				</div>
			{/if}
			<div class="form-actions">
				<button type="submit" class="secondary">Schreiben erstellen</button>
			</div>
		</form>
	{/if}
{/if}

{#if data.reminders.reminders.length > 0}
	<div class="table-wrap">
		<table class="table" aria-label="Erstellte Schreiben">
			<thead>
				<tr>
					<SortHeader sort={reminderSort} key="date">Datum</SortHeader>
					<SortHeader sort={reminderSort} key="level">Schreiben</SortHeader>
					<SortHeader sort={reminderSort} key="amount" class="num">Betrag</SortHeader>
					<SortHeader sort={reminderSort} key="deadline">Zahlungsfrist</SortHeader>
					<th class="actions"><span class="visually-hidden">Aktionen</span></th>
				</tr>
			</thead>
			<tbody>
				{#each reminderSort.rows(data.reminders.reminders) as reminder (reminder.id)}
					<tr>
						<td>
							<a href={withRange('schreiben', reminder.id)} data-sveltekit-reset="false"
								>{formatDate(reminder.date)}</a
							>
						</td>
						<td>{reminderLevelLabels[reminder.level]}</td>
						<td class="num"><Money cents={reminder.amount} /></td>
						<td>{formatDate(reminder.paymentDeadline)}</td>
						<td class="actions">
							<div class="row-actions">
								<PreviewLink
									href={reminderPdf(reminder.id)}
									text="{reminderPdf(reminder.id)}/text"
									title={reminderTitle(reminder)}
									class="button secondary small"><Icon name="file" size={14} /> Ansehen</PreviewLink
								>
							</div>
						</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
{/if}

{#if creating === 'zahlung'}
	<FormDialog
		title="Zahlung buchen"
		action="?/payment"
		submitLabel="Zahlung buchen"
		close={withRange()}
		onsaved={() => (booked = 'payment')}
	>
		{#if data.lastPayment}
			<p class="form-wide last-payment muted small">
				<span>
					Letzte Zahlung: {formatCents(data.lastPayment.amount)} am {formatDate(
						data.lastPayment.date
					)}{data.lastPayment.note ? ` („${data.lastPayment.note}“)` : ''}
				</span>
				<button
					type="button"
					class="secondary small"
					onclick={(event) => repeatLastPayment(event.currentTarget.form)}
				>
					Wie letzte Zahlung
				</button>
			</p>
		{/if}
		{@render entryFields({
			kind: 'payment',
			errors: paymentErrors,
			values: paymentValues,
			defaultDate: data.today,
			defaultAmount: data.reminders.instalmentActive ? '' : formatCentsPlain(data.paymentDefault),
			amountHint: data.reminders.instalmentActive
				? 'Bei laufender Ratenvereinbarung den tatsächlichen Zahlungseingang eingeben.'
				: 'Vorbelegt mit dem offenen Saldo, sonst der Gesamtmiete.',
			notePlaceholder: 'z. B. Überweisung, bar erhalten'
		})}
	</FormDialog>
{:else if creating === 'korrektur'}
	<FormDialog
		title="Korrektur oder Anfangssaldo"
		action="?/adjustment"
		submitLabel="Korrektur buchen"
		close={withRange()}
		onsaved={() => (booked = 'adjustment')}
	>
		<p class="muted form-wide">
			Für Korrekturen und den Anfangssaldo. Führst du das Mietkonto erst ab einem späteren Datum
			(„Mietkonto führen ab“), buchst du den Stand an diesem Tag hier mit dem Vermerk
			„Anfangssaldo“: einen Rückstand als Forderung, ein Guthaben als Gutschrift.
		</p>
		{@render entryFields({
			kind: 'adjustment',
			errors: adjustmentErrors,
			values: adjustmentValues,
			defaultDate: data.today,
			defaultAmount: '',
			amountPlaceholder: 'z. B. 50,00',
			notePlaceholder: 'z. B. Anfangssaldo, Mietminderung'
		})}
	</FormDialog>
{/if}

{#snippet entryFields(config: {
	kind: 'payment' | 'adjustment';
	errors: Partial<Record<'date' | 'side' | 'amount' | 'note', string>> | undefined;
	values: Record<string, string> | undefined;
	defaultDate: string;
	defaultAmount: string;
	amountHint?: string;
	amountPlaceholder?: string;
	notePlaceholder?: string;
})}
	{@const isPayment = config.kind === 'payment'}
	<Field label="Datum" error={config.errors?.date}>
		<input
			type="date"
			name="date"
			defaultValue={config.values?.date ?? config.defaultDate}
			aria-invalid={config.errors?.date ? 'true' : undefined}
			required
		/>
	</Field>
	<Field label="Art" error={config.errors?.side}>
		{#if isPayment}
			{@render paymentSide(config.values?.side)}
		{:else}
			{@render adjustmentSide(config.values?.side)}
		{/if}
	</Field>
	<Field label="Betrag in €" error={config.errors?.amount} hint={config.amountHint}>
		<input
			name="amount"
			inputmode="decimal"
			defaultValue={config.values?.amount ?? config.defaultAmount}
			placeholder={config.amountPlaceholder}
			aria-invalid={config.errors?.amount ? 'true' : undefined}
			required
		/>
	</Field>
	<Field label={isPayment ? 'Vermerk (optional)' : 'Vermerk'} error={config.errors?.note}>
		<input
			name="note"
			defaultValue={config.values?.note ?? ''}
			placeholder={config.notePlaceholder}
			aria-invalid={config.errors?.note ? 'true' : undefined}
			required={!isPayment}
		/>
	</Field>
{/snippet}

{#if data.editing && editValues}
	{@const payment = data.editing.kind === 'payment'}
	{#key data.editing.id}
		<FormDialog
			title={payment ? 'Zahlung bearbeiten' : 'Korrektur bearbeiten'}
			action="?/update"
			deleteAction="?/delete"
			deleteMessage="{payment ? 'Zahlung' : 'Korrektur'} vom {formatDate(
				data.editing.date
			)} über {formatCents(data.editing.amount)} löschen?"
			close={withRange()}
			error={form && 'message' in form ? form.message : undefined}
		>
			<input type="hidden" name="id" value={data.editing.id} />
			{@render entryFields({
				kind: payment ? 'payment' : 'adjustment',
				errors: editErrors,
				values: editValues,
				defaultDate: editValues.date,
				defaultAmount: editValues.amount
			})}
		</FormDialog>
	{/key}
{/if}

{#if data.reminder}
	{#key data.reminder.id}
		<FormDialog
			title={reminderTitle(data.reminder)}
			deleteAction="?/deleteReminder"
			deleteMessage="{reminderTitle(
				data.reminder
			)} löschen? Das Schreiben verschwindet nur hier, nicht beim Mieter."
			close={withRange()}
			error={form && 'message' in form ? form.message : undefined}
		>
			<input type="hidden" name="id" value={data.reminder.id} />
			<dl class="details">
				<dt>Betrag</dt>
				<dd><Money cents={data.reminder.amount} /></dd>
				<dt>Zahlungsfrist</dt>
				<dd>{formatDate(data.reminder.paymentDeadline)}</dd>
				<dt>Schreiben</dt>
				<dd>
					<PreviewLink
						href={reminderPdf(data.reminder.id)}
						text="{reminderPdf(data.reminder.id)}/text"
						title={reminderTitle(data.reminder)}>Ansehen</PreviewLink
					>
				</dd>
			</dl>
		</FormDialog>
	{/key}
{/if}

{#snippet paymentSide(value: string | undefined)}
	<select name="side" required>
		<option value="received" selected={value !== 'refund'}>Zahlung erhalten (Haben)</option>
		<option value="refund" selected={value === 'refund'}>Rückzahlung (Soll)</option>
	</select>
{/snippet}

{#snippet adjustmentSide(value: string | undefined)}
	<select name="side" required>
		<option value="claim" selected={value !== 'credit'}>Forderung (Soll)</option>
		<option value="credit" selected={value === 'credit'}>Gutschrift (Haben)</option>
	</select>
{/snippet}

<style>
	.ledger tr:target,
	.ledger tr[aria-current='location'] {
		outline: 2px solid currentColor;
		outline-offset: -2px;
	}

	.legend {
		display: block;
		font-weight: 400;
		font-size: var(--text-xs);
	}
	.from-bank {
		text-decoration: none;
	}
	.last-payment {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.25rem 0.75rem;
		margin: 0;
	}
	.balance {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 0.25rem 1rem;
		margin: 0 0 1rem;
	}
	/* On a phone a booking takes two lines instead of a card of five: date and text, then the
	   amount with Soll or Haben in front and the balance at the right. */
	@media (max-width: 40rem) {
		.ledger tbody tr {
			display: grid;
			grid-template-columns: 6.25rem minmax(0, 1fr) auto;
			/* The amount starts below the date: beside the balance it would not fit in one line. */
			grid-template-areas:
				'date label label'
				'amount amount balance';
			gap: 0.2rem 0.75rem;
			padding-block: 0.6rem;
		}
		.ledger tbody td {
			margin: 0;
		}
		.ledger tbody td:nth-child(1) {
			grid-area: date;
			font-weight: 400;
			color: var(--color-muted);
		}
		.ledger tbody td:nth-child(2) {
			grid-area: label;
		}
		.ledger tbody td:nth-child(3),
		.ledger tbody td:nth-child(4) {
			grid-area: amount;
		}
		.ledger tbody td:nth-child(5) {
			grid-area: balance;
			text-align: right;
		}
		.ledger tbody td:global([data-label]):not(:first-child) {
			padding-left: 0;
		}
		.ledger tbody td:global([data-label]):not(:first-child)::before {
			float: none;
			width: auto;
			margin: 0 0.4rem 0 0;
		}
		.ledger tbody td:nth-child(2):global([data-label])::before {
			content: none;
		}
	}
</style>
