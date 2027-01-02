<script lang="ts">
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import Alert from '#lib/components/Alert.svelte';
	import Badge from '#lib/components/Badge.svelte';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import PreviewLink from '#lib/components/PreviewLink.svelte';
	import Statements from './Statements.svelte';
	import { dayOf, formatDate, today } from '#lib/dates.ts';
	import { contactOrder, leaseTenantName } from '#lib/domain/addressee.ts';
	import { PORTAL_MONTHS_AFTER_END, portalOpenOn } from '#lib/domain/tenant-portal.ts';
	import { qrPath } from '#lib/domain/qr.ts';
	import { formatNumber } from '#lib/format.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const viewer = $derived(data.role === 'viewer');
	// A refused enhanced form keeps its old load data, even if the lease has since ended.
	const linkError = $derived(form && 'expiryNotice' in form ? form.expiryNotice : null);
	const expiryNotice = $derived(linkError ?? data.expiryNotice);
	const linkUrl = $derived(!expiryNotice && form && 'linkUrl' in form ? (form.linkUrl ?? '') : '');
	const qr = $derived(linkUrl ? qrPath(linkUrl) : undefined);
	const names = $derived(leaseTenantName(data.lease.tenants) ?? '');
	const email = $derived(
		contactOrder(data.lease.tenants)
			.map((tenant) => tenant.email)
			.find(Boolean) ?? ''
	);
	const mail = $derived(
		linkUrl
			? `mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent(`Ihr Mieterportal für ${data.lease.unit.name}`)}&body=${encodeURIComponent(
					`Guten Tag ${names},\n\nüber diesen Link sehen Sie Ihre Betriebskostenabrechnungen, Zählerstände und Verbräuche sowie freigegebene Dokumente zu Ihrem Mietvertrag. Sie können Rückfragen stellen, Belegeinsicht anfordern, Einwendungen einreichen sowie Zählerstände und Schäden melden:\n\n${linkUrl}\n\nBitte geben Sie den Link nicht weiter.\n\nMit freundlichen Grüßen`
				)}`
			: ''
	);
	// A named action replaces the query, even without JavaScript. Keep the selected
	// version only if it was delivered to this lease.
	const statementQuery = $derived.by(() => {
		const id = page.url.searchParams.get('abrechnung');
		return data.statements.some((entry) => entry.statementId === id) ? `&abrechnung=${id}` : '';
	});
	const shared = $derived(data.documents.filter((document) => document.shared).length);

	let linkField = $state<HTMLInputElement>();
	// Reset on replacement or revocation. A pending clipboard request can outlive its link.
	let copyState = $derived<'ready' | 'copying' | 'copied' | 'manual' | null>(
		linkUrl ? 'ready' : null
	);
	async function copy(url: string) {
		copyState = 'copying';
		try {
			await navigator.clipboard.writeText(url);
			if (url === linkUrl) copyState = 'copied';
		} catch {
			if (url !== linkUrl) return;
			copyState = 'manual';
			linkField?.focus();
			linkField?.select();
		}
	}
</script>

<h2 class="visually-hidden" id="portalzugang">Mieterportal</h2>

<div class="card">
	{#if expiryNotice}
		<Alert tone={linkError ? 'danger' : 'warning'}>
			<p><strong>{expiryNotice}</strong></p>
			<p>
				Schicke Abrechnungen und Dokumente etwa per Post an die Mieter. Beantworte Rückfragen direkt
				und vereinbare bei Bedarf einen Termin zur Belegeinsicht.
			</p>
			<p>
				Änderst du das Vertragsende, können deine Antworten sowie freigegebene Dokumente und Belege
				wieder im Portal sichtbar werden.
			</p>
		</Alert>
	{:else}
		<p>
			Über einen geheimen Link sehen die Mieter ihre Betriebskostenabrechnungen (sobald du die
			Zustellung eingetragen hast) und die Dokumente, die du unten freigibst. Sie sehen auch die
			Zählerstände und den Verbrauch ihrer Einheiten während der Mietzeit. Prüfe deshalb die
			Zuordnung der Zähler. Ohne Konto können sie Rückfragen stellen, Belegeinsicht anfordern,
			Einwendungen einreichen sowie Zählerstände und Schäden melden. Du gibst den Link selbst
			weiter, etwa als QR-Code auf einem Brief, per E-Mail oder Messenger.
		</p>
		<p class="muted small">
			Der Link gilt, solange der Mietvertrag läuft, und noch {PORTAL_MONTHS_AFTER_END} Monate nach seinem
			Ende{data.openUntil ? `, also bis einschließlich ${formatDate(data.openUntil)}` : ''}. Ein
			neuer Link ersetzt den alten.
		</p>
	{/if}
	{#if linkUrl}
		<Alert tone="success">
			<p>Der Link wird nur jetzt angezeigt; kopiere oder drucke ihn gleich.</p>
			<div class="share">
				{#if qr}
					<svg viewBox="0 0 {qr.size} {qr.size}" role="img" aria-label="QR-Code des Links">
						<path d={qr.path} />
					</svg>
				{/if}
				<div>
					<p>
						<input
							bind:this={linkField}
							class="link"
							readonly
							value={linkUrl}
							aria-label="Link zum Mieterportal"
							aria-describedby={copyState === 'manual' ? 'copy-help' : undefined}
						/>
					</p>
					{#if copyState === 'manual'}
						<p id="copy-help" role="alert" class="error">
							Automatisches Kopieren ist nicht möglich. Kopiere den markierten Link über das
							Kontextmenü oder mit Strg+C (auf dem Mac mit ⌘+C).
						</p>
					{/if}
					<div class="toolbar">
						<button
							type="button"
							class="secondary"
							disabled={copyState === 'copying'}
							onclick={() => copy(linkUrl)}
							>{copyState === 'copied' ? 'Kopiert' : 'Link kopieren'}</button
						>
						<a class="button secondary" href={mail}>Als E-Mail vorbereiten</a>
						<button type="button" class="secondary" onclick={() => print()}>Drucken</button>
					</div>
					{#if data.demo && !viewer && data.link && portalOpenOn(data.lease.endDate, today())}
						<p>
							<a
								href={linkUrl}
								target="_blank"
								rel="noopener noreferrer"
								data-sveltekit-preload-data="false"
								>Mieteransicht der Demo öffnen<span class="sr-only"> (neuer Tab)</span></a
							>
						</p>
						<p class="small">
							Bleib in diesem Browser in der Demo angemeldet. Gib den Link nicht weiter.
						</p>
					{/if}
				</div>
			</div>
		</Alert>
	{:else if data.link && expiryNotice}
		<p class="muted">
			Der Link vom {formatDate(dayOf(data.link.createdAt))} ist abgelaufen. Bei einem späteren Vertragsende
			kann er wieder gültig werden. Mit „Link sperren“ verhinderst du das.
		</p>
	{:else if data.link}
		<p class="muted">Ein Link ist aktiv seit {formatDate(dayOf(data.link.createdAt))}.</p>
	{:else if form && 'revoked' in form}
		<p class="muted">Der Link ist gesperrt.</p>
	{/if}
	{#if !viewer && (!expiryNotice || data.link)}
		<div class="toolbar">
			{#if !expiryNotice}
				<form method="POST" action="?/link{statementQuery}" use:enhance>
					<button type="submit">{data.link ? 'Neuen Link erstellen' : 'Link erstellen'}</button>
				</form>
			{/if}
			{#if data.link}
				<form method="POST" action="?/revoke{statementQuery}" use:enhance>
					<button type="submit" class="secondary">Link sperren</button>
				</form>
			{/if}
		</div>
	{/if}
</div>

{#if data.statements.length}
	<Statements
		statements={data.statements}
		expired={!!expiryNotice}
		{viewer}
		notifyEmail={data.notifyEmail}
		{form}
		{statementQuery}
	/>
{/if}

<h2>Gemeldete Zählerstände</h2>
{#if data.meterReports.length === 0}
	<p class="muted">Keine offenen Meldungen.</p>
{:else}
	<div class="table-wrap">
		<table class="table" aria-label="Gemeldete Zählerstände">
			<thead>
				<tr>
					<th>Zähler</th>
					<th>Abgelesen am</th>
					<th class="num">Stand</th>
					<th>Foto</th>
					<th><span class="visually-hidden">Aktionen</span></th>
				</tr>
			</thead>
			<tbody>
				{#each data.meterReports as report (report.id)}
					<tr>
						<td>
							{report.meter}
							{#if report.note}<div class="muted small">{report.note}</div>{/if}
							{#if form && 'reportId' in form && form.reportId === report.id}
								<div class="error small">{form.message}</div>
							{/if}
						</td>
						<td>{formatDate(report.readAt)}</td>
						<td class="num">{formatNumber(report.value)} {report.unit}</td>
						<td>
							{#if report.documentId}
								<PreviewLink
									href="/dokumente/{report.documentId}/herunterladen?inline=1"
									download="/dokumente/{report.documentId}/herunterladen"
									title="Zählerfoto {report.meter}"
									image>Foto</PreviewLink
								>
							{:else}<span class="muted">–</span>{/if}
						</td>
						<td class="actions">
							{#if !viewer}
								<form method="POST" action="?/accept" use:enhance>
									<input type="hidden" name="reportId" value={report.id} />
									<button type="submit" class="small">Übernehmen</button>
								</form>
								<form method="POST" action="?/discard" use:enhance>
									<input type="hidden" name="reportId" value={report.id} />
									<button type="submit" class="small secondary">Verwerfen</button>
								</form>
							{/if}
						</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
{/if}

<h2>Schadensmeldungen</h2>
{#if data.damages.length === 0}
	<p class="muted">Noch keine. Eine Meldung erscheint als Reparatur unter Aufgaben.</p>
{:else}
	<ul class="plain">
		{#each data.damages as damage (damage.id)}
			<li>
				<a href="/aufgaben?bearbeiten={damage.id}">{damage.title}</a>
				<span class="muted small">gemeldet am {formatDate(dayOf(damage.createdAt))}</span>
				{#if damage.done}<Badge tone="success">erledigt</Badge>{:else}<Badge tone="warning"
						>offen</Badge
					>{/if}
			</li>
		{/each}
	</ul>
{/if}

<h2>Dokumente im Mieterportal</h2>
{#if data.documents.length === 0}
	<EmptyState
		title="Noch keine Dokumente zu diesem Mietvertrag"
		text={expiryNotice
			? 'Lade sie im Reiter Dokumente hoch.'
			: 'Lade sie im Reiter Dokumente hoch und gib sie hier frei.'}
	/>
{:else}
	<p class="muted">
		{#if expiryNotice}
			Die Mieter können auch freigegebene Dokumente nicht mehr im Portal abrufen.
		{:else}
			{shared === 0
				? 'Die Mieter sehen noch kein Dokument.'
				: `Die Mieter sehen ${shared === 1 ? 'ein Dokument' : `${shared} Dokumente`}.`}
			Abrechnungen erscheinen von selbst.
		{/if}
	</p>
	<ul class="plain">
		{#each data.documents as document (document.id)}
			<li class="doc-item">
				<form method="POST" action="?/share" use:enhance class="share-form">
					<input type="hidden" name="documentId" value={document.id} />
					<input type="hidden" name="shared" value={document.shared ? '0' : '1'} />
					<div class="doc-meta">
						<span>{document.name}</span>
						<span class="muted small"
							>{formatDate(dayOf(document.createdAt))}{document.fromTenant
								? ' · vom Mieter'
								: ''}</span
						>
					</div>
					<div class="share-controls">
						{#if !document.shared && !viewer && data.notifyEmail && !expiryNotice}
							<label class="inline notify small">
								<input type="checkbox" name="notifyTenant" value="1" />
								<span>Mieter per E-Mail über neue Freigabe informieren ({data.notifyEmail})</span>
							</label>
						{/if}
						<button
							type="submit"
							class="secondary small"
							disabled={viewer}
							aria-pressed={document.shared ? 'true' : 'false'}
							aria-label="{document.name} im Mieterportal zeigen"
							>{document.shared ? '✓' : '○'}</button
						>
					</div>
				</form>
				{#if form && 'documentId' in form && form.documentId === document.id}
					{#if 'notified' in form && form.notified}
						<div class="inline-feedback">
							<Alert tone="success">
								<p>Die Mieterseite wurde per E-Mail über die Freigabe informiert.</p>
							</Alert>
						</div>
					{:else if 'notifyFailed' in form && form.notifyFailed}
						<div class="inline-feedback">
							<Alert tone="danger">
								<p>
									Die Freigabe wurde gespeichert, aber die E-Mail-Benachrichtigung konnte nicht
									gesendet werden.
								</p>
							</Alert>
						</div>
					{:else if 'notifySkipped' in form && form.notifySkipped}
						<div class="inline-feedback">
							<Alert tone="warning">
								<p>
									Die Freigabe wurde gespeichert. Eine E-Mail konnte nicht gesendet werden (kein
									aktiver Link, keine E-Mail-Adresse oder kein Versandweg).
								</p>
							</Alert>
						</div>
					{/if}
				{/if}
			</li>
		{/each}
	</ul>
{/if}

<style>
	#portalzugang {
		scroll-margin-block-start: calc(var(--header-height) + 0.5rem);
	}
	.share {
		display: flex;
		flex-wrap: wrap;
		gap: 1rem;
		align-items: center;
	}
	.share svg {
		flex: none;
		width: 8rem;
		height: 8rem;
		padding: 0.5rem;
		background: #fff;
		fill: #000;
		shape-rendering: crispEdges;
	}
	.share > div {
		flex: 1 1 16rem;
		min-width: 0;
	}
	.link {
		width: 100%;
	}
	.plain {
		list-style: none;
		padding: 0;
	}
	.plain li {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
		padding: 0.35rem 0;
	}
	.plain li.doc-item {
		display: block;
		padding: 0.5rem 0;
		border-top: 1px solid var(--color-border);
	}
	.share-form {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem 1rem;
	}
	.doc-meta {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 0.25rem 0.5rem;
	}
	.share-controls {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: flex-end;
		gap: 0.5rem 0.75rem;
	}
	.notify {
		align-items: flex-start;
		min-height: 2.75rem;
		padding-block: 0.35rem;
		cursor: pointer;
	}
	.notify input {
		flex: none;
		margin-top: 0.15rem;
	}
	.inline-feedback :global(.alert) {
		margin: 0.5rem 0 0;
	}
	.actions {
		display: flex;
		gap: 0.5rem;
		justify-content: flex-end;
	}
</style>
