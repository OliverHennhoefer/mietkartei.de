<script lang="ts">
	// The frame of every page under /objekte/[id]: heading, address, tab bar. The property comes
	// from +layout.server.ts; child pages read it from the layout data (data.property) and render
	// only h2 sections, no PageHeader; a first h2 that only repeats the tab name is .visually-hidden,
	// as the current tab already shows it. The create action of each tab sits at the right of the
	// heading, next to "Objekt bearbeiten". The current path determines which create
	// dialog (?neu) it opens.
	import { page } from '$app/state';
	import CreateButton from '#lib/components/CreateButton.svelte';
	import { formatDate } from '#lib/dates.ts';
	import { formatShareOf } from '#lib/format.ts';
	import PageHeader from '#lib/components/PageHeader.svelte';
	import Tabs from '#lib/components/Tabs.svelte';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();

	const tabs = $derived([
		{
			href: `/objekte/${data.property.id}`,
			label: 'Einheiten',
			also: [`/objekte/${data.property.id}/einheiten`]
		},
		{
			href: `/objekte/${data.property.id}/briefe`,
			label: 'Briefe',
			more: !data.hasCorrespondence && 'Vorlagen und Serienbriefe für Mieter'
		},
		{
			href: `/objekte/${data.property.id}/zaehler`,
			label: 'Zähler',
			more: data.property.kind === 'condominium' && !data.hasMeters && 'Ablesungen erfassen'
		},
		{
			href: `/objekte/${data.property.id}/wartung`,
			label: 'Wartung',
			more: !data.hasEquipment && 'Geräte, Prüfungen und Verträge verwalten'
		},
		{
			href: `/objekte/${data.property.id}/abrechnungskreise`,
			label: 'Abrechnungskreise',
			more:
				!data.hasCircles && !data.multipleUnits && 'Kosten nur auf bestimmte Einheiten verteilen'
		},
		{
			href: `/objekte/${data.property.id}/versicherungen`,
			label: 'Versicherungen',
			more: !data.hasPolicies && 'Beiträge und Kündigungsfristen verwalten'
		},
		...(data.property.kind === 'condominium' || data.hasAssociationStatements
			? [{ href: `/objekte/${data.property.id}/hausgeld`, label: 'Hausgeld' }]
			: []),
		{
			href: `/objekte/${data.property.id}/finanzierung`,
			label: 'Finanzierung',
			more: !data.hasLoans && 'Darlehen und Zinsbindung planen'
		},
		{ href: `/objekte/${data.property.id}/steuer`, label: 'Steuer' },
		...(data.role === 'owner'
			? [
					{
						href: `/objekte/${data.property.id}/eigentum`,
						label: 'Eigentum',
						more: !data.hasShares && 'Eigentumsanteile für Miteigentümer aufteilen'
					}
				]
			: []),
		{ href: `/objekte/${data.property.id}/lage`, label: 'Lage' }
	]);

	// ?neu opens the create dialog of the tab; the tab's filters stay in the query.
	const neu = $derived(page.url.search ? `${page.url.search}&neu` : '?neu');
	const create = $derived.by(() => {
		const base = `/objekte/${data.property.id}`;
		const creates: Record<string, { href: string; label: string }> = {
			[base]: { href: neu, label: 'Einheit anlegen' },
			[`${base}/zaehler`]: { href: neu, label: 'Zähler anlegen' },
			[`${base}/finanzierung`]: { href: neu, label: 'Darlehen anlegen' },
			[`${base}/wartung`]: { href: neu, label: 'Gerät anlegen' },
			[`${base}/abrechnungskreise`]: {
				href: neu,
				label: 'Abrechnungskreis anlegen'
			},
			[`${base}/versicherungen`]: { href: neu, label: 'Versicherung anlegen' },
			[`${base}/hausgeld`]: {
				href: neu,
				label: 'Hausgeldabrechnung erfassen'
			}
		};
		if (data.role === 'viewer') return undefined;
		if (page.url.pathname === `${base}/wartung` && data.property.archivedAt) return undefined;
		return creates[page.url.pathname];
	});
	// Only the tabs show the property edit link. Nested pages have their own actions.
	const onTab = $derived(tabs.some((tab) => tab.href === page.url.pathname));

	/** For an Eigentumswohnung: the WEG, its MEA and its Verwalter. */
	const condominium = $derived.by(() => {
		const property = data.property;
		if (property.kind !== 'condominium') return '';
		const parts = ['Eigentumswohnung in einer WEG'];
		if (property.ownershipShare !== null && property.ownershipShareTotal !== null) {
			parts.push(
				`Miteigentumsanteil ${formatShareOf(property.ownershipShare, property.ownershipShareTotal)}`
			);
		}
		if (property.associationManager) parts.push(`Verwalter ${property.associationManager}`);
		return ` · ${parts.join(', ')}`;
	});
</script>

<PageHeader
	title={data.property.name}
	lead="{data.property.street}, {data.property.postalCode} {data.property.city}{condominium}{data
		.property.archivedAt
		? ` · archiviert am ${formatDate(data.property.archivedAt)}`
		: ''}"
	back={{ href: '/objekte', label: 'Alle Objekte' }}
	{tabs}
>
	{#snippet actions()}
		{#if onTab && data.role !== 'viewer'}
			<a class="button secondary" href="/objekte/{data.property.id}/bearbeiten">Objekt bearbeiten</a
			>
		{/if}
		{#if create}<CreateButton {...create} data-sveltekit-reset={false} />{/if}
	{/snippet}
</PageHeader>

<Tabs {tabs} />

{@render children()}
