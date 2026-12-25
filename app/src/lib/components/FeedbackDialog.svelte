<script lang="ts">
	import { page } from '$app/state';
	import { tick } from 'svelte';
	import Field from '#lib/components/Field.svelte';
	import Icon from '#lib/components/Icon.svelte';

	// The feedback form behind "Feedback" at the foot of the sidebar: a title and a description,
	// sent with technical context to the developers of mietkartei (#lib/server/feedback.ts). It
	// says where it goes and lists what goes with it, since a self-hosted instance sends it out of
	// the house. Only with JavaScript: the link that opens it is a button.
	let {
		mode,
		email,
		onclose
	}: {
		/** How the instance sends feedback; see feedbackMode. */
		mode: 'hosted' | 'demo' | 'relay';
		email?: string;
		onclose: () => void;
	} = $props();

	const TITLE_MAX = 120;
	const DESCRIPTION_MAX = 4000;

	const id = $props.id();
	let dialog = $state<HTMLDialogElement>();
	let titleInput = $state<HTMLInputElement>();
	let title = $state('');
	let description = $state('');
	let sending = $state(false);
	let error = $state('');
	let sent = $state(false);

	$effect(() => {
		const opened = dialog;
		if (!opened) return;
		tick().then(() => {
			if (!opened.isConnected || opened.matches(':modal')) return;
			opened.showModal();
			titleInput?.focus();
		});
	});

	/** What the browser adds: nothing of the page's content, only where and on what it runs. */
	function context() {
		return {
			route: page.route.id ?? undefined,
			viewport: `${window.innerWidth}×${window.innerHeight}`,
			screen: `${screen.width}×${screen.height}`,
			pixelRatio: String(Math.round(window.devicePixelRatio * 100) / 100),
			language: navigator.language,
			timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
			colorScheme:
				document.documentElement.dataset.theme === 'dark' ||
				(document.documentElement.dataset.theme === 'system' &&
					matchMedia('(prefers-color-scheme: dark)').matches)
					? 'dunkel'
					: 'hell',
			standalone: matchMedia('(display-mode: standalone)').matches ? 'ja' : 'nein'
		};
	}

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		if (sending) return;
		sending = true;
		error = '';
		try {
			const response = await fetch('/feedback', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ title, description, context: context() })
			});
			const answer = (await response.json().catch(() => ({}))) as { error?: string };
			if (response.ok) sent = true;
			else error = answer.error ?? 'Das hat nicht geklappt. Bitte versuch es später noch einmal.';
		} catch {
			error = 'Keine Verbindung. Bitte versuch es später noch einmal.';
		} finally {
			sending = false;
		}
	}
</script>

<dialog
	bind:this={dialog}
	class="form-dialog feedback-dialog mobile-fullscreen"
	aria-labelledby={id}
	{onclose}
	onclick={(event) => event.target === dialog && dialog?.close()}
>
	<div class="dialog-head">
		<h2 {id}>Feedback</h2>
		<button
			type="button"
			class="icon-button"
			aria-label="Schließen"
			title="Schließen"
			onclick={() => dialog?.close()}><Icon name="close" size={20} /></button
		>
	</div>
	{#if sent}
		<div class="sent" role="status">
			<span class="sent-icon"><Icon name="check" size={20} /></span>
			<div>
				<p class="sent-title">Danke für dein Feedback!</p>
				<p class="muted">
					{#if mode === 'demo'}
						In der Demo wird es nicht verschickt. In deinem eigenen Konto käme es bei uns an.
					{:else if mode === 'hosted'}
						Es ist bei uns angekommen. Wenn wir Fragen haben, schreiben wir dir an {email}.
					{:else}
						Es ist bei uns angekommen.
					{/if}
				</p>
			</div>
		</div>
		<div class="form-actions">
			<button type="button" onclick={() => dialog?.close()}>Schließen</button>
		</div>
	{:else}
		<p class="intro muted">Etwas fehlt, hakt oder ist unklar? Schreib es uns, wir lesen alles.</p>
		<form class="form" onsubmit={submit}>
			<div class="form-wide">
				<Field label="Titel">
					<input
						bind:this={titleInput}
						bind:value={title}
						name="title"
						required
						minlength="3"
						maxlength={TITLE_MAX}
						autocomplete="off"
						placeholder="z. B. Export als PDF fehlt"
					/>
				</Field>
			</div>
			<div class="form-wide">
				<Field label="Beschreibung">
					<textarea
						bind:value={description}
						name="description"
						required
						minlength="10"
						maxlength={DESCRIPTION_MAX}
						rows="6"
						placeholder="Was hast du gemacht, was hast du erwartet, was ist passiert?"></textarea>
				</Field>
			</div>
			<details class="form-wide what-goes">
				<summary>
					{#if mode === 'relay'}
						Geht an mietkartei.de, nicht an den Betreiber dieser Installation.
					{:else if mode === 'demo'}
						In der Demo wird nichts verschickt.
					{:else}
						Geht an das Team von mietkartei.
					{/if}
					<span class="more">Was wird mitgeschickt?</span>
				</summary>
				<p>
					Titel und Beschreibung, dazu technische Angaben, damit wir Fehler nachvollziehen können:
					App-Version, Art der Installation, die Seite (ohne Inhalte), Browser, Fenster- und
					Bildschirmgröße, ob sie als App installiert ist, Sprache, Zeitzone, Farbschema und deine
					Rolle im Konto.
					{#if mode === 'hosted'}
						Außerdem die Kennung deines Kontos und deine E-Mail-Adresse ({email}), damit wir
						antworten können.
					{:else if mode === 'relay'}
						Keine E-Mail-Adresse und keine Daten aus deinem Konto. Wenn du eine Antwort möchtest,
						schreib deine Adresse in die Beschreibung.
					{/if}
					Nie Daten aus deinen Objekten, Mietern oder Belegen.
				</p>
			</details>
			{#if error}<p class="error form-wide" role="alert">{error}</p>{/if}
			<div class="form-actions">
				<button type="submit" disabled={sending}>{sending ? 'Wird gesendet …' : 'Senden'}</button>
				<button type="button" class="secondary" onclick={() => dialog?.close()}>Abbrechen</button>
			</div>
		</form>
	{/if}
</dialog>

<style>
	.feedback-dialog {
		width: min(34rem, calc(100vw - 2rem));
	}
	.intro {
		margin: -0.5rem 0 1rem;
	}
	textarea {
		resize: vertical;
		min-height: 8rem;
	}
	.what-goes {
		font-size: var(--text-sm);
		color: var(--color-muted);
	}
	.what-goes summary {
		cursor: pointer;
	}
	.what-goes .more {
		text-decoration: underline;
		text-underline-offset: 2px;
		white-space: nowrap;
	}
	@media (max-width: 40rem) {
		.what-goes .more {
			white-space: normal;
		}
	}
	.what-goes p {
		margin: 0.5rem 0 0;
	}
	.sent {
		display: flex;
		gap: 0.75rem;
		align-items: flex-start;
		margin-bottom: 1.25rem;
	}
	.sent-icon {
		display: grid;
		place-items: center;
		flex: none;
		width: 2.25rem;
		height: 2.25rem;
		border-radius: 50%;
		background: var(--color-success-subtle);
		color: var(--color-success);
	}
	.sent p {
		margin: 0;
	}
	.sent-title {
		font-weight: 600;
		margin-bottom: 0.25rem !important;
	}
</style>
