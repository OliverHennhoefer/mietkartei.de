<script lang="ts">
	import appleTouchIcon from '../../../assets/brand/apple-touch-icon.png?no-inline';
	import favicon from '../../../assets/brand/favicon.svg';
	import { onMount, untrack, type Component } from 'svelte';
	import AssistantChat from '#lib/components/AssistantChat.svelte';
	import FeedbackDialog from '#lib/components/FeedbackDialog.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import SearchDialog from '#lib/components/SearchDialog.svelte';
	import SettingsDialog from '#lib/components/SettingsDialog.svelte';
	import WebsiteFooter from '#lib/components/WebsiteFooter.svelte';
	import WebsiteHeader from '#lib/components/WebsiteHeader.svelte';
	import { clearAllAssistantStorage } from '#lib/chat-actions.ts';
	import { navGroups, visibleNavGroups, type NavSection } from '#lib/navigation.ts';
	import { mobileViewport } from '#lib/mobile-viewport.ts';
	import { settingsSectionOf, settingsSections } from '#lib/settings.ts';
	import { viewerWritesOn } from '#lib/viewer-paths.ts';
	import { goto, preloadData } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import '../app.css';
	import type { LayoutProps } from './$types';
	import Subscription from './abo/+page.svelte';
	import Account from './einstellungen/konto/+page.svelte';
	import Members from './einstellungen/zugaenge/+page.svelte';
	import AiAssistants from './einstellungen/ki-assistenten/+page.svelte';
	import Export from './einstellungen/export/+page.svelte';
	import Profile from './einstellungen/profil/+page.svelte';
	import Security from './einstellungen/sicherheit/+page.svelte';
	import Calendar from './einstellungen/kalender/+page.svelte';
	import Notifications from './einstellungen/benachrichtigungen/+page.svelte';
	import DataImport from './einstellungen/datenuebernahme/+page.svelte';
	import AuditLog from './einstellungen/protokoll/+page.svelte';
	import PriceIndex from './einstellungen/vpi/+page.svelte';
	import Appearance from './einstellungen/darstellung/+page.svelte';
	import Updates from './einstellungen/updates/+page.svelte';
	import Paperless from './einstellungen/paperless/+page.svelte';
	import InboundEmail from './einstellungen/e-mail-eingang/+page.svelte';

	let { data, children }: LayoutProps = $props();
	onMount(mobileViewport);
	let open = $state(false);
	let menuButton = $state<HTMLButtonElement>();
	let accountOpen = $state(false);
	let accountButton = $state<HTMLButtonElement>();
	let accountMenu = $state<HTMLDivElement>();
	let search = $state<ReturnType<typeof SearchDialog>>();
	let feedbackOpen = $state(false);
	let feedbackButton = $state<HTMLButtonElement>();
	// The answer of the last form sent from the settings dialog; one from the page behind it is
	// not shown in the dialog.
	let settingsForm = $state<unknown>(null);
	// The tab title of the page behind the dialog, given back when the dialog closes.
	let pageTitle = { url: '', title: '' };
	let settingsRequest = 0;

	// The pages a settings section renders when it opens as a dialog over another page. Each one
	// gets the data its own load returned.
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const settingsViews: Record<string, Component<any>> = {
		'/einstellungen/profil': Profile,
		'/einstellungen/sicherheit': Security,
		'/einstellungen/darstellung': Appearance,
		'/einstellungen/zugaenge': Members,
		'/einstellungen/benachrichtigungen': Notifications,
		'/einstellungen/kalender': Calendar,
		'/einstellungen/vpi': PriceIndex,
		'/einstellungen/protokoll': AuditLog,
		'/einstellungen/export': Export,
		'/einstellungen/ki-assistenten': AiAssistants,
		'/einstellungen/datenuebernahme': DataImport,
		'/abo': Subscription,
		'/einstellungen/updates': Updates,
		'/einstellungen/paperless': Paperless,
		'/einstellungen/e-mail-eingang': InboundEmail,
		'/einstellungen/konto': Account
	};

	// The sidebar without the sections the user hid under Einstellungen › Darstellung.
	const groups = $derived(visibleNavGroups(data.hiddenNavSections));

	// The bar on a phone names the section the page belongs to, so a long page keeps its bearings.
	const section = $derived(
		navGroups.flatMap((group) => group.sections).find((item) => current(item))?.label
	);

	function current(item: NavSection): 'page' | undefined {
		const path = page.url.pathname;
		return path === item.href || path.startsWith(`${item.href}/`) ? 'page' : undefined;
	}

	// First letters of the first and last name ("Max Muster" → "MM"), else of the email address.
	const initials = $derived.by(() => {
		const words = (data.name ?? '').trim().split(/\s+/).filter(Boolean);
		if (words.length > 1) return (words[0][0] + words[words.length - 1][0]).toUpperCase();
		return (words[0] ?? data.email ?? '').slice(0, 2).toUpperCase();
	});

	function closeMenu() {
		open = false;
		menuButton?.focus();
	}

	function closeAccountMenu() {
		accountOpen = false;
		accountButton?.focus();
	}

	// The server renders the colour scheme into <html>; this keeps it current after saving it in
	// the settings or signing in as someone else without a full page load.
	$effect(() => {
		document.documentElement.dataset.theme = data.theme;
	});

	$effect(() => {
		void page.url.pathname;
		open = false;
		accountOpen = false;
	});

	function setData(element: HTMLElement, key: string, value: string | undefined) {
		if (element.dataset[key] === value) return;
		if (value === undefined) delete element.dataset[key];
		else element.dataset[key] = value;
	}

	/** Labels every body and footer cell of a table with its column heading, for the stacked rows on a phone. */
	function labelTableCells() {
		for (const table of document.querySelectorAll<HTMLTableElement>('table.table')) {
			const headings = [...(table.tHead?.rows[0]?.cells ?? [])].flatMap((cell) =>
				Array<string>(cell.colSpan).fill(
					// A sortable heading's own words, without a legend below it.
					(cell.querySelector('.sort-label') ?? cell).textContent?.trim() ?? ''
				)
			);
			for (const body of [...table.tBodies, ...(table.tFoot ? [table.tFoot] : [])]) {
				for (const row of body.rows) {
					let column = 0;
					for (const cell of row.cells) {
						// Actions and a lone button speak for themselves; an empty cell is left out, and so
						// is one that holds nothing but the dash for "none", except as the row's title.
						const action =
							cell.classList.contains('actions') ||
							cell.matches(':has(> form:only-child), :has(> button:only-child)');
						const text = cell.textContent?.trim() ?? '';
						const blank =
							(!text || (column > 0 && /^[–—-]$/.test(text))) &&
							!cell.querySelector('input, select, button, img, svg');
						const label = cell.colSpan === 1 && !action && !blank ? headings[column] : '';
						setData(cell, 'label', label || undefined);
						setData(cell, 'blank', blank ? '' : undefined);
						column += cell.colSpan;
					}
				}
			}
		}
	}

	// Tables come and go with navigation, forms and dialogs, so the labels follow every change.
	$effect(() => {
		let frame = 0;
		const observer = new MutationObserver(() => {
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(labelTableCells);
		});
		labelTableCells();
		observer.observe(document.body, { childList: true, subtree: true });
		return () => {
			cancelAnimationFrame(frame);
			observer.disconnect();
		};
	});

	const home = $derived(page.url.pathname === '/aufgaben');
	// The subscription notice stays on the start page (Aufgaben), unless writes are refused.
	const notice = $derived(
		data.notice && (home || data.notice.tone === 'danger') ? data.notice : undefined
	);
	const notices = $derived(!!notice || (home && (data.demo || data.role === 'viewer')));
	const selfHosted = $derived(!data.hosted && !data.demo);
	const sections = $derived(
		settingsSections(
			data.role,
			data.billingEnabled,
			selfHosted,
			!data.demo && data.inboundEmailEnabled
		)
	);
	// A settings page opened by its address renders the dialog itself (see SettingsFrame).
	const onSettingsPage = $derived(!!settingsSectionOf(page.url.pathname));
	// The Selbstauskunft, the viewing booking and the Mieterportal belong to the landlord, and the
	// applicant or tenant is their guest: they stand without the website's frame and bring their own
	// short footer.
	const guestPage = $derived(
		['/selbstauskunft/', '/besichtigung/', '/termin/', '/mieterportal/'].some((prefix) =>
			page.url.pathname.startsWith(prefix)
		)
	);
	const settings = $derived(onSettingsPage ? undefined : page.state.settings);
	const SettingsView = $derived(settings && settingsViews[settings.href]);

	/**
	 * Opens a settings section as a dialog over the current page: its data is loaded as for a
	 * navigation, then the address changes without leaving the page (shallow routing), so the
	 * back button closes the dialog and a reload opens the section as a page of its own.
	 */
	async function openSettings(href: string, replace: boolean) {
		// Only the latest request counts: one overtaken by another section, by closing the dialog
		// or by a navigation is dropped once its data arrives.
		const request = ++settingsRequest;
		const from = page.url.href;
		let result: Awaited<ReturnType<typeof preloadData>>;
		try {
			result = await preloadData(href);
		} catch {
			if (request !== settingsRequest || page.url.href !== from) return;
			// eslint-disable-next-line svelte/no-navigation-without-resolve -- a path from settings.ts
			await goto(href);
			return;
		}
		if (request !== settingsRequest || page.url.href !== from || (replace && !settings)) return;
		if (href !== settings?.href) settingsForm = null;
		if (!settings) pageTitle = { url: page.url.href, title: document.title };
		if (result.type === 'loaded' && result.status === 200) {
			// eslint-disable-next-line svelte/no-navigation-without-resolve -- a path from settings.ts
			await goto(href, {
				shallow: true,
				replace,
				state: { settings: { href, data: result.data } }
			});
		} else {
			// eslint-disable-next-line svelte/no-navigation-without-resolve -- a path from settings.ts
			await goto(href);
		}
	}

	/** Follows a settings link as a dialog; a click that opens a new tab stays with the browser. */
	function settingsLink(event: MouseEvent, href: string, replace: boolean) {
		accountOpen = false;
		if (
			onSettingsPage ||
			!settingsViews[href] ||
			event.button !== 0 ||
			event.metaKey ||
			event.ctrlKey ||
			event.shiftKey
		)
			return;
		event.preventDefault();
		void openSettings(href, replace);
	}

	function closeSettings() {
		settingsRequest++;
		history.back();
	}

	// A form in the dialog posts to the section's own page; once its answer is applied the
	// section's data is loaded again, the way the page itself would be after the submission.
	let seenForm = page.form;
	$effect(() => {
		const form = page.form;
		if (form === seenForm) return;
		seenForm = form;
		const open = untrack(() => settings);
		if (!open) return;
		settingsForm = form;
		void openSettings(open.href, true);
	});

	// The section's heading names the tab while the dialog is open. Once it is gone, the tab gets
	// back the title of the page behind it (unless a form led to another page), and focus goes back to the account button.
	let hadSettings = false;
	$effect(() => {
		const has = !!settings;
		if (hadSettings && !has) {
			// A setup key or single-use recovery codes must not reappear with Forward.
			settingsForm = null;
			settingsRequest++;
			if (page.url.href === pageTitle.url) document.title = pageTitle.title;
			// On a phone the account button sits in the closed drawer; the menu button stands in.
			if (accountButton?.checkVisibility()) accountButton.focus();
			else menuButton?.focus();
		}
		hadSettings = has;
	});
</script>

<svelte:head>
	<link rel="icon" href={favicon} type="image/svg+xml" />
	<!-- Added to the home screen, the app opens in a window of its own (manifest.webmanifest). -->
	<link rel="manifest" href="/manifest.webmanifest" />
	<link rel="apple-touch-icon" href={appleTouchIcon} />
	{#if data.theme === 'system'}
		<meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)" />
		<meta name="theme-color" content="#242529" media="(prefers-color-scheme: dark)" />
	{:else}
		<meta name="theme-color" content={data.theme === 'dark' ? '#242529' : '#ffffff'} />
	{/if}
	<!-- The link preview of every app page; the demo page adds its own title and description. -->
	<meta property="og:site_name" content="mietkartei" />
	<meta property="og:locale" content="de_DE" />
	<meta property="og:image" content="https://mietkartei.de/assets/social.png?v=hausverwaltung" />
	<meta property="og:image:width" content="1200" />
	<meta property="og:image:height" content="630" />
	<meta
		property="og:image:alt"
		content="mietkartei: Die Hausverwaltung für private Vermieter. Ohne Excel-Chaos: Mietkonto, Bankumsätze, Nebenkostenabrechnung, Belege und Steuer an einem Ort, daneben die Auswertung der App."
	/>
	<meta name="twitter:card" content="summary_large_image" />
</svelte:head>

<svelte:window
	onkeydown={(event) => {
		if (event.key !== 'Escape') return;
		if (accountOpen) closeAccountMenu();
		else if (open) closeMenu();
	}}
	onclick={(event) => {
		const target = event.target as Node;
		if (accountOpen && !accountMenu?.contains(target) && !accountButton?.contains(target))
			accountOpen = false;
	}}
	onresize={() => {
		if (window.matchMedia('(min-width: 60rem)').matches) open = false;
	}}
/>

{#snippet searchLink(compact = false)}
	{#if !guestPage}
		<a
			class="search-link"
			href={resolve('/suche')}
			aria-label={compact ? 'Suche im Bestand' : undefined}
			aria-haspopup={search ? 'dialog' : undefined}
			aria-keyshortcuts="Control+k Meta+k"
			title="Suche im Bestand (Strg+K oder ⌘K)"
			onclick={(event) => search?.open(event)}
			><Icon name="search" />{#if !compact}<span>Suche<span class="sr-only"> im Bestand</span></span
				><kbd aria-hidden="true">Strg K</kbd>{/if}</a
		>
	{/if}
{/snippet}

{#snippet accountLinks()}
	<a
		href={resolve('/einstellungen/profil')}
		onclick={(event) => settingsLink(event, '/einstellungen/profil', false)}
		><Icon name="settings" />Einstellungen</a
	>
	<a
		href="https://docs.mietkartei.de/"
		target="_blank"
		rel="noreferrer"
		aria-label="Hilfe und Dokumentation (neuer Tab)"
		onclick={() => (accountOpen = false)}><Icon name="help" />Hilfe</a
	>
	<form method="POST" action={resolve('/abmelden')} onsubmit={() => clearAllAssistantStorage()}>
		<button type="submit"><Icon name="logout" />Abmelden</button>
	</form>
{/snippet}

<div class="app-shell" class:authenticated={!!data.email}>
	<a class="skip-link" href="#main-content">Zum Inhalt</a>
	<!-- Signed out, the pages stand in the website's frame: its header, the way back to the homepage
	     where the pricing page has it, and its footer. -->
	{#if !data.email}
		{#if !guestPage}<WebsiteHeader />{/if}
	{:else}
		<header class="site-header">
			<div class="brand-bar">
				<button
					bind:this={menuButton}
					type="button"
					class="nav-toggle icon-button"
					aria-label={open ? 'Menü schließen' : 'Menü öffnen'}
					aria-expanded={open}
					aria-controls="site-nav"
					onclick={() => (open = !open)}
				>
					<Icon name={open ? 'close' : 'menu'} size={20} />
				</button>
				{#if section}<span class="bar-section" aria-hidden="true">{section}</span>{/if}
				{@render searchLink(true)}
			</div>
		</header>
	{/if}

	<div class="site-layout">
		{#if data.email}
			{#if open}
				<button type="button" class="nav-backdrop" aria-label="Menü schließen" onclick={closeMenu}
				></button>
			{/if}
			<nav id="site-nav" class="site-nav" class:open aria-label="Hauptnavigation">
				<div class="nav-groups">
					{@render searchLink()}
					{#each groups as group (group.label)}
						<div class="nav-group">
							<p class="nav-label">{group.label}</p>
							{#each group.sections as item (item.href)}
								{@const here = current(item)}
								<a class="nav-item" href={item.href} aria-current={here}
									><span class="nav-icon"><Icon name={item.icon} size={16} /></span><span
										class="nav-text">{item.label}</span
									>{#if here}<Icon name="chevron-right" size={16} />{/if}</a
								>
							{/each}
						</div>
					{/each}
				</div>
				<div class="nav-footer">
					<div class="account">
						<!-- "Konto" for screen readers, in front of the name and address the card shows. -->
						<button
							bind:this={accountButton}
							type="button"
							class="account-card"
							aria-expanded={accountOpen}
							aria-controls="account-menu"
							onclick={() => (accountOpen = !accountOpen)}
						>
							<span class="avatar" aria-hidden="true">{initials}</span>
							<span class="account-user">
								<span class="sr-only">Konto:</span>
								<span class="account-name" title={data.name ?? undefined}
									>{data.name ?? 'Dein Konto'}</span
								><span class="account-email" title={data.email}>{data.email}</span>
							</span>
							<span class="account-switch"><Icon name="chevrons" size={14} /></span>
						</button>
						{#if accountOpen}
							<div bind:this={accountMenu} id="account-menu" class="account-menu">
								{@render accountLinks()}
							</div>
						{/if}
						<!-- Without JavaScript the card opens nothing, so its links stand under it. -->
						<noscript>
							<div class="account-menu static">{@render accountLinks()}</div>
						</noscript>
					</div>
					<p class="nav-version">
						{#if data.feedback !== 'off'}
							<button
								bind:this={feedbackButton}
								type="button"
								class="nav-feedback"
								aria-haspopup="dialog"
								onclick={() => {
									open = false;
									feedbackOpen = true;
								}}><Icon name="message" size={13} />Feedback</button
							>
						{/if}
						{#if selfHosted && data.role === 'owner'}
							<a
								href={resolve('/einstellungen/updates')}
								class="nav-version-link"
								onclick={(event) => {
									open = false;
									settingsLink(event, '/einstellungen/updates', false);
								}}
								aria-label={data.pendingUpdates > 0
									? `Version ${__APP_VERSION__}, ${data.pendingUpdates === 1 ? '1 neues Update verfügbar' : `${data.pendingUpdates} neue Updates verfügbar`}`
									: `Version ${__APP_VERSION__}, Softwareupdates und Änderungen`}
							>
								<span>Version {__APP_VERSION__}</span>
								{#if data.pendingUpdates > 0}
									<span class="update-badge" aria-hidden="true"
										>{data.pendingUpdates > 9 ? '9+' : data.pendingUpdates}</span
									>
								{/if}
							</a>
						{:else}
							<a
								href="https://github.com/OliverHennhoefer/mietkartei.de/releases"
								target="_blank"
								rel="noreferrer"
								aria-label="Version {__APP_VERSION__}, Versionshinweise auf GitHub (neuer Tab)"
								>Version {__APP_VERSION__}</a
							>
						{/if}
					</p>
				</div>
			</nav>
		{/if}
		<!-- Viewers see forms that write without their buttons; the hook refuses them all the same.
		     Settings pages and the pages of viewer-paths.ts keep theirs, where viewers manage their
		     own sign-in, calendar link and API keys. -->
		<main
			id="main-content"
			class="site-main"
			class:read-only={data.role === 'viewer' &&
				!onSettingsPage &&
				!viewerWritesOn(page.url.pathname)}
			tabindex="-1"
			inert={open}
		>
			{#if !data.email && !guestPage}
				<a class="back-link" href="https://mietkartei.de"
					><span aria-hidden="true">←</span> Zur Startseite</a
				>
			{/if}
			{#if notices}
				<!-- The start page carries the notes; a refused write is named above every page. -->
				<div class="page-notices">
					{#if data.demo && home}
						<p class="billing-notice demo-notice" role="note">
							<span class="demo-tag">Demo</span>
							<span>Mit Beispieldaten. Nach 24 Stunden wird alles gelöscht.</span>
							<a href="https://mietkartei.de/fragen/">Häufige Fragen</a>
						</p>
					{/if}
					{#if data.role === 'viewer' && home}
						<p class="billing-notice info" role="note">
							<Icon name="info" size={16} />
							<span>Du hast Lesezugriff und kannst nichts ändern.</span>
						</p>
					{/if}
					{#if notice}
						<p class="billing-notice {notice.tone}" class:highlight={notice.highlight} role="note">
							<Icon name={notice.tone === 'info' ? 'info' : 'alert'} size={16} />
							<span>{notice.text}</span>
							<a
								href={notice.href}
								onclick={(event) => notice && settingsLink(event, notice.href, false)}>Zum Abo</a
							>
						</p>
					{/if}
				</div>
			{/if}
			{@render children()}
		</main>
	</div>
	{#if !data.email && !guestPage}<WebsiteFooter />{/if}
	{#if data.email && !guestPage}
		<SearchDialog
			bind:this={search}
			onopen={() => {
				if (accountOpen) closeAccountMenu();
				if (open) closeMenu();
			}}
		/>
	{/if}
	{#if data.assistant && data.email && !guestPage}{#key `${data.accountId}:${data.userId}`}<AssistantChat
			/>{/key}{/if}
	{#if feedbackOpen && data.feedback !== 'off'}
		<FeedbackDialog
			mode={data.feedback}
			email={data.email}
			onclose={() => {
				feedbackOpen = false;
				if (feedbackButton?.checkVisibility()) feedbackButton.focus();
				else menuButton?.focus();
			}}
		/>
	{/if}
	{#if settings && SettingsView}
		<SettingsDialog
			{sections}
			current={settings.href}
			pendingUpdates={data.pendingUpdates}
			onclose={closeSettings}
			onselect={(event, href) => settingsLink(event, href, true)}
		>
			<SettingsView data={settings.data} form={settingsForm} />
		</SettingsDialog>
	{/if}
</div>
