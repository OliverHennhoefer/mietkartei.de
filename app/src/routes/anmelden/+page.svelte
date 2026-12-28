<script lang="ts">
	import { enhance, type SubmitFunction } from '$app/forms';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import LaunchNotice from '#lib/components/LaunchNotice.svelte';
	import PasswordField from '#lib/components/PasswordField.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const showFactor = $derived(
		Boolean(form?.factor || (data.factor && !form?.expired && !form?.locked))
	);
	const restartHref = $derived(
		`${resolve('/anmelden')}${page.url.search ? `${page.url.search}&neu=1` : '?neu=1'}`
	);

	/**
	 * After signing in, the consent page of an app is loaded as a whole document: its answer is a
	 * redirect to the app, which only that page's own CSP allows (see hooks.server.ts).
	 */
	const signIn: SubmitFunction =
		() =>
		async ({ result, update }) => {
			if (result.type === 'redirect' && result.location.startsWith('/oauth/')) {
				window.location.assign(result.location);
				return;
			}
			await update();
		};
</script>

<svelte:head>
	<title>Anmelden | mietkartei</title>
</svelte:head>

<div class="narrow">
	<h1>Anmelden</h1>
	{#if page.url.searchParams.get('passwort') === 'neu'}
		<p role="status">Das Passwort wurde geändert. Melde dich mit deinem neuen Passwort an.</p>
	{/if}
	{#if !showFactor}<p class="auth-lead">Melde dich an, um deinen Bestand zu verwalten.</p>{/if}

	{#if data.prelaunch}<LaunchNotice />{/if}

	<form method="POST" class="card" use:enhance={signIn}>
		{#if showFactor}
			{#if form?.wrongCode}<p class="error" role="alert">
					Der Code ist ungültig oder schon verwendet. Probiere einen neuen Code.
				</p>{/if}
			<label
				>Code aus der Authenticator-App
				<input
					name="code"
					autocomplete="one-time-code"
					spellcheck="false"
					maxlength="40"
					required
				/>
			</label>
			<p class="muted">
				Gib den sechsstelligen Code ein. Falls du dein Gerät verloren hast, verwende einen
				Wiederherstellungscode.
			</p>
			<div class="form-actions">
				<button type="submit">Anmeldung bestätigen</button>
				<a href={restartHref} data-sveltekit-reload>Von vorn beginnen</a>
			</div>
		{:else}
			{#if form?.expired}
				<p class="error" role="alert">Die Anmeldung ist abgelaufen. Melde dich erneut an.</p>
			{:else if form?.locked}
				<p class="error" role="alert">Zu viele Fehlversuche. Bitte warte 15 Minuten.</p>
			{:else if form?.invalid}
				<p class="error" role="alert">E-Mail-Adresse oder Passwort stimmen nicht.</p>
			{/if}
			<label>
				E-Mail-Adresse
				<input
					name="email"
					type="email"
					defaultValue={form?.email ?? ''}
					autocomplete="username"
					required
				/>
			</label>
			<PasswordField label="Passwort" name="password" autocomplete="current-password" required />
			<div class="form-actions">
				<button type="submit">Anmelden</button>
				<a href="/passwort-vergessen" class="small">Passwort vergessen?</a>
			</div>
		{/if}
	</form>
	{#if data.registration && !showFactor}
		<p class="muted">Noch kein Konto? <a href={resolve('/registrieren')}>Konto erstellen</a></p>
	{/if}
</div>
