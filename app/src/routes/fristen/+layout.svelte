<script lang="ts">
	// The frame of /fristen and its Terminvergabe tab: heading, tab bar and create button. Detail
	// pages below /fristen/termine/[id] render their own PageHeader with a back link.
	import { page } from '$app/state';
	import CreateButton from '#lib/components/CreateButton.svelte';
	import PageHeader from '#lib/components/PageHeader.svelte';
	import Tabs from '#lib/components/Tabs.svelte';
	import type { LayoutProps } from './$types';

	let { children }: LayoutProps = $props();

	const tabs = [
		{ href: '/fristen', label: 'Fristen' },
		{ href: '/fristen/termine', label: 'Terminvergabe' }
	];

	const onTab = $derived(tabs.some((tab) => tab.href === page.url.pathname));
	const viewer = $derived((page.data as { role?: string }).role === 'viewer');
	const create = $derived(
		page.url.pathname === '/fristen/termine' && !viewer
			? { href: '?neu', label: 'Terminvergabe anlegen' }
			: undefined
	);
</script>

{#if onTab}
	<PageHeader title="Termine & Fristen" {tabs}>
		{#snippet actions()}
			{#if create}<CreateButton {...create} data-sveltekit-reset={false} />{/if}
		{/snippet}
	</PageHeader>

	<Tabs {tabs} />
{/if}

{@render children()}
