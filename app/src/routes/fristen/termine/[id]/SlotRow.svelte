<script lang="ts">
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import ConfirmButton from '#lib/components/ConfirmButton.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import { slotEnd } from '#lib/domain/appointments.ts';
	import { pluralize } from '#lib/format.ts';
	import type { PageData } from './$types';

	let {
		slot,
		open,
		viewer
	}: {
		slot: PageData['slots'][number];
		open: boolean;
		viewer: boolean;
	} = $props();

	const manage = $derived(open && !viewer);
	// Preserve the day selected from the task list when the action refreshes the schedule.
	const dayQuery = $derived(page.url.searchParams.has('tag') ? `tag=${slot.day}&` : '');
	const available = $derived(open && !slot.past && slot.free > 0);
	const multiple = $derived(slot.booked.length > 1);
	const expandable = $derived(
		manage || multiple || slot.booked.some((person) => person.note || person.email || person.phone)
	);
</script>

{#snippet label()}
	<span class="slot-time"
		>{slot.startsAt.slice(11)}–{slotEnd(slot)}<span class="unit">&nbsp;Uhr</span></span
	>
	<span class="occupant">
		{#if slot.booked.length}
			<strong
				>{multiple
					? pluralize(slot.booked.length, 'Buchung', 'Buchungen')
					: slot.booked[0].name}</strong
			>
			{#if slot.booked.some((person) => person.note)}
				<span class="hint muted" title="Hinweis vorhanden">
					<Icon name="message" size={14} /><span class="sr-only">Hinweis vorhanden</span>
				</span>
			{/if}
			{#if available}<span class="muted">{slot.free} frei</span>{/if}
		{:else}
			<span class="muted"
				>{available
					? slot.capacity === 1
						? 'frei'
						: `${slot.free} Plätze frei`
					: 'unbelegt'}</span
			>
		{/if}
	</span>
{/snippet}

{#if expandable}
	<details>
		<summary class={['row', { past: slot.past }]}>
			{@render label()}
			<Icon name="chevron-right" size={16} />
		</summary>
		{#if slot.booked.length}
			<ul>
				{#each slot.booked as person (person.id)}
					<li>
						{#if multiple || person.note || person.phone || person.email}
							<div class="info">
								{#if multiple}<strong>{person.name}</strong>{/if}
								{#if person.note}<span class="note">{person.note}</span>{/if}
								{#if person.phone}<a href="tel:{person.phone}">{person.phone}</a>{/if}
								{#if person.email}<a href="mailto:{person.email}">{person.email}</a>{/if}
							</div>
						{/if}
						{#if manage}
							<ConfirmButton
								action="?{dayQuery}/cancelBooking"
								label="Stornieren"
								tone="secondary"
								small
								message="Buchung von {person.name} wirklich stornieren? Es wird keine E-Mail verschickt."
							>
								<input type="hidden" name="bookingId" value={person.id} />
							</ConfirmButton>
						{/if}
					</li>
				{/each}
			</ul>
		{:else if manage}
			<form method="POST" action="?{dayQuery}/deleteSlot" use:enhance>
				<input type="hidden" name="slotId" value={slot.id} />
				<button type="submit" class="secondary small" aria-label="Termin {slot.label} löschen"
					>Löschen</button
				>
			</form>
		{/if}
	</details>
{:else}
	<div class={['row', { past: slot.past }]}>{@render label()}</div>
{/if}

<style>
	.row {
		display: grid;
		grid-template-columns: 8.5rem minmax(0, 1fr) auto;
		align-items: center;
		gap: 0.75rem;
		min-height: var(--touch-target, 2.5rem);
		padding-block: 0.5rem;
	}
	summary {
		cursor: pointer;
		list-style: none;
	}
	summary::-webkit-details-marker {
		display: none;
	}
	summary > :global(svg),
	.past {
		color: var(--color-muted);
	}
	summary:hover > :global(svg) {
		color: var(--color-text);
	}
	details[open] > summary > :global(svg) {
		transform: rotate(90deg);
	}
	.slot-time {
		white-space: nowrap;
	}
	.occupant {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0 0.5rem;
		overflow-wrap: anywhere;
	}
	.hint {
		display: inline-flex;
	}
	ul {
		list-style: none;
		margin: 0;
		padding: 0 0 0 9.25rem;
	}
	li,
	details > form {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem 1rem;
		padding-bottom: 0.75rem;
	}
	li + li {
		border-top: 1px solid var(--color-border);
		padding-top: 0.75rem;
	}
	.info {
		display: grid;
		gap: 0.25rem;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.info a {
		width: fit-content;
	}
	.note {
		white-space: pre-line;
	}
	li :global(form),
	details > form {
		margin-inline-start: auto;
		justify-content: flex-end;
	}
	@container (width < 32rem) {
		.row {
			grid-template-columns: auto minmax(0, 1fr) auto;
		}
		.unit {
			display: none;
		}
		ul {
			padding-left: 0;
		}
	}
</style>
