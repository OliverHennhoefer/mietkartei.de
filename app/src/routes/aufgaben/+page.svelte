<script lang="ts">
	import CreateButton from '#lib/components/CreateButton.svelte';
	import { enhance } from '$app/forms';
	import { afterNavigate } from '$app/navigation';
	import { page } from '$app/state';
	import Badge from '#lib/components/Badge.svelte';
	import FormDialog from '#lib/components/FormDialog.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import Money from '#lib/components/Money.svelte';
	import PageHeader from '#lib/components/PageHeader.svelte';
	import StatementTasks from './StatementTasks.svelte';
	import TaskFields from '#lib/components/TaskFields.svelte';
	import { dayOf, daysBetween, dueIn, formatDate } from '#lib/dates.ts';
	import { pluralize } from '#lib/format.ts';
	import { linkValue } from '#lib/forms/tasks.ts';
	import { taskCategoryLabels } from '#lib/labels.ts';
	import { needsCalibrationReview, repeatLabel, taskTemplates } from '#lib/task-templates.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	// A refused edit belongs to the edit dialog, everything else to the create dialog.
	const editRefused = $derived(form && 'edit' in form ? form : undefined);
	const errors = $derived(form && 'errors' in form && !editRefused ? form.errors : undefined);
	const values = $derived((!editRefused && form?.values) || data.template || {});
	// After a refused save the typed values win; otherwise the dialog shows the task as stored.
	const editValues = $derived.by(() => {
		const task = data.editing;
		if (editRefused?.values) return editRefused.values;
		if (!task) return {};
		return {
			title: task.title,
			category: task.category,
			dueDate: task.dueDate ?? '',
			repeatMonths: task.repeatMonths ? String(task.repeatMonths) : '',
			link: task.propertyId
				? linkValue('property', task.propertyId)
				: task.leaseId
					? linkValue('lease', task.leaseId)
					: '',
			serviceProviderId: task.serviceProviderId ?? '',
			note: task.note ?? ''
		};
	});

	// ?neu opens the create dialog, and so does a template (?vorlage=), which fills it; it stays
	// open while the server refuses the input.
	const creating = $derived(
		(page.url.searchParams.has('neu') || Boolean(data.template)) && !(form && 'created' in form)
	);
	// Keep the disclosure mounted while a template replaces the fields, then return to the title.
	let templates = $state<HTMLDetailsElement>();
	afterNavigate(({ type }) => {
		if (type !== 'link' || !data.template || !templates?.open) return;
		templates.open = false;
		templates.closest('form')?.querySelector<HTMLInputElement>('input[name="title"]')?.focus();
	});
	// What the dialog created, named above the list once it has closed.
	let created = $state<string>();
	$effect(() => {
		if (creating) created = undefined;
	});
	const createdName = $derived(
		creating ? undefined : (created ?? (form && 'created' in form ? form.created : undefined))
	);
	const weekdayFormat = new Intl.DateTimeFormat('de-DE', {
		weekday: 'long',
		day: 'numeric',
		month: 'long',
		year: 'numeric',
		timeZone: 'UTC'
	});

	const reminderIcons = {
		appointment: 'calendar',
		arrears: 'wallet',
		receipt: 'receipt',
		bank: 'bank',
		bank_import: 'download',
		vacancy: 'building',
		letting: 'key',
		portal: 'gauge'
	} as const;
	const reminderLabels = {
		appointment: 'Terminvergabe',
		arrears: 'Mietkonto',
		receipt: 'Belegeingang',
		bank: 'Bank',
		bank_import: 'Bank',
		vacancy: 'Leerstand',
		letting: 'Neuvermietung',
		portal: 'Mieterportal'
	} as const;
	const utc = (date: string) => new Date(`${date}T00:00:00Z`);

	/** Due within two weeks: marked in neon. */
	const soon = (date: string) => daysBetween(data.today, date) <= 14;

	const preview = $derived(data.upcoming.slice(0, 3));
	const more = $derived(data.upcoming.slice(preview.length));
	const overdue = $derived(more.filter((deadline) => deadline.overdue).length);

	// The setup checklist, in the order the data depends on each other; each step leads to the
	// page that creates what it asks for.
	const steps = $derived(
		data.firstRun
			? [
					{ done: data.firstRun.properties, href: '/objekte/neu', label: 'Objekt anlegen' },
					{
						done: data.firstRun.units,
						href: data.firstRun.firstPropertyId
							? `/objekte/${data.firstRun.firstPropertyId}`
							: '/objekte/neu',
						label: 'Einheit anlegen'
					},
					{ done: data.firstRun.tenants, href: '/mieter/neu', label: 'Mieter anlegen' },
					{
						done: false,
						href: '/vertraege/neu',
						label: 'Mietvertrag mit Miete und Kaution anlegen'
					},
					{
						done: data.firstRun.categories,
						href: '/betriebskosten/kostenarten',
						label: 'Kostenarten und Umlageschlüssel prüfen'
					}
				]
			: []
	);
</script>

<PageHeader title="Aufgaben">
	{#snippet actions()}
		{#if data.role !== 'viewer'}
			<CreateButton href="?neu" label="Aufgabe anlegen" data-sveltekit-reset={false} />
		{/if}
	{/snippet}
</PageHeader>

{#snippet deadlineLink(deadline: PageProps['data']['upcoming'][number], first: boolean)}
	<!-- Let the browser activate :target on delivery links. SvelteKit's pushState leaves it unset. -->
	<a
		class="stat highlight"
		class:overdue={deadline.overdue}
		href={deadline.href}
		data-sveltekit-reload={deadline.kind === 'statement' && Boolean(deadline.leaseId)}
	>
		<span class="kicker"
			>{first ? 'Nächste Frist' : 'Frist'} ·
			<span class="when" class:soon={!deadline.overdue && soon(deadline.date)}
				>{dueIn(data.today, deadline.date, deadline.overdue)}</span
			></span
		>
		<strong>{deadline.title}</strong>
		<span class="label"
			>{[formatDate(deadline.date), deadline.detail].filter(Boolean).join(' · ')}</span
		>
	</a>
{/snippet}

{#if !data.firstRun || data.firstRun.properties || data.upcoming.length}
	<section
		class="stats banner"
		aria-label="Nächste Fristen"
		style:--count={Math.max(preview.length, 1)}
	>
		<p class="stats-kicker">
			<span>{weekdayFormat.format(utc(data.today))}</span>
			<span
				>{data.months === 'alle'
					? ''
					: data.months === '1'
						? '1 Monat · '
						: `${data.months} Monate · `}<a href="/fristen">Alle Fristen</a></span
			>
		</p>
		{#each preview as deadline, index (index)}
			{@render deadlineLink(deadline, index === 0)}
		{:else}
			<p class="stat none muted">Im gewählten Zeitraum steht keine Frist an.</p>
		{/each}
		{#if more.length}
			<details class="more">
				<summary>
					{pluralize(more.length, 'weitere Frist', 'weitere Fristen')}
					{#if overdue}
						· {overdue} überfällig{/if}
					{#if overdue < more.length}
						· bis {formatDate(more[more.length - 1].date)}{/if}
				</summary>
				<div class="dates">
					{#each more as deadline, index (index)}
						{@render deadlineLink(deadline, false)}
					{/each}
				</div>
			</details>
		{/if}
	</section>
{/if}

{#if data.firstRun}
	<section class="card first-run" aria-labelledby="first-run">
		<h2 id="first-run">Erste Schritte</h2>
		<p class="muted">
			{#if !data.firstRun.properties}
				Dein Bestand ist noch leer. So fängst du an{#if data.role === 'owner'}, oder du probierst
					mietkartei erst mit <a href="/einstellungen/konto">Demodaten</a> aus{/if}.
			{/if}
			Hast du die Daten in einer Tabelle, nimmt die
			<a href="/einstellungen/datenuebernahme">Datenübernahme</a> sie dir ab.
		</p>
		<ol class="steps">
			{#each steps as step (step.label)}
				<li class:done={step.done} class:next={step === steps.find((other) => !other.done)}>
					<a href={step.href}>{step.label}</a>
					{#if step.done}<span class="muted">erledigt</span>{/if}
				</li>
			{/each}
		</ol>
		<p class="muted">
			Ab dem ersten Mietvertrag kannst du Zahlungen im <a href="/mietkonto">Mietkonto</a> von Hand
			buchen. Eine Bankverbindung ist optional.
			{#if data.firstRun.offerBankAccount}
				<a href="/bank/konten">Bankverbindung für den Umsatzabgleich anlegen</a>
			{/if}
		</p>
		<p class="muted ai-hint">
			Tipp: Verbinde <a href="/einstellungen/ki-assistenten">Gemini, Claude oder ChatGPT</a> mit mietkartei
			und frag dann einfach nach Rückständen, Fristen oder Abrechnungen.
		</p>
	</section>
{/if}

{#if data.statementTasks}
	<StatementTasks tasks={data.statementTasks} />
{/if}

<h2 id="offene-aufgaben">Offene Aufgaben</h2>
{#if createdName}
	<p role="status" class="muted">„{createdName}“ wurde angelegt.</p>
{/if}
{#if form && 'message' in form}
	<p class="error" role="alert">{form.message}</p>
{/if}
{#if data.open.length === 0 && data.reminders.length === 0}
	<p class="muted">
		{data.upcoming.length ? 'Keine weiteren offenen Aufgaben.' : 'Keine offenen Aufgaben.'}
	</p>
{:else}
	<ul class="tasks" aria-label="Offene Aufgaben">
		{#each data.reminders as reminder (reminder.id)}
			<li class="task reminder">
				<span class="mark" aria-hidden="true"
					><Icon name={reminderIcons[reminder.kind]} size={12} /></span
				>
				<div class="body">
					<div class="title">
						<a href={reminder.href}><strong>{reminder.title}</strong></a>
						<span class="auto muted">{reminderLabels[reminder.kind]}</span>
					</div>
					{#if reminder.detail}<p class="muted small note">{reminder.detail}</p>{/if}
				</div>
				{#if reminder.amount !== undefined}
					<div class="due">
						<span class="relative amount"><Money cents={reminder.amount} /></span>
						<span class="muted">im Mietkonto offen</span>
					</div>
				{/if}
			</li>
		{/each}
		{#each data.open as task (task.id)}
			{@const late = task.dueDate !== null && task.dueDate < data.today}
			<li class="task" class:late>
				<form method="POST" action="?/done" class="check" use:enhance>
					<input type="hidden" name="id" value={task.id} />
					<input type="hidden" name="done" value="true" />
					<label class="inline">
						<input
							type="checkbox"
							onchange={(event) => event.currentTarget.form?.requestSubmit()}
						/>
						<span class="visually-hidden">„{task.title}“ erledigt</span>
					</label>
				</form>
				<div class="body">
					<div class="title">
						<a href="?bearbeiten={task.id}" data-sveltekit-reset="false"
							><strong>{task.title}</strong></a
						>
						{#if task.category !== 'other'}<Badge>{taskCategoryLabels[task.category]}</Badge>{/if}
						{#if task.orderedOn}<Badge tone="info">beauftragt</Badge>{/if}
						{#if task.reportedByTenant}<Badge tone="info" icon={false}>vom Mieter gemeldet</Badge
							>{/if}
						{#if task.repeatMonths}<span class="repeat muted"
								><Icon name="history" size={12} />{repeatLabel(task.repeatMonths)}</span
							>{/if}
					</div>
					{#if task.serviceProvider || task.costs.count > 0}
						<span class="links muted">
							{#if task.serviceProvider}<a
									href="/dienstleister?bearbeiten={task.serviceProvider.id}"
									><Icon name="user" size={13} />{task.serviceProvider.name}</a
								>{#if task.serviceProvider.phone}<a href="tel:{task.serviceProvider.phone}"
										>{task.serviceProvider.phone}</a
									>{/if}{/if}
							{#if task.costs.count > 0}<span>Kosten <Money cents={task.costs.total} /></span>{/if}
						</span>
					{/if}
					{#if task.property || task.lease}
						<span class="links muted">
							{#if task.equipmentId && task.property}
								<a href="/objekte/{task.property.id}/wartung#geraet-{task.equipmentId}"
									>Wartung & Nachweise</a
								>
							{/if}
							{#if task.property}<a href="/objekte/{task.property.id}"
									><Icon name="building" size={13} />{task.property.name}</a
								>{/if}
							{#if task.lease}<a href="/vertraege/{task.lease.id}"
									><Icon name="file" size={13} />{task.lease.label}</a
								>{/if}
						</span>
					{/if}
					{#if needsCalibrationReview(task)}
						<p class="small note">
							Die Notiz entspricht einer früheren Vorlage. Heute gelten in der Regel 6 Jahre.
							<a href="?bearbeiten={task.id}" data-sveltekit-reset="false"
								>Eichfrist und Wiederholung prüfen</a
							>
						</p>
					{:else if task.note}
						<p class="muted small note">{task.note}</p>
					{/if}
				</div>
				{#if task.dueDate}
					<div class="due" class:soon={!late && soon(task.dueDate)}>
						<span class="relative">{dueIn(data.today, task.dueDate)}</span>
						<span class="muted">bis {formatDate(task.dueDate)}</span>
					</div>
				{/if}
			</li>
		{/each}
	</ul>
{/if}

{#if data.done.length > 0}
	<details class="done">
		<summary
			>{data.done.length === 1
				? 'Eine erledigte Aufgabe'
				: `${data.done.length} erledigte Aufgaben`}</summary
		>
		<ul class="list" aria-label="Erledigte Aufgaben">
			{#each data.done as task (task.id)}
				<li class="card task">
					<div class="body">
						<a href="?bearbeiten={task.id}" data-sveltekit-reset="false"><s>{task.title}</s></a>
						<span class="muted">
							{#if task.doneAt}· erledigt am {formatDate(dayOf(task.doneAt))}{/if}
							{#if task.property}· {task.property.name}{/if}
							{#if task.equipmentId && task.property}
								· <a href="/objekte/{task.property.id}/wartung#geraet-{task.equipmentId}"
									>Wartung & Nachweise</a
								>
							{/if}
							{#if task.lease}· {task.lease.label}{/if}
							{#if task.serviceProvider}· {task.serviceProvider.name}{/if}
							{#if task.costs.count > 0}· Kosten <Money cents={task.costs.total} />{/if}
						</span>
					</div>
					<form method="POST" action="?/done" use:enhance>
						<input type="hidden" name="id" value={task.id} />
						<input type="hidden" name="done" value="false" />
						<button type="submit" class="secondary small">wieder öffnen</button>
					</form>
				</li>
			{/each}
		</ul>
	</details>
{/if}

{#if creating}
	<FormDialog
		title="Aufgabe anlegen"
		action="?/create"
		submitLabel="Aufgabe anlegen"
		close="/aufgaben"
		onsaved={(saved) => (created = String(saved?.created ?? ''))}
	>
		<TaskFields
			{values}
			{errors}
			templateKey={data.template?.key}
			properties={data.properties}
			leases={data.leases}
			serviceProviders={data.serviceProviders}
		/>
		<details bind:this={templates} class="templates form-wide">
			<summary
				>Vorlage verwenden{#if data.template}
					· {data.template.title}{/if}</summary
			>
			<ul>
				{#each taskTemplates as template (template.key)}
					<li>
						<a
							href="?neu&vorlage={template.key}"
							data-sveltekit-reset="false"
							data-sveltekit-replacestate
							aria-current={data.template?.key === template.key ? 'true' : undefined}
							>{template.title}</a
						>
					</li>
				{/each}
			</ul>
		</details>
	</FormDialog>
{/if}

{#if data.editing}
	{#key data.editing.id}
		<FormDialog
			title="Aufgabe bearbeiten"
			action="?/update"
			deleteAction="?/delete"
			deleteMessage="Aufgabe „{data.editing.title}“ wirklich löschen?"
			close="/aufgaben"
			error={form && 'message' in form ? form.message : undefined}
		>
			<input type="hidden" name="id" value={data.editing.id} />
			{#if data.editing.equipmentId && data.editing.propertyId}
				<a
					class="form-wide"
					href="/objekte/{data.editing.propertyId}/wartung#geraet-{data.editing.equipmentId}"
					>Zum Gerät, Auftrag und Prüfprotokoll</a
				>
			{:else if data.editing.orderedOn || data.editing.performedOn || data.editing.report}
				<div class="form-wide">
					<strong>Auftrag & Prüfprotokoll</strong>
					{#if data.editing.orderedOn}<div>
							Beauftragt am {formatDate(data.editing.orderedOn)}
						</div>{/if}
					{#if data.editing.performedOn}<div>
							Ausgeführt am {formatDate(data.editing.performedOn)}
						</div>{/if}
					{#if data.editing.report}<p class="note">{data.editing.report}</p>{/if}
				</div>
			{/if}
			<TaskFields
				values={editValues}
				errors={editRefused?.errors}
				legacyCalibration={needsCalibrationReview(data.editing)}
				properties={data.properties}
				leases={data.leases}
				serviceProviders={data.serviceProviders}
			/>
			{#if data.editingExpenses}
				{@const costs = [...data.editingExpenses.linked, ...data.editingExpenses.candidates]}
				<input type="hidden" name="expenses" value="1" />
				<fieldset class="costs form-wide">
					<legend>Kosten</legend>
					{#if costs.length === 0}
						<p class="muted small">
							Es gibt keine Ausgaben für Instandhaltung aus den letzten drei Jahren, die noch keiner
							Aufgabe zugeordnet sind. Erfasse die Rechnung unter
							<a href="/auswertung/ausgaben">Ausgaben</a> oder ordne sie unter
							<a href="/bank">Bank</a> zu.
						</p>
					{:else}
						<p class="muted small">
							Die Ausgaben, die diese Aufgabe bezahlt haben; zur Wahl stehen Ausgaben für
							Instandhaltung der letzten drei Jahre{data.editing.property || data.editing.lease
								? ' für dasselbe Objekt'
								: ''}.
						</p>
						{#each costs as expense (expense.id)}
							<label class="inline cost">
								<input
									type="checkbox"
									name="expenseId"
									value={expense.id}
									checked={data.editingExpenses.linked.some((row) => row.id === expense.id)}
								/>
								<span>
									{formatDate(expense.date)} · {expense.description}
									<span class="muted small"
										>{expense.scopeLabel}{expense.fromBank ? ' · Bank' : ''}</span
									>
								</span>
								<Money cents={expense.amount} />
							</label>
						{/each}
					{/if}
				</fieldset>
			{/if}
		</FormDialog>
	{/key}
{/if}

<style>
	.costs {
		display: grid;
		gap: 0.4rem;
		margin: 0;
		min-width: 0;
	}
	.cost {
		display: grid;
		grid-template-columns: auto 1fr auto;
		align-items: baseline;
		gap: 0.5rem;
	}
	.cost .small {
		display: block;
	}
	.first-run {
		margin-bottom: 1.5rem;
	}
	.first-run h2 {
		margin-top: 0;
	}
	.steps {
		margin: 0;
		padding-left: 1.5rem;
		display: grid;
		gap: 0.5rem;
	}
	/* The next open step sits on the neon block of the logo; the others are plain links. */
	.steps li.next a {
		padding: 0 0.2em;
		background: var(--color-highlight);
		color: var(--color-highlight-text);
		text-decoration-color: currentColor;
		-webkit-box-decoration-break: clone;
		box-decoration-break: clone;
	}
	.steps .done a {
		text-decoration: line-through;
	}
	.ai-hint {
		margin: 1rem 0 0;
	}
	/* The open tasks form one block, a late one marked by a red edge. */
	.tasks {
		list-style: none;
		margin: 0;
		padding: 0;
		overflow: hidden;
		border: 1px solid var(--color-border);
		border-radius: var(--radius);
		background: var(--color-surface);
		box-shadow: var(--shadow);
	}
	.task {
		display: flex;
		align-items: flex-start;
		gap: 0.5rem 1.25rem;
		padding: 1.25rem 1.5rem;
		border-left: 3px solid transparent;
	}
	.task + .task {
		border-top: 1px solid var(--color-border);
	}
	.task.late {
		border-left-color: var(--color-danger);
	}
	.task .body {
		flex: 1;
		min-width: 0;
		display: grid;
		gap: 0.3rem;
	}
	.task a {
		text-decoration: none;
	}
	.task a:hover {
		text-decoration: underline;
	}
	.title {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.4rem 0.6rem;
	}
	.repeat,
	.links a {
		display: inline-flex;
		align-items: center;
		gap: 0.3rem;
	}
	.repeat {
		font-size: var(--text-xs);
	}
	.links {
		display: flex;
		flex-wrap: wrap;
		gap: 0.2rem 1rem;
		font-size: var(--text-sm);
	}
	.note {
		margin: 0;
		white-space: pre-line;
	}
	/* An automatic reminder: an icon where a task has its checkbox, done where it links to. */
	.reminder .mark {
		flex-shrink: 0;
		display: grid;
		place-items: center;
		width: 1.15rem;
		height: 1.15rem;
		margin-top: 0.05rem;
		border-radius: 50%;
		background: var(--color-highlight);
		color: var(--color-highlight-text);
	}
	.auto {
		font-size: var(--text-xs);
		text-transform: uppercase;
		letter-spacing: 0.06em;
	}
	.amount {
		color: var(--color-danger);
	}
	/* The banner: today's date with the link to all deadlines, then the next ones; only when each
	   is due is marked in neon, as in the list below. */
	.banner,
	.dates {
		display: grid;
		grid-template-columns: repeat(var(--count), minmax(0, 1fr));
	}
	.more {
		grid-column: 1 / -1;
	}
	.more summary {
		padding: 0.5rem 1.75rem 1rem;
		cursor: pointer;
		font-size: var(--text-sm);
	}
	@media (max-width: 40rem) {
		.banner,
		.dates {
			grid-template-columns: minmax(0, 1fr);
		}
	}
	.banner .stats-kicker {
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		gap: 1rem;
	}
	.banner .stats-kicker a {
		color: inherit;
		text-transform: none;
		letter-spacing: normal;
	}
	.banner .stats-kicker a:hover {
		color: var(--color-text);
	}
	.stat.highlight .kicker {
		color: var(--color-muted);
		font-size: var(--text-xs);
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.06em;
	}
	.stat.highlight strong {
		font-size: var(--text-lg);
		line-height: 1.3;
	}
	/* Neon only within two weeks, as in the list below and under Fristen. */
	.stat.highlight .when.soon {
		padding: 0 0.35em;
		background: var(--color-highlight);
		color: var(--color-highlight-text);
	}
	.stat.highlight.overdue .when {
		padding: 0;
		background: none;
		color: var(--color-danger);
	}
	.stat.none {
		margin: 0;
		font-size: var(--text-sm);
	}
	.stat.highlight {
		overflow-wrap: anywhere;
	}
	.check label {
		padding-top: 0.2rem;
	}
	/* When it is due: relative and in neon within two weeks, red once overdue, the date below. */
	.due {
		display: grid;
		justify-items: end;
		text-align: right;
		white-space: nowrap;
		line-height: 1.35;
		font-size: var(--text-xs);
		font-variant-numeric: tabular-nums;
	}
	.due .relative {
		font-size: var(--text-base);
		font-weight: 600;
	}
	.due.soon .relative {
		padding: 0 0.35em;
		background: var(--color-highlight);
		color: var(--color-highlight-text);
	}
	.late .due .relative {
		color: var(--color-danger);
	}
	@media (max-width: 40rem) {
		.task {
			flex-wrap: wrap;
			padding: 1rem;
		}
		.steps li.next a {
			display: inline-block;
			max-width: 100%;
		}
		.task .body {
			flex-basis: calc(100% - 2.5rem);
		}
		.task .due {
			justify-items: start;
			margin-left: 2rem;
			text-align: left;
		}
	}
	.done {
		margin-top: 1rem;
	}
	.done summary,
	.templates summary {
		cursor: pointer;
		color: var(--color-muted);
		margin-bottom: 0.5rem;
	}
	.templates ul {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	.templates [aria-current] {
		font-weight: 600;
	}
</style>
