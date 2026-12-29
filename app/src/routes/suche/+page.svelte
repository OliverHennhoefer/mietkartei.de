<script lang="ts">
	import PageHeader from '#lib/components/PageHeader.svelte';
	import PortfolioSearch from '#lib/components/PortfolioSearch.svelte';
	import type { PageProps } from './$types';

	let { form }: PageProps = $props();
</script>

<PageHeader title="Bestand durchsuchen" />
<PortfolioSearch initial={form} />
