<script lang="ts">
	import { untrack } from 'svelte';
	import { matchOptions, searchKey, type MultiSelectOption } from '../multi-select';
	import FieldLabel from './FieldLabel.svelte';
	import Tip from './Tip.svelte';

	// A searchable multi select: the chosen values are pills with a remove button, the search field
	// opens a list of the remaining options. Each chosen value is submitted as a hidden input under
	// `name`, the same as a group of checkboxes. With `create`, a search that matches no option by
	// its full label offers a new value made from the typed text (e.g. a new tenant); `labelOf`
	// names such a value in its pill.
	let {
		name,
		label,
		options,
		selected = [],
		closeOnChange = false,
		placeholder = 'Suchen …',
		empty = 'Keine Treffer.',
		hint,
		error,
		create,
		onchange,
		labelOf
	}: {
		name: string;
		label: string;
		options: MultiSelectOption[];
		selected?: string[];
		/** Keep the next form action accessible when the field is just above it. */
		closeOnChange?: boolean;
		placeholder?: string;
		empty?: string;
		hint?: string;
		error?: string;
		/** The option for a new value from the typed text, or a note why there is none. */
		create?: (text: string) => MultiSelectOption | { note: string } | null;
		onchange?: (values: string[]) => void;
		labelOf?: (value: string) => string | undefined;
	} = $props();

	const id = $props.id();
	const inputId = `${id}-input`;
	const listId = `${id}-list`;
	const tipId = `${id}-tip`;

	// The initial selection only: afterwards the field holds the state.
	let chosen = $state(
		untrack(() =>
			selected.filter(
				(value) => options.some((o) => o.value === value) || labelOf?.(value) !== undefined
			)
		)
	);
	let query = $state('');
	let open = $state(false);
	let active = $state(0);
	let input: HTMLInputElement;
	let list = $state<HTMLUListElement>();

	const byValue = $derived(new Map(options.map((option) => [option.value, option])));
	// The typed text as a new value: not when an option has exactly that label or it is chosen.
	const offer = $derived.by(() => {
		const text = query.replace(/\s+/g, ' ').trim();
		if (!create || !text) return null;
		if (options.some((option) => searchKey(option.label) === searchKey(text))) return null;
		const made = create(text);
		if (made && 'value' in made && chosen.includes(made.value)) return null;
		return made;
	});
	const matches = $derived([
		...matchOptions(options, chosen, query),
		...(offer && 'value' in offer ? [offer] : [])
	]);
	const pillLabel = (value: string) => byValue.get(value)?.label ?? labelOf?.(value) ?? value;
	const activeIndex = $derived(Math.min(active, matches.length - 1));

	// Keeps the active option visible when the arrow keys move past the visible rows.
	$effect(() => {
		list?.children[activeIndex]?.scrollIntoView({ block: 'nearest' });
	});

	function add(option: MultiSelectOption) {
		chosen.push(option.value);
		onchange?.([...chosen]);
		query = '';
		active = 0;
		input.focus();
		if (closeOnChange) open = false;
	}

	function remove(value: string) {
		chosen = chosen.filter((v) => v !== value);
		onchange?.([...chosen]);
		input.focus();
		if (closeOnChange) open = false;
	}

	function onkeydown(event: KeyboardEvent) {
		if (event.key === 'ArrowDown') {
			event.preventDefault();
			if (!open) open = true;
			else if (matches.length) active = (activeIndex + 1) % matches.length;
		} else if (event.key === 'ArrowUp') {
			event.preventDefault();
			if (matches.length) active = (activeIndex - 1 + matches.length) % matches.length;
		} else if (event.key === 'Enter') {
			// Enter picks the active option and never submits the form from the search field.
			event.preventDefault();
			if (open && matches[activeIndex]) add(matches[activeIndex]);
			else open = true;
		} else if (event.key === 'Escape' && open) {
			event.preventDefault();
			open = false;
		} else if (event.key === 'Backspace' && query === '' && chosen.length) {
			remove(chosen[chosen.length - 1]);
		}
	}

	function onfocusout(event: FocusEvent) {
		const next = event.relatedTarget as Node | null;
		if (!next || !(event.currentTarget as HTMLElement).contains(next)) open = false;
	}
</script>

<div class="multi-select form-wide" {onfocusout}>
	<div class="title">
		<label for={inputId}><FieldLabel {label} /></label>
		{#if hint}<Tip text={hint} id={tipId} />{/if}
	</div>
	<!-- A click on the free space of the box goes to the search field; the keyboard reaches it directly. -->
	<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
	<div
		class="box"
		class:invalid={!!error}
		onclick={(event) => {
			if (event.target === event.currentTarget) input.focus();
		}}
	>
		{#each chosen as value (value)}
			<span class="pill">
				{pillLabel(value)}
				<button
					type="button"
					aria-label="{pillLabel(value)} entfernen"
					onclick={() => remove(value)}
				>
					<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
						<path d="M6 6l12 12M18 6 6 18" />
					</svg>
				</button>
				<input type="hidden" {name} {value} />
			</span>
		{/each}
		<input
			bind:this={input}
			id={inputId}
			type="text"
			role="combobox"
			autocomplete="off"
			aria-expanded={open}
			aria-controls={listId}
			aria-describedby={hint ? tipId : undefined}
			aria-autocomplete="list"
			aria-activedescendant={open && matches.length ? `${id}-option-${activeIndex}` : undefined}
			aria-invalid={error ? 'true' : undefined}
			placeholder={chosen.length ? '' : placeholder}
			bind:value={query}
			oninput={() => {
				open = true;
				active = 0;
			}}
			onfocus={() => (open = true)}
			onclick={() => (open = true)}
			{onkeydown}
		/>
	</div>
	{#if open}
		<ul bind:this={list} class="options" id={listId} role="listbox" aria-label={label}>
			{#each matches as option, index (option.value)}
				<!-- Options are picked with the arrow keys and Enter in the search field. -->
				<!-- svelte-ignore a11y_click_events_have_key_events -->
				<li
					id="{id}-option-{index}"
					role="option"
					aria-selected={index === activeIndex}
					class:active={index === activeIndex}
					onmousedown={(event) => event.preventDefault()}
					onmousemove={() => (active = index)}
					onclick={() => add(option)}
				>
					{option.label}
					{#if option.hint}<span class="muted small">{option.hint}</span>{/if}
				</li>
			{:else}
				<li class="none muted small" role="presentation">
					{options.length && matches.length === 0 && !query ? 'Alle gewählt.' : empty}
				</li>
			{/each}
			{#if offer && 'note' in offer}
				<li class="none muted small" role="presentation">{offer.note}</li>
			{/if}
		</ul>
	{/if}
	{#if error}<span class="error">{error}</span>{/if}
</div>

<style>
	.multi-select {
		position: relative;
		display: grid;
		gap: 0.5rem;
		min-width: 0;
	}
	.title {
		display: flex;
		align-items: center;
		gap: 0.25rem;
	}
	label {
		display: inline;
		font-weight: 500;
		font-size: var(--text-sm);
	}
	.box {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.35rem;
		min-height: var(--touch-target, 2.75rem);
		padding: 0.3rem 0.4rem;
		border: 1px solid var(--color-border);
		border-radius: 8px;
		background-color: var(--color-surface);
		box-shadow: var(--shadow);
		cursor: text;
		transition:
			border-color 140ms,
			box-shadow 140ms;
	}
	.box:hover {
		border-color: color-mix(in srgb, var(--color-muted), var(--color-border) 50%);
	}
	.box:focus-within {
		border-color: var(--color-text);
		box-shadow: 0 0 0 3px var(--color-focus-ring);
	}
	.box.invalid {
		border-color: var(--color-danger);
	}
	/* The search field is part of the box: no border of its own. */
	.box input[type='text'] {
		flex: 1 1 8rem;
		width: auto;
		min-height: 2rem;
		padding: 0.15rem 0.4rem;
		border: 0;
		background: transparent;
		box-shadow: none;
	}
	.pill {
		display: inline-flex;
		align-items: center;
		gap: 0.15rem;
		padding: 0.2rem 0.2rem 0.2rem 0.65rem;
		border-radius: 999px;
		background: var(--color-hover);
		font-size: var(--text-base);
		line-height: 1.3;
		max-width: 100%;
	}
	.pill button {
		display: inline-grid;
		align-self: center;
		place-items: center;
		width: 1.75rem;
		height: 1.75rem;
		min-height: 0;
		padding: 0;
		border: 0;
		border-radius: 999px;
		background: transparent;
		color: var(--color-muted);
		cursor: pointer;
	}
	.pill button:hover {
		background: var(--color-border);
		color: var(--color-text);
	}
	.pill button:focus-visible {
		outline-offset: 0;
	}
	.pill svg {
		fill: none;
		stroke: currentColor;
		stroke-width: 2.2;
		stroke-linecap: round;
	}
	.options {
		position: absolute;
		top: calc(100% - 0.25rem);
		left: 0;
		right: 0;
		z-index: 20;
		max-height: 16rem;
		overflow-y: auto;
		margin: 0.25rem 0 0;
		padding: 0.3rem;
		list-style: none;
		border: 1px solid var(--color-border);
		border-radius: 8px;
		background: var(--color-surface);
		box-shadow: 0 8px 24px rgb(0 0 0 / 12%);
	}
	.options li {
		display: flex;
		min-height: var(--touch-target, auto);
		flex-wrap: wrap;
		align-items: baseline;
		gap: 0 0.5rem;
		padding: 0.6rem 0.7rem;
		border-radius: 6px;
		cursor: pointer;
	}
	@media (max-width: 40rem), (width < 60rem) and (pointer: coarse) {
		.pill button {
			flex-shrink: 0;
			width: var(--touch-target);
			height: var(--touch-target);
		}
		.options {
			max-height: min(16rem, var(--visible-height, 100dvh) / 2);
		}
	}
	.options li.active {
		background: var(--color-hover);
	}
	.options li.none {
		cursor: default;
	}
</style>
