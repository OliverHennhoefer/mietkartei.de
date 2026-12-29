<script lang="ts">
	import { snapshot } from '$app/navigation';
	import { page } from '$app/state';
	import type { Snippet } from 'svelte';
	import Icon from '#lib/components/Icon.svelte';
	import { leaseLabel, type LeaseStatement } from '#lib/domain/statement.ts';
	import { contactName, personName } from '#lib/format.ts';
	import { matchOptions } from '#lib/multi-select.ts';

	let {
		leases,
		pending,
		keepVisible,
		card
	}: {
		leases: LeaseStatement[];
		pending?: Set<string>;
		keepVisible: (lease: LeaseStatement) => boolean;
		card: Snippet<[lease: LeaseStatement, filtered: boolean, followLink: boolean]>;
	} = $props();

	// The GET form also works without scripting. In the app, filter locally and keep names
	// out of URLs. Back restores the list without navigating on each keystroke.
	let query = $state(page.url.searchParams.get('suche') ?? '');
	let openOnly = $state(page.url.searchParams.get('zustellung') === 'offen');
	// A direct link overrides the initial filter until the user chooses another search
	// or records delivery. A new fragment starts a new visit to that lease.
	let followLink = $state(true);
	let field: HTMLInputElement;
	snapshot({
		capture: () => ({ query, openOnly, followLink }),
		restore: (filters) => {
			query = filters.query;
			openOnly = filters.openOnly;
			followLink = filters.followLink;
		}
	});

	const options = $derived(
		leases.map(({ leaseId, units, tenants }) => ({
			value: leaseId,
			label: leaseLabel(units, tenants),
			hint: tenants.flatMap((tenant) => [personName(tenant), contactName(tenant)]).join(' ')
		}))
	);
	const matches = $derived(
		new Set(
			matchOptions(options, [], query)
				.filter(({ value }) => !openOnly || !pending || pending.has(value))
				.map(({ value }) => value)
		)
	);
	const extra = $derived(leases.some((lease) => !matches.has(lease.leaseId) && keepVisible(lease)));
	const filtered = $derived(query !== '' || (pending && openOnly));

	export function afterDelivery() {
		// In the open list, saving removes the row and its focused button.
		if (openOnly) {
			followLink = false;
			field.focus();
		}
	}

	function reset(event: MouseEvent) {
		event.preventDefault();
		query = '';
		openOnly = false;
		followLink = false;
		field.focus();
	}
</script>

<svelte:window onhashchange={() => (followLink = true)} />

<form
	id="mietvertraege"
	tabindex="-1"
	method="GET"
	action={page.url.pathname}
	oninput={() => (followLink = false)}
	role="search"
	aria-label="Mietverträge"
	onsubmit={(event) => event.preventDefault()}
>
	<strong aria-live="polite">
		Mietverträge <span class="result-count"
			>{matches.size}{filtered ? ' von ' + leases.length : ''}</span
		>
	</strong>
	<label class="list-search">
		<span class="sr-only">Name oder Einheit suchen</span>
		<Icon name="search" size={16} />
		<input
			type="search"
			name="suche"
			placeholder="Name oder Einheit"
			bind:this={field}
			bind:value={query}
		/>
	</label>
	{#if pending}
		<label class="inline small">
			<input type="checkbox" name="zustellung" value="offen" bind:checked={openOnly} />
			Nur offene Zustellungen ({pending.size})
		</label>
	{/if}
	<noscript><button type="submit" class="secondary">Filtern</button></noscript>
	{#if filtered}
		<a class="small" href={page.url.pathname} onclick={reset}>Filter zurücksetzen</a>
	{/if}
</form>

{#if matches.size === 0}
	<p role="status">
		{openOnly && pending?.size === 0
			? 'Alle Zugänge sind erfasst.'
			: 'Kein Mietvertrag passt zum Filter.'}
	</p>
{/if}
{#if extra}
	<p class="small">
		{pending ? 'Verträge mit ungespeicherten Eingaben' : 'Verträge mit ungeprüfter Anschrift'} bleiben
		sichtbar.
	</p>
{/if}
<!-- Keep each form and its disclosure state mounted while filtering. -->
{#each leases as lease (lease.leaseId)}
	{@render card(lease, !matches.has(lease.leaseId) && !keepVisible(lease), followLink)}
{/each}

<style>
	form {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem 1rem;
		margin-top: 1.25rem;
		scroll-margin-block-start: 0.5rem;
	}
	strong {
		display: flex;
		align-items: center;
		gap: 0.5rem;
	}
	.list-search {
		flex: 1;
		min-width: min(100%, 12rem);
		max-width: 24rem;
		background: var(--color-field);
	}
	@media (max-width: 40rem) {
		form {
			gap: 0.25rem 0.75rem;
		}
		.list-search {
			max-width: none;
		}
	}
</style>
