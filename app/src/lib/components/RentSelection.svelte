<script lang="ts">
	import { enhance, type SubmitFunction } from '$app/forms';
	import { snapshot } from '$app/navigation';
	import { onMount, tick } from 'svelte';
	import { on } from 'svelte/events';
	import { formatDate, formatMonth } from '../dates';
	import { suggestionSourceLabels, type SuggestionSource } from '../domain/bank-matching';
	import { pluralize } from '../format';
	import { formatCents } from '../money';
	import Icon from './Icon.svelte';
	import Money from './Money.svelte';

	type Offer = {
		key: string;
		leaseId: string;
		label: string;
		tenants: string;
		amount: number;
		balance?: number;
		bank?: {
			id: string;
			date: string;
			bankAccountName: string;
			counterpartName: string;
			purpose: string;
			rentPeriod: string | null;
			source: SuggestionSource;
		};
	};

	let { offers, action, today }: { offers: Offer[]; action: string; today?: string } = $props();
	const manual = $derived(!!today);
	let ready = $state(false);
	onMount(() => {
		ready = true;
	});
	let pending = $state(false);
	let toolbar: HTMLDivElement;
	let date = $derived(today);
	let selected = $state<string[]>([]);
	const keys = $derived(new Set(selected));
	const checked = $derived(offers.filter((row) => keys.has(row.key)));
	const count = $derived(checked.length);
	const total = $derived(checked.reduce((sum, row) => sum + row.amount, 0));
	const items = $derived(
		manual ? pluralize(count, 'Zahlung', 'Zahlungen') : pluralize(count, 'Zuordnung', 'Zuordnungen')
	);
	const verb = $derived(manual ? 'buchen' : 'bestätigen');

	function clearSelection() {
		selected = [];
		date = today;
	}

	// Each history entry has its own draft. Only unchanged offers still have
	// a checkbox with the captured key, even if the order has changed.
	snapshot({
		id: 'rent-selection',
		capture: () => ({ action, date, keys: pending ? [] : checked.map((row) => row.key) }),
		restore: (draft) => {
			if (draft.action !== action) return clearSelection();
			selected = draft.keys;
			date = draft.date;
		},
		reset: clearSelection
	});

	// Shift+Tab can put the focus under the sticky toolbar. Its height changes
	// with text size, date controls and the length of the button label.
	function revealFocus(event: FocusEvent) {
		const target = event.target;
		if (!(target instanceof HTMLElement) || !target.matches(':focus-visible')) return;
		const offset = target.getBoundingClientRect().top - toolbar.getBoundingClientRect().bottom - 6;
		if (offset < 0) window.scrollBy({ top: offset, behavior: 'instant' });
	}

	// Keep the checkbox as the only selection control. Native clicks on its label
	// and links already have an action, and dragging to copy text must stay safe.
	function selectableRows(body: HTMLTableSectionElement) {
		// Touch browsers may move a tap to a nearby target, even across a row
		// boundary. Remember the original hit, but wait for a click so scrolling is safe.
		let touch: Element | null = null;
		const stopPointer = on(body, 'pointerdown', (event) => {
			touch =
				event.pointerType === 'touch'
					? document.elementFromPoint(event.clientX, event.clientY)
					: null;
		});
		const stopClick = on(body, 'click', (event) => {
			const target = event.target;
			const hit = event.detail ? touch : null;
			touch = null;
			if (
				pending ||
				event.defaultPrevented ||
				event.button !== 0 ||
				!(target instanceof Element) ||
				window.getSelection()?.isCollapsed === false
			)
				return;
			const row = target.closest('tr');
			if (hit && (hit.closest('tr') !== row || hit.closest('a') !== target.closest('a'))) {
				event.preventDefault();
				if (hit instanceof HTMLElement && body.contains(hit)) hit.click();
				return;
			}
			if (target.closest('a, input, label, button, select, textarea, summary')) return;
			row?.querySelector<HTMLInputElement>('input[name="selection"]')?.click();
		});
		return () => {
			stopPointer();
			stopClick();
		};
	}

	const submit: SubmitFunction = ({ formData, cancel }) => {
		const when = manual ? ` zum ${formatDate(String(formData.get('date')))}` : '';
		if (
			pending ||
			!count ||
			!confirm(`${items} über insgesamt ${formatCents(total)}${when} ${verb}?`)
		) {
			cancel();
			return;
		}
		pending = true;
		return async ({ result, update }) => {
			try {
				const refresh =
					result.type === 'success' || (result.type === 'failure' && result.status === 409);
				if (refresh) clearSelection();
				await update({ reset: false, refreshAll: refresh });
				await tick();
				const feedback = document.getElementById('rent-result');
				feedback?.focus({ preventScroll: true });
				feedback?.scrollIntoView({ block: 'center' });
			} finally {
				pending = false;
			}
		};
	};
</script>

<form
	method="POST"
	{action}
	aria-label={manual ? 'Mietzahlungen buchen' : 'Mietzahlungen zuordnen'}
	{@attach enhance(submit)}
>
	<div class={['selection row', { manual }]} bind:this={toolbar}>
		{#if ready}
			<div class="summary">
				<label class="inline">
					<input
						type="checkbox"
						checked={count === offers.length}
						indeterminate={count > 0 && count < offers.length}
						disabled={pending}
						onchange={(event) =>
							(selected = event.currentTarget.checked ? offers.map((row) => row.key) : [])}
					/>
					Alle auswählen
				</label>
				<span class="small muted" aria-live="polite">{count} von {offers.length} ausgewählt</span>
			</div>
		{/if}
		{#if today}
			<label class="inline date"
				>Zahlungsdatum
				<input type="date" name="date" bind:value={date} max={today} required disabled={pending} />
			</label>
		{/if}
		<button type="submit" disabled={pending || (ready && !count)}>
			<Icon name="check" size={16} />
			{#if count}
				{items} {verb} · {formatCents(total)}
			{:else}
				{manual ? 'Zahlungen buchen' : 'Zuordnungen bestätigen'}
			{/if}
		</button>
		{#if count < selected.length}
			<span class="small" role="status"
				>Die Liste hat sich geändert. Prüfe die verbleibende Auswahl.</span
			>
		{/if}
	</div>
	<div class="table-wrap">
		<table class="table" aria-label={manual ? 'Offene Mietzahlungen' : 'Zuordnungsvorschläge'}>
			<thead>
				<tr>
					{#if manual}
						<th>Mietvertrag</th><th>Mieter</th><th class="num">Offener Saldo</th>
					{:else}
						<th>Zahlung von</th><th>Buchungstag</th><th>Mietvertrag</th><th>Mietmonat</th>
					{/if}
					<th class="num">Zahlung</th>
				</tr>
			</thead>
			<tbody {@attach selectableRows} onfocusin={revealFocus}>
				{#each offers as row (row.key)}
					{const bank = $derived(row.bank)}
					{const month = $derived(bank?.rentPeriod ? formatMonth(bank.rentPeriod) : '')}
					<tr class={{ selected: keys.has(row.key), bank: !!bank }}>
						<td class="identity">
							<label class="inline choice">
								<input
									type="checkbox"
									name="selection"
									value={row.key}
									bind:group={selected}
									disabled={pending}
								/>
								<span>
									{bank ? bank.counterpartName || 'Ohne Namen' : row.label}
									{#if bank}
										<span class="visually-hidden"
											>{formatDate(bank.date)} · {row.label} · {formatCents(row.amount)}</span
										>
										<span
											class={[
												'muted small',
												{ repeated: month && bank.purpose === `Miete ${month}` }
											]}>{bank.purpose || 'Ohne Verwendungszweck'}</span
										>
									{:else}
										<span class="visually-hidden">{row.tenants} · {formatCents(row.amount)}</span>
									{/if}
								</span>
							</label>
						</td>
						{#if bank}
							<td class="booking">
								<a
									href="/bank?umsatz={encodeURIComponent(bank.id)}&buchen=rent"
									data-sveltekit-preload-data="false"
									aria-label="Umsatz vom {formatDate(bank.date)} einzeln prüfen"
									title="Umsatz einzeln prüfen">{formatDate(bank.date)}</a
								>
								<span class="muted small wide">{bank.bankAccountName}</span>
							</td>
							<td class="lease">
								{row.label}
								<span class="muted small wide"
									>{row.tenants} · {suggestionSourceLabels[bank.source]}</span
								>
								<span class="muted small compact">
									{#if row.tenants && row.tenants !== bank.counterpartName}{row.tenants} ·
									{/if}
									{bank.bankAccountName} · {suggestionSourceLabels[bank.source]}
								</span>
							</td>
							<td class="period">
								{#if month}<span class="compact">Mietmonat</span> {month}{:else}–{/if}
							</td>
						{:else}
							<td class="tenant"
								><a href="/vertraege/{row.leaseId}/mietkonto">{row.tenants || 'Zum Mietkonto'}</a
								></td
							>
							<td class={['num balance', { repeated: row.balance === row.amount }]}
								><span class="compact">Offener Saldo</span> <Money cents={row.balance!} /></td
							>
						{/if}
						<td class="num amount"><strong><Money cents={row.amount} /></strong></td>
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
</form>

<style>
	.summary {
		display: contents;
	}
	.table .compact {
		display: none;
	}
	tbody tr {
		cursor: pointer;
	}
	.selection {
		position: sticky;
		top: 0;
		z-index: 2;
		padding: 0.85rem 1rem;
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius) var(--radius) 0 0;
	}
	.selection .date,
	.selection button {
		margin-left: auto;
	}
	.date + button {
		margin-left: 0;
	}
	.date input {
		width: auto;
	}
	.table-wrap {
		border-top: 0;
		border-radius: 0 0 var(--radius) var(--radius);
	}
	.choice {
		gap: 0.9rem;
	}
	label {
		cursor: pointer;
	}
	td .muted {
		display: block;
		font-weight: 400;
	}
	td {
		overflow-wrap: anywhere;
	}
	tr.selected {
		background: color-mix(in srgb, var(--color-accent) 4%, var(--color-surface));
	}
	input:indeterminate {
		background: linear-gradient(var(--color-accent) 0 0) center / 60% 2px no-repeat;
	}
	@media (max-width: 59.999rem) {
		.selection {
			top: var(--header-height);
		}
	}
	@media (max-width: 40rem), (width < 60rem) and (pointer: coarse) {
		form {
			container: rent-selection / inline-size;
		}
		.selection {
			gap: 0.4rem;
			padding: 0.55rem 0.8rem 0.8rem;
			justify-content: space-between;
		}
		.selection.manual .summary {
			display: grid;
			flex: 1;
			min-width: 0;
			gap: 0.15rem;
		}
		.manual .summary .small {
			font-size: var(--text-xs);
		}
		.selection .date {
			display: grid;
			gap: 0.15rem;
			min-width: 0;
			max-width: 100%;
		}
		.date input {
			max-width: 100%;
			padding-inline: 0.45rem;
		}
		.selection button {
			width: 100%;
			justify-content: center;
			padding-inline: 0.5rem;
			overflow-wrap: anywhere;
		}
		.selection .summary label {
			align-items: center;
		}
		.summary input {
			margin-top: 0;
		}
		.table .compact {
			display: inline;
		}
		.table .lease .compact {
			display: block;
		}

		/* Keep one table and the same controls at every width. The amount belongs
		   next to the name. Only a different outstanding balance needs a second figure. */
		.table tbody tr {
			position: relative;
			display: grid;
			grid-template-columns: minmax(0, 1fr) fit-content(50%);
			align-items: baseline;
			column-gap: 0.5rem;
			padding: 0 0.85rem 0.7rem 3.15rem;
			font-size: var(--text-sm);
		}
		.table tbody td {
			grid-column: 1 / -1;
			margin: 0;
			min-width: 0;
		}
		.table tbody td:global([data-label]) {
			padding: 0;
		}
		.table tbody td:global([data-label]):not(:first-child)::before,
		.table tbody tr .repeated,
		.table tbody td.balance.repeated,
		.table td .wide {
			display: none;
		}
		.table tbody .tenant,
		.table tbody .bank .identity {
			grid-area: 1 / 1;
		}
		.table tbody tr td.amount {
			grid-area: 1 / 2;
			justify-self: end;
			font-size: var(--text-base);
		}
		.table tbody tr .choice {
			min-height: 0;
			font-weight: 400;
		}
		.table tbody tr .choice input {
			position: absolute;
			top: 0.85rem;
			left: 0.85rem;
			width: 1.4rem;
			height: 1.4rem;
			margin: 0;
		}
		.table tbody tr td a {
			display: inline-flex;
			align-items: center;
			min-height: var(--touch-target);
			max-width: 100%;
			text-decoration: underline;
			text-underline-offset: 0.2em;
			text-decoration-color: var(--color-muted);
		}
		.table tbody tr.bank {
			padding-block: 0.7rem 0;
		}
		.tenant a,
		.table tbody tr.bank .choice {
			font-size: var(--text-base);
			font-weight: 500;
		}
		.table tbody tr.bank .lease {
			grid-row: 2;
			margin-top: 0.2rem;
		}
		.table tbody tr.bank .booking {
			grid-area: 3 / 1 / 4 / -1;
			justify-self: start;
		}
		.table tbody tr.bank .period {
			grid-area: 3 / 1 / 4 / -1;
			justify-self: end;
			align-self: center;
			max-width: calc(100% - 6.5rem);
			text-align: right;
		}
		.balance,
		.period,
		.table td .muted {
			font-size: var(--text-xs);
			color: var(--color-muted);
		}
		/* Large text can leave less space than a name and a payment need side by side. */
		@container rent-selection (width < 18rem) {
			.selection {
				position: static;
				padding-inline: 0.3rem;
			}
			.selection .date {
				width: 100%;
			}
			.selection button :global(svg) {
				display: none;
			}
			.table tbody tr {
				padding-inline: 0.5rem;
			}
			.table tbody tr .choice input {
				left: 0.5rem;
			}
			.table tbody tr td.tenant,
			.table tbody tr.bank .identity {
				grid-column: 1 / -1;
				padding-inline-start: 1.8rem;
			}
			.table tbody tr td.amount {
				grid-area: 2 / 1 / 3 / -1;
				justify-self: start;
			}
			.table tbody tr.bank .lease {
				grid-row: 3;
			}
			.table tbody tr.bank .period {
				grid-row: 4;
				justify-self: start;
				max-width: 100%;
			}
			.table tbody tr.bank .booking {
				grid-row: 5;
			}
			.table tbody tr td :global(.money) {
				white-space: normal;
				overflow-wrap: anywhere;
			}
		}
	}
	@media (max-height: 34rem) {
		.selection {
			position: static;
		}
	}
</style>
