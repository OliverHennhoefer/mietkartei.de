<script lang="ts">
	import { enhance } from '$app/forms';
	import Alert from '#lib/components/Alert.svelte';
	import Badge from '#lib/components/Badge.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import PageHeader from '#lib/components/PageHeader.svelte';
	import { parseInlineMarkdown, splitBulletItem, type ReleaseEntry } from '#lib/changelog.ts';
	import { formatDate, formatDateTime } from '#lib/dates.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	let checking = $state(false);

	const RECENT_INSTALLED = 5;
	const recentInstalled = $derived(data.installedReleases.slice(0, RECENT_INSTALLED));
	const olderInstalled = $derived(data.installedReleases.slice(RECENT_INSTALLED));
	const actionError = $derived(
		form && typeof form === 'object' && 'error' in form && typeof form.error === 'string'
			? form.error
			: null
	);

	function headingTone(title: string): 'neutral' | 'warning' | 'danger' | 'info' {
		if (title === 'Inkompatibel' || title === 'Sicherheit') return 'danger';
		if (title === 'Geändert' || title === 'Entfernt') return 'warning';
		return 'neutral';
	}
</script>

{#snippet inlineMarkdown(text: string)}
	{#each parseInlineMarkdown(text) as segment, index (index)}
		{#if segment.kind === 'bold'}<strong>{segment.text}</strong
			>{:else if segment.kind === 'code'}<code>{segment.text}</code
			>{:else if segment.kind === 'link'}<a href={segment.href} target="_blank" rel="noreferrer"
				>{segment.text}</a
			>{:else}{segment.text}{/if}
	{/each}
{/snippet}

{#snippet releaseBlock(release: ReleaseEntry, kind: 'pending' | 'installed' | 'older')}
	<article class="release-card" class:pending={kind === 'pending'}>
		<header class="release-head">
			<div class="release-title">
				<h3>Version {release.version}</h3>
				{#if kind === 'pending'}
					<span class="release-pill-new">Neu</span>
				{:else if kind === 'installed'}
					<Badge tone="success">Installiert</Badge>
				{/if}
			</div>
			<div class="release-meta">
				<time datetime={release.date}>{formatDate(release.date)}</time>
				<a
					href={release.url}
					target="_blank"
					rel="noreferrer"
					aria-label="Version {release.version} auf GitHub (neuer Tab)">GitHub</a
				>
			</div>
		</header>
		{#each release.sections as section (section.title)}
			<div class="release-section">
				<p class="release-section-heading">
					<Badge
						tone={headingTone(section.title)}
						icon={section.title === 'Inkompatibel' || section.title === 'Sicherheit'}
						>{section.title}</Badge
					>
				</p>
				<ul class="release-items">
					{#each section.items as item, itemIndex (itemIndex)}
						{@const bullet = splitBulletItem(item)}
						<li>
							{@render inlineMarkdown(bullet.text)}
							{#if bullet.subitems.length > 0}
								<ul class="release-subitems">
									{#each bullet.subitems as subitem, subIndex (subIndex)}
										<li>{@render inlineMarkdown(subitem)}</li>
									{/each}
								</ul>
							{/if}
						</li>
					{/each}
				</ul>
			</div>
		{/each}
	</article>
{/snippet}

<PageHeader title="Softwareupdates" />

<section class="update-summary" aria-label="Versionsstatus">
	<div class="summary-top">
		<div class="summary-status">
			<p class="summary-version">
				<strong>Installiert: Version {data.installedVersion}</strong>
				{#if data.pendingCount > 0}
					<span class="update-badge" aria-hidden="true">
						{data.pendingCount > 9 ? '9+' : data.pendingCount}
					</span>
				{/if}
			</p>
			<p class="muted small">
				{#if !data.checkEnabled}
					Automatische und manuelle Update-Prüfung ist über <code>UPDATE_CHECK_URL=off</code>
					ausgeschaltet.
				{:else if data.pendingCount === 1 && data.latestVersion}
					1 neue Version verfügbar (Version {data.latestVersion}).
				{:else if data.pendingCount > 1 && data.latestVersion}
					{data.pendingCount} neue Versionen seit deiner Installation (aktuell: Version {data.latestVersion}).
				{:else if data.succeededAt}
					mietkartei ist auf dem neuesten Stand.
				{:else if data.error}
					Die letzte Update-Prüfung ist fehlgeschlagen.
				{:else}
					Noch nicht nach Updates gesucht. mietkartei prüft einmal am Tag im Hintergrund.
				{/if}
			</p>
		</div>

		{#if data.checkEnabled}
			<form
				method="POST"
				action="/einstellungen/updates"
				use:enhance={() => {
					checking = true;
					return async ({ update }) => {
						try {
							await update();
						} finally {
							checking = false;
						}
					};
				}}
			>
				<button type="submit" class="button" disabled={checking}>
					<Icon name="update" size={16} />
					{checking ? 'Suche läuft …' : 'Nach Updates suchen'}
				</button>
			</form>
		{/if}
	</div>

	{#if data.succeededAt}
		<p class="muted small summary-checked">
			Zuletzt geprüft am {formatDateTime(data.succeededAt)}. Es werden dabei keine Kontodaten
			übertragen.
		</p>
	{/if}
</section>

{#if actionError}
	<Alert tone="danger">
		<p>{actionError}</p>
	</Alert>
{:else if data.error && data.attemptedAt}
	<Alert tone="warning">
		<p>
			Die letzte Update-Prüfung am {formatDateTime(data.attemptedAt)} ist fehlgeschlagen: {data.error}
		</p>
	</Alert>
{/if}

<section class="update-guide" aria-labelledby="update-guide-heading">
	<h2 id="update-guide-heading">So aktualisierst du mietkartei</h2>
	{#if data.installation === 'cloudflare'}
		<ol class="guide-steps">
			<li>
				Lade vorher unter <a href="/einstellungen/export">Einstellungen → Export</a> eine Sicherung deiner
				Daten herunter.
			</li>
			<li>
				Öffne deine Kopie von mietkartei auf GitHub, gehe auf
				<strong>Actions → Update → Run workflow</strong> und bestätige mit
				<strong>Run workflow</strong>.
			</li>
			<li>
				Cloudflare baut und startet deine Instanz danach automatisch neu. Die vollständige Anleitung
				steht in der
				<a
					href="https://docs.mietkartei.de/selbst-hosten/#aktualisieren"
					target="_blank"
					rel="noreferrer">Dokumentation</a
				>.
			</li>
		</ol>
	{:else}
		<ol class="guide-steps">
			<li>
				Sichere vorher deine Daten (unter <a href="/einstellungen/export">Einstellungen → Export</a>
				oder über den Ordner <code>/data</code>).
			</li>
			<li>
				Lade das neue Image mit
				<code>docker pull ghcr.io/oliverhennhoefer/mietkartei:stable</code> herunter und starte den
				Container mit demselben Volume (<code>/data</code>) neu. (Falls du bisher
				<code>latest</code>
				nutzt, beachte den Hinweis zum Wechsel auf <code>stable</code> in der Dokumentation.)
			</li>
			<li>
				Auf einem NAS (Unraid, Synology, QNAP) startest du das Update über die jeweilige
				Container-Oberfläche. Alle Schritte stehen in der
				<a
					href="https://docs.mietkartei.de/selbst-hosten/#mit-docker"
					target="_blank"
					rel="noreferrer">Dokumentation</a
				>.
			</li>
		</ol>
	{/if}
</section>

{#if data.pendingReleases.length > 0}
	<section class="changelog-group" aria-labelledby="pending-releases-heading">
		<h2 id="pending-releases-heading">
			Verfügbare Updates ({data.pendingReleases.length})
		</h2>
		<div class="release-list">
			{#each data.pendingReleases as release (release.version)}
				{@render releaseBlock(release, 'pending')}
			{/each}
		</div>
	</section>
{/if}

<section class="changelog-group" aria-labelledby="installed-releases-heading">
	<h2 id="installed-releases-heading">Änderungen</h2>
	<div class="release-list">
		{#each recentInstalled as release (release.version)}
			{@render releaseBlock(
				release,
				release.version === data.installedVersion ? 'installed' : 'older'
			)}
		{/each}
	</div>
	{#if olderInstalled.length > 0}
		<details class="older-releases">
			<summary>Ältere Versionen anzeigen ({olderInstalled.length})</summary>
			<div class="release-list">
				{#each olderInstalled as release (release.version)}
					{@render releaseBlock(
						release,
						release.version === data.installedVersion ? 'installed' : 'older'
					)}
				{/each}
			</div>
		</details>
	{/if}
	<p class="muted small">
		Alle Releases und Prüfsummen stehen auch auf
		<a
			href="https://github.com/OliverHennhoefer/mietkartei.de/releases"
			target="_blank"
			rel="noreferrer">GitHub</a
		>.
	</p>
</section>

<style>
	.update-summary {
		display: grid;
		gap: 0.5rem;
		padding: 1rem 1.15rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius);
		background: var(--color-subtle);
		margin-bottom: 1.25rem;
	}
	.summary-top {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem 1rem;
	}
	.summary-status {
		display: grid;
		gap: 0.25rem;
	}
	.summary-status p {
		margin: 0;
	}
	.summary-version {
		display: inline-flex;
		align-items: center;
		gap: 0.5rem;
	}
	.summary-checked {
		margin: 0;
		padding-top: 0.5rem;
		border-top: 1px solid var(--color-border);
	}
	.update-guide {
		margin-bottom: 1.5rem;
	}
	.guide-steps {
		margin: 0.5rem 0 0;
		padding-left: 1.35rem;
		display: grid;
		gap: 0.45rem;
		min-width: 0;
	}
	.guide-steps li,
	.release-items li {
		min-width: 0;
		overflow-wrap: break-word;
	}
	.update-summary code,
	.update-guide code,
	.release-items code {
		overflow-wrap: anywhere;
	}
	.changelog-group {
		margin-top: 1.5rem;
	}
	.release-list {
		display: grid;
		gap: 0.85rem;
		margin-top: 0.6rem;
		min-width: 0;
	}
	.release-card {
		padding: 0.95rem 1.1rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius);
		background: var(--color-surface);
		display: grid;
		gap: 0.7rem;
		min-width: 0;
	}
	.release-card.pending {
		border-color: light-dark(#d4d900, rgb(245 255 0 / 45%));
		box-shadow: inset 3px 0 0 var(--color-highlight);
	}
	.release-head {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		justify-content: space-between;
		gap: 0.4rem 0.75rem;
	}
	.release-title {
		display: inline-flex;
		align-items: center;
		gap: 0.5rem;
	}
	.release-title h3 {
		margin: 0;
		font-size: var(--text-base);
	}
	.release-pill-new {
		display: inline-flex;
		align-items: center;
		padding: 0.1rem 0.5rem;
		border-radius: 999px;
		background: var(--color-highlight);
		color: var(--color-highlight-text);
		box-shadow: 0 0 0 1px rgb(0 0 0 / 12%);
		font-size: var(--text-xs);
		font-weight: 600;
	}
	.release-meta {
		display: inline-flex;
		align-items: center;
		gap: 0.75rem;
		font-size: var(--text-xs);
		color: var(--color-muted);
	}
	.release-section {
		display: grid;
		gap: 0.35rem;
	}
	.release-section-heading {
		margin: 0;
	}
	.release-items {
		margin: 0;
		padding-left: 1.25rem;
		display: grid;
		gap: 0.35rem;
		font-size: var(--text-sm);
	}
	.release-subitems {
		margin: 0.35rem 0 0;
		padding-left: 1.15rem;
		display: grid;
		gap: 0.25rem;
	}
	.older-releases {
		margin-top: 0.85rem;
	}
	.older-releases summary {
		cursor: pointer;
		color: var(--color-muted);
		font-size: var(--text-sm);
		padding: 0.35rem 0;
	}
	.older-releases summary:hover {
		color: var(--color-text);
	}
	@media (max-width: 40rem) {
		.release-title,
		.release-meta {
			flex-wrap: wrap;
		}
		.release-items li {
			overflow-wrap: anywhere;
		}
	}
</style>
