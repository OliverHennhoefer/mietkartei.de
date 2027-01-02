<script lang="ts">
	import { enhance, type SubmitFunction } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { onMount } from 'svelte';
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
	let selected = $state<string[]>([]);
	const count = $derived(selected.length);
	const keys = $derived(new Set(selected));
	const total = $derived(
		offers.reduce((sum, row) => sum + (keys.has(row.key) ? row.amount : 0), 0)
	);
	const items = $derived(
		manual ? pluralize(count, 'Zahlung', 'Zahlungen') : pluralize(count, 'Zuordnung', 'Zuordnungen')
	);
	const verb = $derived(manual ? 'buchen' : 'bestätigen');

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
				await update();
				if (result.type === 'failure' && result.status === 409) await invalidateAll();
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
	<div class="selection row">
		{#if ready}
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
		{/if}
		{#if today}
			<label class="inline date"
				>Zahlungsdatum
				<input type="date" name="date" value={today} max={today} required disabled={pending} />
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
			<tbody>
				{#each offers as row (row.key)}
					{const bank = $derived(row.bank)}
					<tr class={{ selected: keys.has(row.key) }}>
						<td>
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
										<span class="muted small">{bank.purpose || 'Ohne Verwendungszweck'}</span>
									{:else}
										<span class="visually-hidden">{row.tenants}</span>
									{/if}
								</span>
							</label>
						</td>
						{#if bank}
							<td>
								<a
									href="/bank?umsatz={encodeURIComponent(bank.id)}&buchen=rent"
									data-sveltekit-preload-data="false"
									aria-label="Umsatz vom {formatDate(bank.date)} einzeln prüfen"
									title="Umsatz einzeln prüfen">{formatDate(bank.date)}</a
								>
								<span class="muted small">{bank.bankAccountName}</span>
							</td>
							<td>
								{row.label}
								<span class="muted small"
									>{row.tenants} · {suggestionSourceLabels[bank.source]}</span
								>
							</td>
							<td>{bank.rentPeriod ? formatMonth(bank.rentPeriod) : '–'}</td>
						{:else}
							<td
								><a href="/vertraege/{row.leaseId}/mietkonto">{row.tenants || 'Zum Mietkonto'}</a
								></td
							>
							<td class="num"><Money cents={row.balance!} /></td>
						{/if}
						<td class="num"><strong><Money cents={row.amount} /></strong></td>
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
</form>

<style>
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
	@media (max-width: 40rem) {
		.selection {
			gap: 0.5rem;
			justify-content: space-between;
		}
		.selection .date {
			width: 100%;
			justify-content: space-between;
		}
		.selection button {
			width: 100%;
			justify-content: center;
		}
		.selection label.inline {
			margin: 0;
		}
		.selection .small {
			margin-block: 0;
		}
	}
	@media (max-height: 34rem) {
		.selection {
			position: static;
		}
	}
</style>
