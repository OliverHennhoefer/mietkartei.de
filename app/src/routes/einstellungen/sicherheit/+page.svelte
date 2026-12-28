<script lang="ts">
	import { enhance, type SubmitFunction } from '$app/forms';
	import Alert from '#lib/components/Alert.svelte';
	import PageHeader from '#lib/components/PageHeader.svelte';
	import PasswordField from '#lib/components/PasswordField.svelte';
	import { qrPath } from '#lib/domain/qr.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	// A second response must not replace the only copy of the recovery codes.
	let activating = $state(false);
	const activate: SubmitFunction = ({ cancel }) => {
		if (activating) return cancel();
		activating = true;
		return async ({ update }) => {
			try {
				await update();
			} finally {
				activating = false;
			}
		};
	};

	function setupCode(secret: string) {
		return qrPath(
			`otpauth://totp/mietkartei:${encodeURIComponent(data.email)}?secret=${secret}&issuer=mietkartei&algorithm=SHA1&digits=6&period=30`
		);
	}
</script>

<svelte:head>
	<title>Sicherheit | mietkartei</title>
</svelte:head>
<PageHeader title="Sicherheit" />

<h2>Zwei-Faktor-Authentifizierung</h2>
<p>Schütze deinen Zugang mit einer Authenticator-App. Die Einstellung gilt nur für {data.email}.</p>
{#if form?.message}<Alert tone="danger"><p>{form.message}</p></Alert>{/if}
{#if form?.disabled}<Alert tone="success"><p>Der zweite Faktor wurde deaktiviert.</p></Alert>{/if}
{#if form?.codes}
	<Alert tone="success"
		><p>
			{form.regenerated
				? 'Neue Wiederherstellungscodes wurden erstellt. Die bisherigen Codes sind ungültig.'
				: 'Der zweite Faktor ist aktiv. Andere Sitzungen wurden beendet.'}
		</p></Alert
	>
	<h3>Wiederherstellungscodes</h3>
	<p>
		Speichere die Codes jetzt getrennt von deinem Telefon. Sie werden nur einmal angezeigt. Jeder
		Code ersetzt bei der Anmeldung oder beim Ausschalten einmal den Code der App.
	</p>
	<ul class="codes">
		{#each form.codes as code (code)}
			<li><code>{code}</code></li>
		{/each}
	</ul>
	<a href="/einstellungen/sicherheit" data-sveltekit-reload>Codes gesichert</a>
{:else if data.enabled}
	<p>
		Dein zweiter Faktor ist aktiv. Verwende für jede Anmeldung einen neuen Code. Noch {data.recoveryCount}
		von 10 Wiederherstellungscodes verfügbar.
	</p>
	{#if !data.readable}
		<Alert tone="warning"
			><p>
				Der Instanzschlüssel fehlt oder wurde geändert. App-Codes funktionieren gerade nicht — nutze
				einen Wiederherstellungscode oder wende dich an den Betreiber dieser Instanz.
			</p></Alert
		>
	{/if}
	{#if data.recoveryCount <= 2}
		<Alert tone="warning"
			><p>
				{#if data.recoveryCount === 0}
					Du hast keine Wiederherstellungscodes mehr. Erstelle jetzt neue Codes, solange du noch
					Zugriff auf deine Authenticator-App hast.
				{:else}
					Du hast nur noch {data.recoveryCount === 1
						? 'einen Wiederherstellungscode'
						: `${data.recoveryCount} Wiederherstellungscodes`}. Bei Verlust des Geräts brauchst du
					zwei Codes (einen zum Anmelden und einen zum Ausschalten). Erstelle rechtzeitig neue
					Codes.
				{/if}
			</p></Alert
		>
	{/if}
	{#if data.readable || data.recoveryCount > 0}
		<details>
			<summary>Neue Wiederherstellungscodes erstellen</summary>
			<p>Deine bisherigen Wiederherstellungscodes werden ungültig.</p>
			<form method="POST" action="?/regenerate" class="card" use:enhance={activate}>
				<PasswordField
					name="password"
					label="Aktuelles Passwort"
					autocomplete="current-password"
					required
				/>
				<label
					>App-Code oder Wiederherstellungscode
					<input
						name="code"
						maxlength="40"
						autocomplete="one-time-code"
						spellcheck="false"
						required
					/>
				</label>
				<div class="form-actions">
					<button type="submit" disabled={activating}>Neue Codes erstellen</button>
				</div>
			</form>
		</details>
	{/if}
	<details>
		<summary>Zweiten Faktor ausschalten</summary>
		<p>Deine Wiederherstellungscodes werden ungültig. Andere Sitzungen werden beendet.</p>
		<form method="POST" action="?/disable" class="card" use:enhance>
			<PasswordField
				name="password"
				label="Aktuelles Passwort"
				autocomplete="current-password"
				required
			/>
			<label
				>App-Code oder Wiederherstellungscode
				<input
					name="code"
					maxlength="40"
					autocomplete="one-time-code"
					spellcheck="false"
					required
				/>
			</label>
			<div class="form-actions">
				<button type="submit" class="danger">Zweiten Faktor ausschalten</button>
			</div>
		</form>
	</details>
{:else if form?.setup}
	{@const qr = setupCode(form.setup.secret)}
	<p>
		Scanne den QR-Code mit deiner Authenticator-App und bestätige den sechsstelligen Code innerhalb
		von zehn Minuten.
	</p>
	<svg
		class="qr"
		viewBox="-4 -4 {qr.size + 8} {qr.size + 8}"
		role="img"
		aria-label="QR-Code für die Authenticator-App"
	>
		<path d={qr.path} />
	</svg>
	<details>
		<summary>Schlüssel von Hand eingeben</summary>
		<code>{form.setup.secret}</code>
	</details>
	<form method="POST" action="?/enable" class="card" use:enhance={activate}>
		<input type="hidden" name="proof" value={form.setup.proof} />
		<label
			>Sechsstelliger Code<input
				name="code"
				inputmode="numeric"
				maxlength="12"
				autocomplete="one-time-code"
				required
			/></label
		>
		<div class="form-actions">
			<button type="submit" disabled={activating}>Zweiten Faktor aktivieren</button>
			<a href="/einstellungen/sicherheit" data-sveltekit-reload>Abbrechen</a>
		</div>
	</form>
{:else if data.available}
	<p>
		Nach deinem Passwort fragt mietkartei bei jeder Anmeldung nach einem Code. Du bekommst
		zusätzlich zehn Wiederherstellungscodes. Beim Aktivieren werden deine anderen Sitzungen beendet.
	</p>
	<form method="POST" action="?/setup" class="card" use:enhance>
		<PasswordField
			name="password"
			label="Aktuelles Passwort"
			autocomplete="current-password"
			required
		/>
		<div class="form-actions"><button type="submit">Authenticator-App einrichten</button></div>
	</form>
{:else}
	<p>Der Betreiber dieser Instanz hat die Zwei-Faktor-Authentifizierung noch nicht eingerichtet.</p>
{/if}

<style>
	.qr {
		display: block;
		width: min(16rem, 100%);
		background: white;
		fill: black;
	}
	.codes {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr));
		gap: 0.5rem;
		padding: 0;
		list-style: none;
	}
	code {
		overflow-wrap: anywhere;
		user-select: all;
	}
</style>
