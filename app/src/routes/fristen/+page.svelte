<script lang="ts">
	import { enhance } from '$app/forms';
	import { addDays, daysBetween, dueIn, formatDate } from '#lib/dates.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const monthFormat = new Intl.DateTimeFormat('de-DE', { month: 'short', timeZone: 'UTC' });
	const utc = (date: string) => new Date(`${date}T00:00:00Z`);

	/** Highlight overdue deadlines and those coming up in the next two weeks. */
	const soon = (date: string) => daysBetween(data.today, date) <= 14;
	const overdueBankAlerts = $derived(data.bankAlerts.filter((alert) => alert.overdue));
	const upcomingBankAlerts = $derived(data.bankAlerts.filter((alert) => !alert.overdue));
	const overdueDeadlines = $derived(data.deadlines.filter((deadline) => deadline.overdue));
	const upcomingDeadlines = $derived(data.deadlines.filter((deadline) => !deadline.overdue));
</script>

{#snippet bankAlertRow(alert: PageProps['data']['bankAlerts'][number])}
	<li class="card deadline soon">
		<span class="leaf" aria-hidden="true">
			<span class="month">{monthFormat.format(utc(alert.date)).replace('.', '')}</span>
			<span class="day">{Number(alert.date.slice(8))}</span>
		</span>
		<div class="body">
			<a href={alert.href}><strong>{alert.title}</strong></a>
			<span class="muted small">{alert.detail}</span>
		</div>
		<span class="due">
			<span class={['relative', { overdue: alert.overdue }]}>
				{dueIn(data.today, alert.date, alert.overdue)}
			</span>
			<span class="muted">{formatDate(alert.date)}</span>
		</span>
	</li>
{/snippet}

{#snippet deadlineRow(deadline: PageProps['data']['deadlines'][number])}
	<li class={['card deadline', { soon: soon(deadline.date) }]}>
		<span class="leaf" aria-hidden="true">
			<span class="month">{monthFormat.format(utc(deadline.date)).replace('.', '')}</span>
			<span class="day">{Number(deadline.date.slice(8))}</span>
		</span>
		<div class="body">
			<a href={deadline.href}><strong>{deadline.title}</strong></a>
			{#if deadline.detail}<span class="muted small">{deadline.detail}</span>{/if}
			{#if deadline.note}<span class="small">{deadline.note}</span>{/if}
			{#if data.role !== 'viewer'}
				<details>
					<summary>Erinnerung bearbeiten</summary>
					<form method="POST" action={data.hidden ? '?ausgeblendet&/save' : '?/save'} use:enhance>
						<input type="hidden" name="occurrence" value={deadline.occurrence} />
						<p class="muted small">
							Termin und Sichtbarkeit gelten für alle Zugänge, auch im Kalender und in Hinweisen.
							Die Notiz bleibt hier unter Fristen. Der ursprüngliche Termin am {formatDate(
								deadline.originalDate ?? deadline.date
							)} bleibt bestehen.
						</p>
						<label
							>Später erinnern am (optional)
							<input
								type="date"
								name="remindOn"
								min={addDays(deadline.originalDate ?? deadline.date, 1)}
								defaultValue={deadline.originalDate ? deadline.date : ''}
							/>
						</label>
						<label
							>Notiz (optional)
							<textarea name="note" maxlength="500" rows="2" defaultValue={deadline.note ?? ''}
							></textarea>
						</label>
						<label
							><input type="checkbox" name="hidden" defaultChecked={deadline.hidden ?? false} /> Ausblenden</label
						>
						<button type="submit" class="small">Speichern</button>
					</form>
				</details>
			{/if}
		</div>
		<span class="due">
			<span class={['relative', { overdue: deadline.overdue }]}>
				{dueIn(data.today, deadline.date, deadline.overdue)}
			</span>
			<span class="muted">{formatDate(deadline.date)}</span>
		</span>
	</li>
{/snippet}

<h2 class="visually-hidden">Fristen</h2>

<div class="row range">
	{#if data.hidden}
		<a href="/fristen">Zurück zu den Fristen</a>
	{:else}
		<form method="GET" class="row">
			<label for="deadline-range">Zeitraum</label>
			<div class="row">
				<select id="deadline-range" name="zeitraum">
					<option value="1" selected={data.months === '1'}>1 Monat</option>
					<option value="3" selected={data.months === '3'}>3 Monate</option>
					<option value="12" selected={data.months === '12'}>12 Monate</option>
					<option value="alle" selected={data.months === 'alle'}>Alle</option>
				</select>
				<button class="secondary" type="submit">Anzeigen</button>
			</div>
		</form>
		{#if data.hiddenCount}
			<a href="?ausgeblendet">Ausgeblendet ({data.hiddenCount})</a>
		{/if}
	{/if}
</div>
{#if form && 'message' in form}
	<p role="alert" class="error">{form.message}</p>
{:else if form && 'saved' in form}
	<p role="status">Erinnerung gespeichert.</p>
{/if}
{#if data.deadlines.length === 0 && data.bankAlerts.length === 0}
	<p class="muted">
		{data.hidden ? 'Keine ausgeblendeten Fristen.' : 'Im gewählten Zeitraum steht keine Frist an.'}
	</p>
{:else}
	<ul class="deadlines" aria-label="Fristen">
		{#each overdueBankAlerts as alert (`${alert.reason}:${alert.bankAccountId}`)}
			{@render bankAlertRow(alert)}
		{/each}
		{#each overdueDeadlines as deadline (deadline.occurrence)}
			{@render deadlineRow(deadline)}
		{/each}
		{#each upcomingBankAlerts as alert (`${alert.reason}:${alert.bankAccountId}`)}
			{@render bankAlertRow(alert)}
		{/each}
		{#each upcomingDeadlines as deadline (deadline.occurrence)}
			{@render deadlineRow(deadline)}
		{/each}
	</ul>
{/if}

<style>
	/* Keep the exact date with the relative time, including the overdue status. */
	.due {
		display: grid;
		justify-items: end;
		text-align: right;
		white-space: nowrap;
		line-height: 1.35;
		font-size: var(--text-xs);
		font-variant-numeric: tabular-nums;
	}
	.relative {
		font-size: var(--text-base);
		color: var(--color-muted);
	}
	.relative.overdue {
		font-weight: 600;
		color: var(--color-text);
	}
	.deadlines {
		container: deadlines / inline-size;
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: 0.5rem;
	}
	.range {
		justify-content: space-between;
		margin-bottom: 1rem;
	}
	.range .row {
		gap: 0.5rem 0.75rem;
		font-size: var(--text-sm);
	}
	/* Wrap the label first so the field and its action stay together. */
	.range form .row,
	.range select {
		flex: auto;
	}
	.range select {
		width: auto;
	}
	summary {
		cursor: pointer;
		font-size: var(--text-sm);
		color: var(--color-muted);
	}
	details form {
		display: grid;
		gap: 0.75rem;
		margin-block: 0.5rem;
	}
	details button {
		justify-self: start;
	}
	details label {
		min-width: 0;
	}
	.body {
		overflow-wrap: anywhere;
	}

	.deadline {
		position: relative;
		display: flex;
		align-items: center;
		gap: 1.1rem;
		padding: 0.85rem 1.25rem;
	}
	.deadline:hover {
		border-color: var(--color-text);
	}
	.deadline a {
		text-decoration: none;
	}
	.deadline .body {
		flex: 1;
		min-width: 0;
		display: grid;
		gap: 0.1rem;
	}
	/* The month strip is the only highlighted part of the calendar leaf. */
	.leaf {
		flex-shrink: 0;
		display: grid;
		width: 3.1rem;
		overflow: hidden;
		border: 1px solid var(--color-border);
		border-radius: 8px;
		text-align: center;
		line-height: 1.1;
	}
	.leaf .month {
		padding: 0.2rem 0;
		font-size: var(--text-xs);
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.06em;
		background: var(--color-accent);
		color: var(--color-accent-text);
	}
	.leaf .day {
		padding: 0.3rem 0 0.35rem;
		font-size: var(--text-lg);
		font-weight: 600;
		letter-spacing: -0.04em;
		font-variant-numeric: tabular-nums;
	}
	.soon .month {
		background: var(--color-highlight);
		color: var(--color-highlight-text);
	}
	@container deadlines (inline-size < 42rem) {
		.deadline {
			display: grid;
			grid-template-columns: auto minmax(0, 1fr);
			gap: 0.5rem 1rem;
			align-items: flex-start;
			padding: 0.75rem 1rem;
		}
		.deadline .due {
			grid-column: 2;
			display: flex;
			flex-wrap: wrap;
			gap: 0.1rem 0.5rem;
			white-space: normal;
			text-align: left;
			overflow-wrap: anywhere;
		}
	}
	/* With large text, give the date and title the width of the whole card. */
	@container deadlines (inline-size < 18rem) {
		.leaf {
			display: none;
		}
		.deadline .body,
		.deadline .due {
			grid-column: 1 / -1;
		}
		.soon .relative {
			padding-inline: 0.2em;
			background: var(--color-highlight);
			color: var(--color-highlight-text);
		}
	}
</style>
