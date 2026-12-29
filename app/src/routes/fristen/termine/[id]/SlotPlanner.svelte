<script lang="ts">
	import { onMount, tick } from 'svelte';
	import FormDialog from '#lib/components/FormDialog.svelte';
	import Field from '#lib/components/Field.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import { formatDate, monthOf, today } from '#lib/dates.ts';
	import { dayLabel, type TimeSlot } from '#lib/domain/appointments.ts';
	import {
		asWindow,
		clock,
		durationError,
		interval,
		maxPlanSlots,
		occupiedByDay,
		previewDay,
		step,
		type TimeWindow
	} from '#lib/domain/appointment-plan.ts';
	import { pluralize } from '#lib/format.ts';
	import SlotCalendar from './SlotCalendar.svelte';
	import TimeWindows from './TimeWindows.svelte';
	import DayTimeline from './DayTimeline.svelte';

	let {
		close,
		slots,
		refused,
		onsaved
	}: {
		close: string;
		slots: TimeSlot[];
		refused?: { errors: Partial<Record<string, string>>; values: Record<string, string> };
		onsaved: (data: Record<string, unknown> | undefined) => void;
	} = $props();

	type Draft = {
		dates: string[];
		common: TimeWindow[];
		individual: Record<string, TimeWindow[]>;
		minutes: number;
		capacity: number;
	};
	type Confirmation = { action: 'remove' | 'link' | 'all'; date: string; inRow: boolean };
	let enhanced = $state(false);
	onMount(() => {
		enhanced = true;
	});
	let draft = $state.raw<Draft>({
		dates: [],
		common: [{ from: '09:00', to: '12:00' }],
		individual: {},
		minutes: 15,
		capacity: 1
	});
	let history = $state.raw<{ draft: Draft; active: string; group?: object }[]>([]);
	let active = $state('');
	let month = $state(monthOf(today()));
	let request = $state<Confirmation>();
	let drag = $state.raw<{ date: string; ranges: TimeWindow[] }>();
	let details = $state(false);
	let editor = $state<HTMLElement>();
	let cancelChange = $state<HTMLButtonElement>();
	const linked = $derived(draft.dates.filter((date) => !draft.individual[date]));
	const own = $derived(!!draft.individual[active]);
	const busy = $derived(occupiedByDay(slots));
	const lengthError = $derived(durationError(draft.minutes));
	const capacityError = $derived(
		!Number.isInteger(draft.capacity) || draft.capacity < 1 || draft.capacity > 50
	);
	const dayFormat = new Intl.DateTimeFormat('de-DE', {
		timeZone: 'UTC',
		weekday: 'long',
		month: 'long',
		day: 'numeric'
	});
	const full = (date: string) => dayFormat.format(new Date(date));
	const dateList = new Intl.ListFormat('de-DE');
	const affected = $derived.by(() => {
		if (!active) return 'Diese Zeiten werden für neue Tage übernommen.';
		if (own) return 'Geschützt vor Änderungen an den anderen Tagen.';
		if (linked.length === 1) return 'Weitere Tage übernehmen diese Zeiten.';
		if (linked.length > 6) return `Du bearbeitest ${linked.length} verknüpfte Tage gemeinsam.`;
		const sameMonth = linked.every((date) => monthOf(date) === monthOf(active));
		return (
			'Änderungen gelten am ' +
			(sameMonth
				? dateList.format(linked.map((d) => Number(d.slice(-2)) + '.')) +
					' ' +
					full(active).split(' ').at(-1)
				: dateList.format(linked.map(formatDate))) +
			'.'
		);
	});
	const rows = $derived(
		draft.dates.map((date) => {
			const editing =
				!!drag && (date === drag.date || (!draft.individual[date] && !draft.individual[drag.date]));
			const ranges = editing ? drag!.ranges : windows(date);
			return { date, editing, ranges, ...previewDay(ranges, draft.minutes, busy.get(date)) };
		})
	);
	const count = $derived(rows.reduce((sum, row) => sum + row.slots.length, 0));
	const rest = $derived(rows.reduce((sum, row) => sum + row.rest, 0));
	const skipped = $derived(rows.reduce((sum, row) => sum + row.skipped, 0));
	const total = $derived(count * draft.minutes);
	const tooMany = $derived(count + skipped > maxPlanSlots);
	const disabled = $derived(
		!count || tooMany || capacityError || rows.some((row) => row.error) || !!request || !!drag
	);
	const days = (n: number) => pluralize(n, 'Tag', 'Tage');
	const appointments = (n: number) => pluralize(n, 'Termin', 'Termine');
	const formError = $derived(refused ? Object.values(refused.errors).join(' ') : undefined);

	function windows(date: string) {
		return draft.individual[date] ?? draft.common;
	}
	function resetTransient() {
		request = undefined;
		drag = undefined;
	}
	function update(patch: Partial<Draft>, group?: object) {
		resetTransient();
		if (!group || history.at(-1)?.group !== group)
			history = [...history.slice(-29), { draft, active, group }];
		draft = { ...draft, ...patch };
	}
	function undo() {
		const previous = history.at(-1);
		if (!previous) return;
		resetTransient();
		history = history.slice(0, -1);
		draft = previous.draft;
		activate(previous.active);
	}
	function activate(date: string) {
		active = date;
		if (date) month = monthOf(date);
		request = undefined;
	}
	function selectDay(date: string) {
		if (!draft.dates.includes(date)) {
			const common = active && !linked.length ? windows(active) : draft.common;
			update({ dates: [...draft.dates, date].sort(), common });
		}
		activate(date);
	}
	async function edit(date: string, index = 0) {
		activate(date);
		await tick();
		editor
			?.querySelector<HTMLInputElement>('#time-' + index + '-from')
			?.focus({ preventScroll: true });
		editor?.scrollIntoView({ block: 'nearest' });
	}
	function write(date: string, ranges: TimeWindow[], group?: object) {
		if (draft.individual[date])
			update({ individual: { ...draft.individual, [date]: ranges } }, group);
		else update({ common: ranges }, group);
		activate(date);
	}
	function lock(date: string) {
		if (draft.individual[date]) return;
		update({ individual: { ...draft.individual, [date]: draft.common } });
		activate(date);
	}
	async function ask(action: Confirmation['action'], date: string, inRow = false) {
		request = { action, date, inRow };
		await tick();
		cancelChange?.focus();
	}
	function link(date: string, inRow = false) {
		if (!draft.individual[date]) return;
		if (linked.length && JSON.stringify(windows(date)) !== JSON.stringify(draft.common))
			ask('link', date, inRow);
		else confirmChange('link', date);
	}
	function confirmChange(action: Confirmation['action'], date: string) {
		const individual = { ...draft.individual };
		delete individual[date];
		if (action === 'remove') {
			const i = draft.dates.indexOf(date);
			const dates = draft.dates.filter((d) => d !== date);
			update({ dates, individual });
			if (active === date) activate(dates[i] ?? dates.at(-1) ?? '');
		} else if (action === 'all') {
			update({ common: windows(date), individual: {} });
		} else {
			update({ common: linked.length ? draft.common : windows(date), individual });
			activate(date);
		}
	}
	function adjust(field: 'minutes' | 'capacity', direction: number) {
		const size = field === 'minutes' ? step : 1;
		const max = field === 'minutes' ? 1440 : 50;
		const value = (draft[field] || 0) / size;
		const next = (direction > 0 ? Math.floor(value) + 1 : Math.ceil(value) - 1) * size;
		update({ [field]: Math.min(max, Math.max(size, next)) });
	}
	let typing = {};
</script>

<svelte:window
	onkeydown={(e) => {
		if (e.key === 'Escape' && request) {
			e.preventDefault();
			request = undefined;
		}
		if (
			(e.metaKey || e.ctrlKey) &&
			e.key.toLowerCase() === 'z' &&
			!(e.target instanceof HTMLInputElement)
		) {
			e.preventDefault();
			undo();
		}
	}}
/>

{#snippet confirmation({ date, action }: Confirmation)}
	{const ranges = $derived(action === 'all' ? windows(date) : draft.common)}
	<div class="confirmation" role="group" aria-label="Änderung bestätigen">
		<div>
			{#if action === 'remove'}
				<strong>Den {formatDate(date)} aus der Planung entfernen?</strong>
				<p>
					{draft.dates.length > 1
						? 'Die anderen Tage behalten ihre Zeiten.'
						: 'Bereits angelegte Termine bleiben erhalten.'}
				</p>
			{:else}
				<strong
					>{action === 'all'
						? 'Alle ' + days(draft.dates.length) + ' verknüpfen?'
						: 'Den ' + formatDate(date) + ' mit der Gruppe verknüpfen?'}</strong
				>
				<p>Zeiten übernehmen · {ranges.map((r) => r.from + '–' + r.to).join(', ')} Uhr</p>
			{/if}
		</div>
		<div class="buttons">
			<button class="small" type="button" onclick={() => confirmChange(action, date)}
				>{action === 'remove'
					? 'Entfernen'
					: action === 'all'
						? 'Alle verknüpfen'
						: 'Zeiten übernehmen'}</button
			>
			<button
				bind:this={cancelChange}
				class="secondary small"
				type="button"
				onclick={() => (request = undefined)}>Abbrechen</button
			>
		</div>
	</div>
{/snippet}

{#snippet controls(date: string)}
	{const single = $derived(!!draft.individual[date])}
	<div class="buttons controls">
		<button
			class={['binding', { single }]}
			type="button"
			aria-label="{formatDate(date)} {single
				? 'mit der Gruppe verknüpfen'
				: 'von der Gruppe lösen'}"
			onclick={() => (single ? link(date, true) : lock(date))}
		>
			<Icon name={single ? 'lock' : 'link'} size={16} />
			<span>{single ? 'Einzeln' : 'Verknüpft'}</span>
		</button>
		<button
			class="remove"
			type="button"
			title="Aus der Planung entfernen"
			aria-label="{formatDate(date)} aus der Planung entfernen"
			onclick={() => ask('remove', date, true)}><Icon name="close" /></button
		>
	</div>
{/snippet}

<FormDialog
	title="Zeitfenster anlegen"
	action="?/addSlots"
	{close}
	{onsaved}
	error={formError}
	wide={enhanced}
	submitDisabled={enhanced && disabled}
	submitLabel={enhanced && count ? appointments(count) + ' anlegen' : 'Termine anlegen'}
>
	{#snippet headerActions()}
		{#if enhanced}
			<button
				type="button"
				class="back"
				aria-label="Rückgängig"
				disabled={!history.length}
				onclick={undo}
			>
				<Icon name="undo" size={16} /><span>Rückgängig</span>
			</button>
		{/if}
	{/snippet}
	{#snippet summary()}
		{#if enhanced}
			<div class="summary" role="status">
				<span><Icon name="calendar" size={16} />{days(draft.dates.length)}</span>
				{#if total}<span
						><Icon name="clock" size={16} />{Math.floor(total / 60)
							? Math.floor(total / 60) + ' Std.'
							: ''}
						{total % 60 ? (total % 60) + ' Min.' : ''}</span
					>{/if}
				{#if draft.capacity > 1 && count}<span
						><Icon name="people" size={16} />{count * draft.capacity} Plätze</span
					>{/if}
			</div>
		{/if}
	{/snippet}
	<input type="hidden" name="plan" value="1" />
	{#if !enhanced}
		<Field label="Tag"
			><input
				type="date"
				name="date"
				min={today()}
				value={refused?.values.date ?? ''}
				required
			/></Field
		>
		<Field label="Von"><input name="from" value={refused?.values.from ?? '09:00'} required /></Field
		>
		<Field label="Bis"><input name="to" value={refused?.values.to ?? '12:00'} required /></Field>
		<Field label="Minuten je Termin"
			><input
				type="number"
				name="minutes"
				value={refused?.values.minutes ?? 15}
				min="5"
				max="1440"
				step="5"
				required
			/></Field
		>
		<Field label="Plätze je Termin"
			><input
				type="number"
				name="capacity"
				value={refused?.values.capacity ?? 1}
				min="1"
				max="50"
				required
			/></Field
		>
	{:else}
		<div class="form-wide planner">
			<div class="top">
				<SlotCalendar
					bind:month
					{active}
					dates={draft.dates}
					individual={Object.keys(draft.individual)}
					occupied={busy}
					select={selectDay}
				/>
				<section class="editor" bind:this={editor}>
					<h3>{active ? full(active) : 'Zeiten festlegen'}</h3>
					{#if request && !request.inRow}{@render confirmation(request)}{/if}
					{#if active}
						<div class="toggle scope" role="group" aria-label="Welche Tage werden geändert?">
							<button type="button" aria-pressed={!own} onclick={() => link(active)}
								><Icon name="link" size={16} />{own
									? 'Verknüpfen'
									: 'Verknüpft (' + linked.length + ')'}</button
							>
							<button type="button" aria-pressed={own} onclick={() => lock(active)}
								><Icon name="lock" size={15} />Nur dieser Tag</button
							>
						</div>
					{/if}
					<p class="scope-label" aria-live="polite">{affected}</p>
					{#key active}
						<TimeWindows
							ranges={windows(active)}
							minutes={draft.minutes}
							change={(ranges, group) => write(active, ranges, group)}
						>
							{#if active && draft.dates.length > 1 && linked.length < draft.dates.length}
								<button type="button" class="all" onclick={() => ask('all', active)}
									>Alle verknüpfen</button
								>
							{/if}
						</TimeWindows>
					{/key}
					{#if !lengthError && rows.find((r) => r.date === active)?.error}
						<p class="error" role="alert">{rows.find((r) => r.date === active)?.error}</p>
					{/if}
				</section>
			</div>
			<div class="settings">
				<div class="setting-label">
					<strong
						>{draft.dates.length > 1
							? 'Für alle ' + days(draft.dates.length)
							: 'Für jeden Termin'}</strong
					>
					<p>In 5er-Schritten · bis 24 Std.</p>
				</div>
				<div class="setting">
					<label for="minutes">Dauer je Termin</label>
					<div class="number">
						<input
							id="minutes"
							name="minutes"
							type="number"
							min="5"
							max="1440"
							step="5"
							required
							inputmode="numeric"
							value={draft.minutes}
							aria-invalid={!!lengthError}
							onfocus={(e) => {
								typing = {};
								e.currentTarget.select();
							}}
							oninput={(e) => update({ minutes: e.currentTarget.valueAsNumber }, typing)}
						/>
						<span>Min.</span>
						<div class="arrows">
							{#each [1, -1] as dir (dir)}
								<button
									type="button"
									disabled={dir === 1 ? draft.minutes >= 1440 : draft.minutes <= 5}
									aria-label="5 Minuten {dir === 1 ? 'länger' : 'kürzer'}"
									onclick={() => adjust('minutes', dir)}
									><Icon name="chevron-right" size={15} /></button
								>
							{/each}
						</div>
					</div>
				</div>
				<div class="setting">
					<label for="capacity">Plätze je Termin</label>
					<div class="number capacity">
						<button
							type="button"
							aria-label="Einen Platz weniger"
							disabled={draft.capacity <= 1}
							onclick={() => adjust('capacity', -1)}><Icon name="minus" /></button
						>
						<input
							id="capacity"
							name="capacity"
							type="number"
							min="1"
							max="50"
							required
							inputmode="numeric"
							value={draft.capacity}
							aria-invalid={capacityError}
							onfocus={(e) => {
								typing = {};
								e.currentTarget.select();
							}}
							oninput={(e) => update({ capacity: e.currentTarget.valueAsNumber }, typing)}
						/>
						<button
							type="button"
							aria-label="Einen Platz mehr"
							disabled={draft.capacity >= 50}
							onclick={() => adjust('capacity', 1)}><Icon name="plus" /></button
						>
					</div>
				</div>
			</div>
			{#if lengthError || capacityError || tooMany}<p class="error" role="alert">
					{lengthError ||
						(capacityError
							? 'Wähle 1 bis 50 Plätze.'
							: 'Lege höchstens 1.000 Termine auf einmal an.')}
				</p>{/if}
			<div class="tools">
				<h3>Vorschau</h3>
				<div class="toggle" role="group" aria-label="Ansicht">
					<button type="button" aria-pressed={!details} onclick={() => (details = false)}
						><Icon name="bars" size={15} />Übersicht</button
					>
					<button type="button" aria-pressed={details} onclick={() => (details = true)}
						><Icon name="list" size={15} />Einzeltermine</button
					>
				</div>
			</div>
			{#if !rows.length}
				<p class="empty">Wähle einen oder mehrere Tage im Kalender aus.</p>
			{:else if !details}
				<p class="help">
					<Icon name="move-horizontal" size={16} />Balken verschieben · Enden anpassen · Im freien
					Bereich einen Zeitraum aufziehen
				</p>
				<div class="line axis" aria-hidden="true">
					<span>Tag</span>
					<div class="scale">
						{#each [0, 3, 6, 9, 12, 15, 18, 21, 24] as h (h)}<span style:left={(h * 100) / 24 + '%'}
								>{String(h).padStart(2, '0')}</span
							>{/each}
					</div>
					<span>Uhrzeit</span><span>Termine</span><span>Bearbeitung</span>
				</div>
			{/if}
			{#each rows as row (row.date)}
				{const date = $derived(row.date)}
				{const scope = $derived(
					draft.individual[date] ? 'Nur ' + formatDate(date).slice(0, 6) : days(linked.length)
				)}
				{const question = $derived(request?.inRow && request.date === date)}
				{#each windows(date) as value, k (k)}
					<input type="hidden" name="date" value={date} /><input
						type="hidden"
						name="from"
						value={value.from}
					/><input type="hidden" name="to" value={value.to} />
				{/each}
				{#if question && request?.action === 'remove'}
					{@render confirmation(request)}
				{:else}
					<div
						class={['line', { details, current: date === active && !drag, affected: row.editing }]}
					>
						<button
							type="button"
							class="day"
							aria-label="Zeiten für {formatDate(date)} bearbeiten"
							onclick={() => edit(date)}
						>
							{dayLabel(date).slice(0, -4)}
							<small>{draft.individual[date] ? 'Einzeln' : 'Verknüpft'}</small>
						</button>
						{#if !details}
							<DayTimeline
								date={formatDate(date)}
								ranges={row.ranges}
								minutes={draft.minutes}
								{scope}
								disabled={!!row.error}
								preview={(ranges) => (drag = ranges ? { date, ranges } : undefined)}
								commit={(ranges) => write(date, ranges)}
								select={(i) => edit(date, i)}
							/>
							<div class="times">
								{#each row.ranges as range, j (j)}
									{const span = $derived(interval(range))}
									{#if span.end > span.start}
										{const value = $derived(asWindow(span))}
										<span>{value.from}–{value.to}</span>
									{/if}
								{/each}
								{#if row.rest}<small>{row.rest} Min. Rest</small>{/if}
							</div>
						{/if}
						<span class="count"
							>{row.error ? '–' : row.slots.length}<span
								>{row.slots.length === 1 ? ' Termin' : ' Termine'}</span
							></span
						>
						{@render controls(date)}
					</div>
					{#if question && request}{@render confirmation(request)}{/if}
					{#if !lengthError && row.error && date !== active}<p class="error">{row.error}</p>{/if}
					{#if details && row.slots.length}
						<ul aria-label="Einzeltermine am {formatDate(date)}">
							{#each row.slots as slot (slot.start)}
								<li>
									{clock(slot.start)}–{clock(slot.end)}<small
										>{pluralize(draft.capacity, 'Platz', 'Plätze')}</small
									>
								</li>
							{/each}
						</ul>
					{/if}
				{/if}
			{/each}
			{#if skipped}<p class="note">
					{appointments(skipped)}
					{skipped === 1
						? 'überschneidet sich mit vorhandenen Terminen und wird'
						: 'überschneiden sich mit vorhandenen Terminen und werden'} übersprungen.
				</p>{/if}
			{#if rest}<p class="note">
					{rest} Min. bleiben übrig. Es werden nur vollständige Termine angelegt.
				</p>{/if}
		</div>
	{/if}
</FormDialog>

<style>
	.planner {
		container: planner / inline-size;
		--panel: color-mix(in srgb, var(--color-background), var(--color-text) 4%);
		--line: color-mix(in srgb, var(--color-text) 9%, var(--color-border));
		--control: var(--touch-target, 2.4rem);
		--binding: 7.7rem;
		font-size: var(--text-sm);
		font-variant-numeric: tabular-nums;
		min-width: 0;
	}
	.planner :global(:where(button:not(.small))),
	.back {
		align-self: center;
		background: transparent;
		border: 0;
		padding: 0;
		min-height: var(--control, 2.4rem);
		min-width: 0;
		color: inherit;
		gap: 0.4rem;
	}
	.back {
		font-size: var(--text-xs);
		color: var(--color-muted);
		min-width: var(--touch-target, auto);
		min-height: var(--touch-target, 2.4rem);
	}
	.back:not(:disabled):hover,
	.all:hover,
	.day:hover {
		text-decoration: underline;
		text-underline-offset: 3px;
	}
	.top {
		display: grid;
		grid-template-columns: 1fr 1.06fr;
		gap: 2rem;
		padding-bottom: 1.2rem;
	}
	.editor {
		min-width: 0;
		border-left: 1px solid var(--color-border);
		padding-left: 2rem;
		container: editor / inline-size;
	}
	h3 {
		display: flex;
		align-items: center;
		margin: 0;
		font-size: var(--text-lg);
		letter-spacing: -0.03em;
		min-height: var(--touch-target, 2.5rem);
	}
	.toggle,
	.tools,
	.setting,
	.summary,
	.summary span,
	.buttons,
	.number,
	.confirmation,
	.help {
		display: flex;
		align-items: center;
	}
	.toggle {
		background: var(--color-hover);
		border-radius: 9px;
		padding: 3px;
		gap: 2px;
	}
	.toggle button {
		font-size: var(--text-xs);
		padding: 0.4rem 0.8rem;
		min-height: var(--touch-target, 2.2rem);
		border-radius: 7px;
		color: var(--color-muted);
	}
	.toggle button[aria-pressed='true'] {
		color: var(--color-text);
		background: var(--color-surface);
		box-shadow: 0 1px 4px rgb(0 0 0 / 10%);
	}
	.scope {
		margin-top: 0.7rem;
	}
	.scope button {
		flex: 1;
		padding: 0.55rem 0.15rem;
		font-size: var(--text-sm);
	}
	.planner p,
	small {
		font-size: var(--text-xs);
		color: var(--color-muted);
		margin: 0;
	}
	.planner .scope-label {
		margin: 0.55rem 0 1rem;
	}
	.planner .all {
		margin-left: auto;
		font-size: var(--text-xs);
		color: var(--color-muted);
		text-decoration: underline;
		text-underline-offset: 3px;
	}
	.planner .error {
		color: var(--color-danger);
		margin-top: 0.5rem;
		clear: both;
	}
	.settings {
		display: grid;
		grid-template-columns: 1fr auto auto;
		gap: 0.8rem 1.6rem;
		align-items: center;
		margin-inline: -1.5rem;
		padding: 1.1rem 1.5rem;
		background: var(--panel);
		border-block: 1px solid var(--color-border);
	}
	strong {
		font-weight: 550;
	}
	.setting-label strong {
		font-size: var(--text-base);
	}
	.setting {
		gap: 0.8rem;
		font-weight: 500;
		min-width: 0;
	}
	.number {
		border: 1px solid var(--line);
		border-radius: 8px;
		box-shadow: var(--shadow-field);
		background: var(--color-field);
		width: 10.8rem;
		min-width: 0;
	}
	.number input {
		flex: 1;
		width: 0;
		appearance: textfield;
		box-shadow: none;
		border: 0;
		padding: 0.6rem 0 0.6rem 0.8rem;
		min-height: var(--touch-target, 3rem);
		font-size: var(--text-base);
		font-weight: 500;
	}
	.number input::-webkit-inner-spin-button {
		appearance: none;
	}
	.number span {
		white-space: nowrap;
		color: var(--color-muted);
		font-weight: 400;
		padding-right: 0.7rem;
	}
	.number button {
		width: var(--touch-target, 2.6rem);
		flex: none;
	}
	.number button:not(:disabled):hover,
	.remove:hover {
		background: var(--color-hover);
	}
	.capacity {
		width: 9rem;
	}
	.capacity input {
		padding: 0;
		text-align: center;
	}
	.arrows {
		border-left: 1px solid var(--color-border);
	}
	.arrows button {
		display: flex;
		min-height: 1.5rem;
		border-radius: 0;
	}
	.arrows button:first-child {
		border-bottom: 1px solid var(--color-border);
	}
	.arrows button:first-child :global(svg) {
		transform: rotate(-90deg);
	}
	.arrows button:last-child :global(svg) {
		transform: rotate(90deg);
	}
	.tools,
	.confirmation {
		justify-content: space-between;
		gap: 0.55rem;
		flex-wrap: wrap;
	}
	.tools {
		margin: 1rem 0 0.6rem;
	}
	.tools .toggle {
		margin-left: auto;
	}
	.help {
		gap: 0.5rem;
	}
	.planner .empty {
		padding: 1.5rem 0;
		text-align: center;
	}
	.planner .note {
		margin-top: 0.75rem;
	}
	.summary {
		margin-right: auto;
		gap: 1.2rem;
		font-size: var(--text-sm);
		flex-wrap: wrap;
	}
	.summary span {
		gap: 0.45rem;
	}
	.summary :global(svg) {
		color: var(--color-muted);
	}
	.line {
		display: grid;
		grid-template-columns: 6.7rem minmax(0, 1fr) 7.4rem 3.8rem auto;
		grid-template-areas: 'date bar time count actions';
		align-items: center;
		gap: 1.2rem;
		padding: 0.55rem 0;
		min-height: 4.25rem;
		border-top: 1px solid var(--color-border);
	}
	.line.current,
	.line.affected {
		background: var(--panel);
		box-shadow: 0 0 0 0.4rem var(--panel);
		border-radius: 6px;
		border-color: transparent;
	}
	.line.affected {
		background: var(--color-hover);
		box-shadow: 0 0 0 0.4rem var(--color-hover);
	}
	.line.axis {
		border: none;
		color: var(--color-muted);
		font-size: var(--text-xs);
		min-height: 0;
		margin-top: 0.5rem;
	}
	.axis > span:last-child {
		width: calc(var(--binding) + var(--control) + 0.4rem);
		padding-right: calc(var(--control) + 0.4rem);
		text-align: center;
	}
	.axis > span:nth-child(3),
	.times {
		text-align: center;
	}
	.scale {
		position: relative;
		height: 1.5em;
	}
	.scale span {
		position: absolute;
		transform: translateX(-50%);
	}
	.line .day {
		grid-area: date;
		font-weight: 550;
		align-items: flex-start;
		flex-direction: column;
		white-space: nowrap;
		gap: 0;
	}
	.day small,
	.count span {
		display: none;
		font-weight: 400;
	}
	.times {
		grid-area: time;
		display: flex;
		flex-direction: column;
		white-space: nowrap;
	}
	.count {
		grid-area: count;
		text-align: right;
	}
	.buttons {
		gap: 0.4rem;
	}
	.buttons.controls {
		grid-area: actions;
	}
	.controls .binding {
		font-size: var(--text-xs);
		width: var(--binding);
		background: var(--color-surface);
		border: 1px solid var(--line);
	}
	.controls .binding:hover {
		border-color: var(--color-muted);
	}
	.controls .single,
	.controls .remove {
		color: var(--color-muted);
	}
	.controls .remove {
		width: var(--control);
		border-radius: 50%;
	}
	.controls .remove:hover {
		color: var(--color-danger);
		background: var(--color-danger-subtle);
	}
	.confirmation {
		background: var(--panel);
		padding: 0.75rem;
		border-radius: 8px;
		margin: 0.6rem 0;
	}
	.confirmation .buttons {
		flex-wrap: wrap;
		margin-left: auto;
	}
	.details {
		grid-template-columns: auto 1fr auto;
		grid-template-areas: 'date count actions';
	}
	.details .count {
		text-align: left;
		color: var(--color-muted);
	}
	.details .count span {
		display: inline;
	}
	ul {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(9rem, 100%), 1fr));
		gap: 0.45rem;
		margin: 0 0 1rem;
		padding: 0;
		list-style: none;
	}
	li {
		display: grid;
		gap: 2px;
		text-align: center;
		background: var(--panel);
		padding: 0.6rem 0.35rem;
		border-radius: 6px;
	}
	@container planner (max-width:57rem) {
		.top {
			gap: 1rem;
		}
		.editor {
			padding-left: 1rem;
		}
		.scope button {
			font-size: var(--text-xs);
		}
		.settings {
			grid-template-columns: 1fr 11rem 10rem;
			column-gap: 1rem;
		}
		.setting {
			display: grid;
			gap: 0.3rem;
		}
		.number {
			width: 100%;
		}
		.line {
			--binding: 7rem;
			column-gap: 0.8rem;
		}
		.line:not(.details) {
			grid-template-columns: 5.8rem minmax(0, 1fr) 6.6rem 3.5rem auto;
		}
		.scale span:nth-child(even) {
			display: none;
		}
	}
	@container planner (max-width:44rem) {
		.top {
			display: block;
		}
		.editor {
			padding: 1rem 0 0;
			margin-top: 1rem;
			border: none;
			border-top: 1px solid var(--color-border);
		}
		.settings {
			grid-template-columns: 1.18fr 1fr;
			gap: 0.7rem;
		}
		.setting-label {
			grid-column: 1/-1;
			display: flex;
			align-items: center;
			justify-content: space-between;
			flex-wrap: wrap;
		}
		.line.axis {
			display: none;
		}
		.line {
			--binding: var(--control);
			gap: 0.3rem 0.6rem;
		}
		.line:not(.details) {
			grid-template-columns: minmax(0, 1fr) auto auto auto;
			grid-template-areas: 'date time count actions' 'bar bar bar bar';
		}
		.controls .binding span {
			display: none;
		}
		.day small {
			display: block;
		}
		.count {
			font-size: var(--text-xs);
			color: var(--color-muted);
		}
		.count span {
			display: inline;
		}
		.planner .help {
			margin-bottom: 0.65rem;
			align-items: flex-start;
		}
		.controls .binding {
			font-size: var(--text-xs);
		}
		.toggle button {
			font-size: var(--text-xs);
			padding-inline: 0.4rem;
		}
	}
	@container planner (max-width:30rem) {
		.line:not(.details) {
			grid-template-columns: minmax(0, 1fr) auto auto;
			grid-template-areas: 'date count actions' 'time time time' 'bar bar bar';
		}
		.times {
			flex-direction: row;
			flex-wrap: wrap;
			gap: 0 0.7rem;
		}
		.setting-label strong {
			font-size: var(--text-sm);
		}
	}
	@container planner (max-width:22rem) {
		.settings {
			grid-template-columns: minmax(0, 1fr);
		}
		.setting {
			grid-template-columns: 1fr 12.5rem;
			gap: 0.5rem;
		}
		.details {
			gap: 0.3rem;
		}
	}
	@media (max-width: 40rem), (width < 60rem) and (pointer: coarse) {
		.settings {
			margin-inline: -1rem;
			padding-inline: 1rem;
		}
		.arrows {
			display: flex;
			flex-direction: row-reverse;
		}
		.arrows button {
			min-height: var(--touch-target);
		}
		.arrows button:first-child {
			border: 0;
			border-left: 1px solid var(--color-border);
		}
		.number input {
			min-width: var(--touch-target);
			padding: 0 0.25rem;
			text-align: center;
		}
		.number span {
			padding-right: 0.3rem;
		}
		.summary {
			width: 100%;
		}
	}
	@media (max-width: 32rem) {
		.back span {
			display: none;
		}
		.setting-label p {
			font-size: var(--text-xs);
		}
	}
</style>
