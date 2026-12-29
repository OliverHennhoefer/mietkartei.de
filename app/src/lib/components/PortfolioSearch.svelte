<script lang="ts">
	import { enhance, type SubmitFunction } from '$app/forms';
	import { resolve } from '$app/paths';
	import { onDestroy, untrack } from 'svelte';
	import {
		hitsPerKind,
		minSearchLength,
		maxSearchLength,
		type SearchResult
	} from '../portfolio-search';
	import Icon from './Icon.svelte';

	// The same form in the dialog and on /suche, where a plain POST works too.
	let { initial }: { initial?: SearchResult | { message: string } | null } = $props();
	const id = $props.id();
	let result = $state(untrack(() => initial));
	let pending = $state(false);
	let input: HTMLInputElement;
	let list = $state<HTMLUListElement>();
	let timer: ReturnType<typeof setTimeout>;
	let request: AbortController | undefined;

	function cancel() {
		clearTimeout(timer);
		request?.abort();
	}
	onDestroy(cancel);

	function changed() {
		cancel();
		result = undefined;
		pending = input.value.trim().length >= minSearchLength;
		if (pending) timer = setTimeout(() => input.form?.requestSubmit(), 250);
	}

	const submit: SubmitFunction<SearchResult, { message: string }> = ({ controller }) => {
		cancel();
		request = controller;
		pending = true;
		return ({ result: response }) => {
			if (controller.signal.aborted) return;
			pending = false;
			result =
				response.type === 'success' || response.type === 'failure'
					? response.data
					: { message: 'Die Suche ist gerade nicht möglich. Bitte lade die Seite neu.' };
		};
	};

	// Keep real links with their usual Tab, Enter and open-in-new-tab behaviour.
	function navigate(event: KeyboardEvent, index = -1) {
		if (
			!list ||
			event.isComposing ||
			event.shiftKey ||
			event.ctrlKey ||
			event.metaKey ||
			event.altKey
		)
			return;
		const links = list.querySelectorAll('a');
		if (event.key === 'Enter' && index < 0) {
			event.preventDefault();
			links[0].click();
		} else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			event.preventDefault();
			const next = event.key === 'ArrowDown' ? index + 1 : index < 0 ? links.length - 1 : index - 1;
			(links[next] ?? input).focus();
		}
	}
</script>

<form
	role="search"
	aria-label="Bestand"
	method="POST"
	action={resolve('/suche')}
	{@attach enhance(submit)}
>
	<input
		bind:this={input}
		type="search"
		aria-label="Suchbegriff"
		aria-describedby={id}
		name="query"
		value={initial && 'query' in initial ? initial.query : ''}
		required
		minlength={minSearchLength}
		maxlength={maxSearchLength}
		autocomplete="off"
		spellcheck="false"
		placeholder="Name, Betrag, Dateiname …"
		oninput={changed}
		onkeydown={(event) => navigate(event)}
	/>
	<button type="submit" aria-label="Suchen" title="Suchen"><Icon name="search" /></button>
</form>

<p {id} class="small muted" role="status">
	{#if pending}
		Suche läuft …
	{:else if !result}
		Gib mindestens {minSearchLength} Zeichen ein, etwa „Müller“, „Lindenweg“ oder „73,27 €“.
	{:else if 'message' in result}
		{result.message}
	{:else if !result.hits.length}
		Keine Treffer. Probiere einen kürzeren Namen oder einen anderen Betrag.
	{:else if result.more}
		Bis zu {hitsPerKind} Treffer je Bereich. Grenze die Suche mit einem weiteren Begriff ein.
	{:else}
		{result.hits.length} Treffer
	{/if}
</p>

{#if result && 'hits' in result && result.hits.length}
	<ul bind:this={list} aria-label="Suchtreffer" data-sveltekit-preload-data="false">
		{#each result.hits as hit, i (hit.href)}
			<li>
				<a href={hit.href} onkeydown={(event) => navigate(event, i)}>
					<span class="destination">{hit.destination}</span>
					<strong>{hit.title}</strong>
					{#if hit.detail}<span class="muted small">{hit.detail}</span>{/if}
					<Icon name="chevron-right" size={16} />
				</a>
			</li>
		{/each}
	</ul>
{/if}

<style>
	form {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		gap: 0.5rem;
	}
	input {
		min-width: 0;
	}
	button {
		padding-inline: 0.875rem;
	}
	p {
		margin: 0.75rem 0 0;
	}
	ul {
		list-style: none;
		margin: 0.75rem 0 0;
		padding: 0.25rem;
		min-height: 0;
		overflow-y: auto;
		overscroll-behavior: contain;
	}
	li + li {
		border-top: 1px solid var(--color-border);
	}
	a {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		gap: 0.1rem 0.75rem;
		align-items: center;
		padding: 0.625rem 0.75rem;
		border-radius: var(--radius);
		text-decoration: none;
		color: var(--color-text);
		overflow-wrap: anywhere;
	}
	a:hover,
	a:focus-visible {
		background: var(--color-hover);
	}
	span,
	strong {
		grid-column: 1;
	}
	.destination {
		font-size: var(--text-xs);
		color: var(--color-muted);
		font-weight: 600;
	}
	a :global(.icon) {
		grid-column: 2;
		grid-row: 1 / span 3;
		color: var(--color-muted);
	}
</style>
