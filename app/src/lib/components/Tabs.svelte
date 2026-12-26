<script lang="ts">
	import { page } from '$app/state';
	import { groupTabs, isCurrentTab, type Tab } from '../tabs';

	// Links styled as tabs. The tab the current path belongs to is marked current; see ../tabs.ts.
	let { tabs, label = 'Bereiche' }: { tabs: Tab[]; label?: string } = $props();

	const groups = $derived(groupTabs(tabs, page.url.pathname));

	// On a narrow screen the tabs scroll sideways; the current one is scrolled into sight.
	let nav = $state<HTMLElement>();
	$effect(() => {
		void groups;
		const current = nav?.querySelector<HTMLElement>('[aria-current="page"]');
		if (!nav || !current) return;
		const left = current.offsetLeft - nav.offsetLeft;
		if (left < nav.scrollLeft || left + current.offsetWidth > nav.scrollLeft + nav.clientWidth)
			nav.scrollLeft = left - (nav.clientWidth - current.offsetWidth) / 2;
		edges();
	});

	// Tabs cut off at an edge fade out there, so the bar reads as one that scrolls on.
	let moreBefore = $state(false);
	let moreAfter = $state(false);
	function edges() {
		if (!nav) return;
		moreBefore = nav.scrollLeft > 1;
		moreAfter = nav.scrollLeft + nav.clientWidth < nav.scrollWidth - 1;
	}
</script>

<svelte:window onresize={edges} />
<nav aria-label={label} class:with-more={groups.more.length > 0}>
	<div
		bind:this={nav}
		class="tabs"
		class:more-before={moreBefore}
		class:more-after={moreAfter}
		onscroll={edges}
	>
		{#each groups.primary as tab, index (tab.href)}
			<a
				href={tab.href}
				aria-current={isCurrentTab(tab, index, page.url.pathname) ? 'page' : undefined}
			>
				{tab.label}
			</a>
		{/each}
	</div>
	{#if groups.more.length}
		{#key page.url.pathname}
			<details>
				<summary>Mehr</summary>
				<div class="links">
					{#each groups.more as tab (tab.href)}
						<a href={tab.href}>{tab.label}<span class="muted small">{tab.more}</span></a>
					{/each}
				</div>
			</details>
		{/key}
	{/if}
</nav>

<style>
	nav {
		container-type: inline-size;
		position: relative;
		margin: 0 0 2rem;
	}
	.with-more .tabs {
		margin-right: 5rem;
	}
	/* Keep the disclosure in reach even when the primary tabs scroll sideways. */
	summary {
		position: absolute;
		top: 0;
		right: 0;
		width: 5rem;
		padding: 0.75rem 0 1rem;
		text-align: right;
		cursor: pointer;
		font-size: var(--text-sm);
		font-weight: 500;
		border-bottom: 1px solid var(--color-border);
	}
	.links {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(13rem, 100%), 1fr));
		gap: 0.5rem;
		padding-top: 0.75rem;
	}
	.links a {
		overflow-wrap: anywhere;
		padding: 0.75rem 1rem;
		border-radius: var(--radius);
		background: var(--color-subtle);
		font-size: var(--text-sm);
		font-weight: 500;
		text-decoration: none;
	}
	.links a:hover {
		background: var(--color-hover);
	}
	.links span {
		display: block;
		font-weight: 400;
	}
	.tabs {
		--tab-fade: 3rem;
		display: flex;
		gap: 1.5rem;
		/* Sideways scrolling without a visible scrollbar. The links' -1px bottom margin would
		   otherwise make the bar overflow vertically and show a native scrollbar on Windows. */
		overflow-x: auto;
		overflow-y: hidden;
		scrollbar-width: none;
		border-bottom: 1px solid var(--color-border);
	}
	.tabs.more-after {
		mask-image: linear-gradient(to right, #000 calc(100% - var(--tab-fade)), transparent);
	}
	.tabs.more-before {
		mask-image: linear-gradient(to left, #000 calc(100% - var(--tab-fade)), transparent);
	}
	.tabs.more-before.more-after {
		mask-image: linear-gradient(
			to right,
			transparent,
			#000 var(--tab-fade),
			#000 calc(100% - var(--tab-fade)),
			transparent
		);
	}
	/* At large text sizes, give long labels the whole row and put Mehr below it. */
	@container (inline-size < 17rem) {
		.with-more .tabs {
			margin-inline: -0.75rem;
			--tab-fade: 0.5rem;
		}
		summary {
			position: static;
			width: auto;
			text-align: left;
			border-bottom: 0;
		}
	}
	.tabs::-webkit-scrollbar {
		display: none;
	}
	.tabs a {
		padding: 0.75rem 0 1rem;
		font-size: var(--text-sm);
		white-space: nowrap;
		text-decoration: none;
		color: var(--color-muted);
		border-bottom: 2px solid transparent;
		margin-bottom: -1px;
	}
	.tabs a[aria-current='page'] {
		color: var(--color-text);
		border-bottom-color: var(--color-accent);
		font-weight: 500;
	}
	.tabs a:hover {
		color: var(--color-text);
	}
</style>
