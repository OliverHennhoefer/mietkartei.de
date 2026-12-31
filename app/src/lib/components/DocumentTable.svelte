<script lang="ts">
	import { page } from '$app/state';
	import DocumentCostItems from './DocumentCostItems.svelte';
	import DocumentCategoryField from './DocumentCategoryField.svelte';
	import DocumentLink from './DocumentLink.svelte';
	import Field from './Field.svelte';
	import FormDialog from './FormDialog.svelte';
	import Icon from './Icon.svelte';
	import PreviewLink from './PreviewLink.svelte';
	import SortHeader from './SortHeader.svelte';
	import { formatDateTime } from '../dates';
	import {
		canInline,
		describeDocumentLinks,
		documentLinkVersion,
		documentTypeLabel,
		formatFileSize,
		linkKindLabels,
		type DocumentLinkIds,
		type DocumentLinkOptions,
		type LinkKind
	} from '../domain/documents';
	import { byDate, byNumber, byText, TableSort } from '../table-sort.svelte';

	// The list of documents on /dokumente and on a lease's Dokumente tab: name, type, size,
	// upload time, the links as text, view and download. The name opens the document's dialog
	// (?bearbeiten=<id>, the page's other parameters kept) with "Löschen". `deleteAction` is the
	// page's action that takes the hidden `documentId`; `omit` hides link kinds the page already
	// shows. With `assignAction`, the dialog also offers what the document belongs to, as selects
	// saved by that action (the page's documents inbox is assigned this way).
	type Row = DocumentLinkIds & {
		id: string;
		name: string;
		category: string | null;
		mimeType: string;
		size: number;
		createdAt: Date;
		draft?: boolean;
	};

	let {
		documents,
		options,
		deleteAction,
		assignAction,
		error,
		omit = []
	}: {
		documents: Row[];
		options: DocumentLinkOptions;
		deleteAction: string;
		assignAction?: string;
		/** Why the server refused to save the dialog. */
		error?: string;
		omit?: LinkKind[];
	} = $props();

	const selects: { kind: LinkKind; options: { id: string; label: string }[] }[] = $derived([
		{ kind: 'propertyId', options: options.properties },
		{ kind: 'unitId', options: options.units },
		{ kind: 'leaseId', options: options.leases },
		{ kind: 'tenantId', options: options.tenants },
		{ kind: 'expenseId', options: options.expenses }
	]);

	/** The page with its query, and the dialog of a document or none. */
	function withDocument(id?: string) {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- built and read once, for a link
		const query = new URLSearchParams(page.url.search);
		if (id) query.set('bearbeiten', id);
		else query.delete('bearbeiten');
		const search = query.toString();
		return `${page.url.pathname}${search ? `?${search}` : ''}`;
	}
	const sort = new TableSort<Row>({
		name: byText((document) => document.name),
		type: byText((document) => document.category ?? documentTypeLabel(document.mimeType)),
		size: byNumber((document) => document.size),
		created: byDate((document) => document.createdAt),
		links: byText((document) =>
			describeDocumentLinks(document, options, omit)
				.map((link) => link.label)
				.join(' ')
		)
	});
	const opened = $derived(
		documents.find((document) => document.id === page.url.searchParams.get('bearbeiten'))
	);
	const originalLinks = $derived(opened && documentLinkVersion(opened));
</script>

<div class="table-wrap">
	<table class="table" aria-label="Dokumente">
		<thead>
			<tr>
				<SortHeader {sort} key="name">Name</SortHeader>
				<SortHeader {sort} key="type">Art</SortHeader>
				<SortHeader {sort} key="size" class="num">Größe</SortHeader>
				<SortHeader {sort} key="created">Hochgeladen</SortHeader>
				<SortHeader {sort} key="links">Verknüpft mit</SortHeader>
				<th class="actions"><span class="visually-hidden">Aktionen</span></th>
			</tr>
		</thead>
		<tbody>
			{#each sort.rows(documents) as document (document.id)}
				{@const links = describeDocumentLinks(document, options, omit)}
				<tr>
					<td>
						<a href={withDocument(document.id)} data-sveltekit-reset="false">{document.name}</a>
					</td>
					<td>
						{#if document.category}
							<div class="category">{document.category}</div>
							<span class="muted small">{documentTypeLabel(document.mimeType)}</span>
						{:else}
							{documentTypeLabel(document.mimeType)}
						{/if}
					</td>
					<td class="num">{formatFileSize(document.size)}</td>
					<td>{formatDateTime(document.createdAt)}</td>
					<td>
						{#if document.draft}
							<a href="/betriebskosten/belege/eingang?id={encodeURIComponent(document.id)}"
								>Im Belegeingang prüfen</a
							>
						{:else if links.length === 0}
							<span class="muted">–</span>
						{:else}
							<ul class="links">
								{#each links as link (link.href)}
									<li>
										<span class="muted small">{linkKindLabels[link.kind]}</span>
										<a href={link.href}>{link.label}</a>
									</li>
								{/each}
							</ul>
						{/if}
					</td>
					<td class="actions">
						<div class="row-actions">
							{#if canInline(document.mimeType)}
								<PreviewLink
									href="/dokumente/{document.id}/herunterladen?inline=1"
									download="/dokumente/{document.id}/herunterladen"
									title={document.name}
									image={document.mimeType.startsWith('image/')}
									class="button secondary small"><Icon name="file" size={14} /> Ansehen</PreviewLink
								>
							{/if}
							<a href="/dokumente/{document.id}/herunterladen" class="button secondary small">
								<Icon name="download" size={14} /> Herunterladen
							</a>
						</div>
					</td>
				</tr>
			{/each}
		</tbody>
	</table>
</div>

{#if opened}
	{@const links = describeDocumentLinks(opened, options, omit)}
	{#key JSON.stringify([opened.id, originalLinks, opened.category])}
		<FormDialog
			title={opened.name}
			action={opened.draft ? undefined : assignAction}
			{error}
			{deleteAction}
			deleteMessage={`Dokument „${opened.name}“${(opened.costItemIds?.length ?? 0) > 1 ? ' für alle verknüpften Belege' : ''} wirklich löschen?`}
			close={withDocument()}
		>
			<input type="hidden" name="documentId" value={opened.id} />
			<dl class="details">
				{#if (!assignAction || opened.draft) && opened.category}
					<dt>Dokumentart</dt>
					<dd>{opened.category}</dd>
				{/if}
				<dt>Dateiformat</dt>
				<dd>{documentTypeLabel(opened.mimeType)}, {formatFileSize(opened.size)}</dd>
				<dt>Hochgeladen</dt>
				<dd>{formatDateTime(opened.createdAt)}</dd>
				{#if opened.draft}
					<dt>Status</dt>
					<dd>
						<a href="/betriebskosten/belege/eingang?id={encodeURIComponent(opened.id)}"
							>Im Belegeingang prüfen</a
						>
					</dd>
				{:else if !assignAction}
					{#each links as link (link.href)}
						<dt>{linkKindLabels[link.kind]}</dt>
						<dd><a href={link.href}>{link.label}</a></dd>
					{/each}
				{/if}
				<dt>Datei</dt>
				<dd><DocumentLink document={opened} /></dd>
			</dl>
			{#if assignAction && !opened.draft}
				<div class="assign form-wide">
					<input type="hidden" name="originalLinks" value={originalLinks} />
					<input type="hidden" name="originalCategory" value={opened.category ?? ''} />
					<DocumentCategoryField value={opened.category} />
					{#each selects as select (select.kind)}
						<Field label={linkKindLabels[select.kind]}>
							<select name={select.kind}>
								<option value="">Keine Verknüpfung</option>
								{#each select.options as option (option.id)}
									<option value={option.id} selected={opened[select.kind] === option.id}>
										{option.label}
									</option>
								{/each}
							</select>
						</Field>
					{/each}
					<DocumentCostItems options={options.costItems} selected={opened.costItemIds} />
				</div>
			{/if}
		</FormDialog>
	{/key}
{/if}

<style>
	.category {
		white-space: normal;
		overflow-wrap: anywhere;
	}
	.assign {
		display: grid;
		gap: 0.75rem;
		grid-template-columns: repeat(auto-fit, minmax(min(14rem, 100%), 1fr));
	}
	.links {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: 0.125rem;
	}
</style>
