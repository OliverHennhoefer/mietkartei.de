<script lang="ts">
	import { tick } from 'svelte';
	import { goto, invalidateAll } from '$app/navigation';
	import { chatMarkdown } from '#lib/chat-markdown.ts';
	import Icon from '#lib/components/Icon.svelte';
	import { formatDate } from '#lib/dates.ts';
	import { expenseCategoryLabels, taskCategoryLabels } from '#lib/labels.ts';
	import { formatCents } from '#lib/money.ts';
	import type { PendingAction } from '#lib/server/assistant/tools.ts';

	// The chat assistant at the bottom right of every page of a signed-in user
	// (#lib/server/assistant): a round button that opens a panel. Before the first question it
	// says where the questions go and asks for a tick; then it answers from the documentation.
	// The chat lives only in this component, so it stays while the user moves between pages and
	// is gone after a reload. Only with JavaScript: the button is a button. Where the owner let it
	// read or change the account (Zugänge), it answers from the data too, and a change it proposes
	// shows as a card that runs only when the user confirms it.

	type Status = {
		provider?: { label: string; company: string; country: string };
		consentNeeded: boolean;
		privacyUrl: string;
		used: number;
		limit: number | null;
		demo: boolean;
		period: 'monat' | 'demo';
		role: 'help' | 'read' | 'write';
		ownKey: boolean;
	};
	type Pending = PendingAction & {
		state: 'open' | 'running' | 'done' | 'discarded' | 'failed';
		note?: string;
	};
	type Message = {
		role: 'user' | 'assistant';
		content: string;
		fixed?: boolean;
		error?: boolean;
		failed?: boolean;
		pending?: Pending;
	};

	/** Turns sent along with a question; the server takes no more. */
	const HISTORY = 8;
	const QUESTION_MAX = 1000;
	const helpSuggestions = [
		'Wie erstelle ich die Nebenkostenabrechnung?',
		'Welche Kosten darf ich umlegen?',
		'Wie importiere ich meine Kontoauszüge?'
	];
	const readSuggestions = [
		'Wer ist mit der Miete im Rückstand?',
		'Welche Fristen stehen in den nächsten Wochen an?',
		'Wie erstelle ich die Nebenkostenabrechnung?'
	];
	const writeSuggestions = [
		'Wer ist mit der Miete im Rückstand?',
		'Lege eine Aufgabe an: Rauchmelder prüfen bis Ende Januar',
		'Welche Fristen stehen in den nächsten Wochen an?'
	];
	const subtitles = {
		help: 'Aus der Dokumentation',
		read: 'Liest dein Konto',
		write: 'Ändert nach Bestätigung'
	};
	const glowTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();

	const id = $props.id();
	let open = $state(false);
	let status = $state<Status>();
	let loadError = $state('');
	let messages = $state<Message[]>([]);
	let draft = $state('');
	let sending = $state(false);
	let agreed = $state(false);
	let consenting = $state(false);
	let launcher = $state<HTMLButtonElement>();
	let panel = $state<HTMLDivElement>();
	let input = $state<HTMLTextAreaElement>();
	let log = $state<HTMLDivElement>();

	const suggestions = $derived(
		status?.role === 'write'
			? writeSuggestions
			: status?.role === 'read'
				? readSuggestions
				: helpSuggestions
	);
	const remaining = $derived(
		status && status.limit !== null ? Math.max(status.limit - status.used, 0) : null
	);

	async function load() {
		loadError = '';
		try {
			const response = await fetch('/assistent', { headers: { accept: 'application/json' } });
			if (!response.ok) throw new Error(String(response.status));
			status = (await response.json()) as Status;
		} catch {
			loadError = 'Der Assistent ist gerade nicht erreichbar.';
		}
	}

	async function show() {
		open = true;
		if (!status) await load();
		await tick();
		(input ?? panel?.querySelector<HTMLElement>('.body input, .body button, button'))?.focus();
	}

	function hide() {
		open = false;
		launcher?.focus();
	}

	async function scrollDown() {
		await tick();
		log?.scrollTo({ top: log.scrollHeight, behavior: 'smooth' });
	}

	/** Shows the start of the newest answer, so a long one is read from its top. */
	async function scrollToAnswer() {
		await tick();
		const answer = log?.querySelector<HTMLElement>('.message.assistant:last-child');
		if (!log || !answer) return;
		const top =
			answer.getBoundingClientRect().top - log.getBoundingClientRect().top + log.scrollTop - 12;
		log.scrollTo({ top, behavior: 'smooth' });
	}

	async function consent(event: SubmitEvent) {
		event.preventDefault();
		if (!agreed || consenting) return;
		consenting = true;
		loadError = '';
		try {
			const response = await fetch('/assistent/zustimmung', { method: 'POST' });
			const body = (await response.json().catch(() => ({}))) as Partial<Status> & {
				error?: string;
				message?: string;
			};
			if (!response.ok) {
				loadError =
					body.error ?? body.message ?? 'Das hat nicht geklappt. Bitte versuch es noch einmal.';
				return;
			}
			status = body as Status;
			await tick();
			input?.focus();
		} catch {
			loadError = 'Das hat nicht geklappt. Bitte versuch es noch einmal.';
		} finally {
			consenting = false;
		}
	}

	async function ask(question: string) {
		const text = question.trim();
		if (!text || sending || !status) return;
		const questionIndex = messages.length;
		messages.push({ role: 'user', content: text });
		draft = '';
		sending = true;
		void scrollDown();
		const conversation = messages
			.filter((message) => !message.error && !message.failed)
			.slice(-(HISTORY + 1))
			.map(({ role, content }) => ({ role, content }));
		try {
			const response = await fetch('/assistent', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ messages: conversation })
			});
			const body = (await response.json().catch(() => ({}))) as {
				answer?: string;
				used?: number;
				fixed?: boolean;
				error?: string;
				message?: string;
				consentNeeded?: boolean;
				pending?: Omit<Pending, 'state'>;
			};
			if (response.ok && body.answer) {
				messages.push({
					role: 'assistant',
					content: body.answer,
					fixed: body.fixed,
					pending: body.pending && { ...body.pending, state: 'open' }
				});
				if (typeof body.used === 'number') status.used = body.used;
			} else {
				messages[questionIndex].failed = true;
				if (body.consentNeeded) {
					status.consentNeeded = true;
					void load();
				}
				messages.push({
					role: 'assistant',
					content:
						body.error ??
						body.message ??
						'Das hat nicht geklappt. Bitte versuch es später noch einmal.',
					error: true
				});
			}
		} catch {
			messages[questionIndex].failed = true;
			messages.push({
				role: 'assistant',
				content: 'Keine Verbindung. Bitte versuch es später noch einmal.',
				error: true
			});
		} finally {
			sending = false;
			void scrollToAnswer();
			await tick();
			input?.focus();
		}
	}

	/** Runs or discards a change the assistant proposed; after a run the page shows the new data. */
	async function decide(pending: Pending, confirm: boolean) {
		if (pending.state !== 'open') return;
		pending.state = 'running';
		try {
			const response = await fetch('/assistent/aktion', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ id: pending.id, confirm })
			});
			const body = (await response.json().catch(() => ({}))) as {
				error?: string;
				message?: string;
			};
			if (!response.ok) {
				pending.state = 'failed';
				pending.note = body.error ?? body.message ?? 'Das hat nicht geklappt.';
				return;
			}
			pending.state = confirm ? 'done' : 'discarded';
			if (confirm) await invalidateAll();
		} catch {
			pending.state = 'open';
			pending.note = 'Keine Verbindung. Bitte versuch es noch einmal.';
		}
	}

	/** German names of the input fields a proposed change has most often; others show as they are. */
	const fieldLabels: Record<string, string> = {
		title: 'Titel',
		description: 'Beschreibung',
		note: 'Notiz',
		category: 'Kategorie',
		dueDate: 'Fällig am',
		date: 'Datum',
		amount: 'Betrag',
		associationTotal: 'Gesamtkosten (WEG)',
		repeatMonths: 'Wiederholen alle (Monate)',
		propertyId: 'Objekt',
		leaseId: 'Mietvertrag',
		splitLeaseId: 'Zweiter Mietvertrag',
		splitAmount: 'Zweiter Teilbetrag',
		rentPeriod: 'Mietmonat',
		expenseId: 'Ausgabe',
		holder: 'Kontoinhaber',
		iban: 'IBAN',
		bic: 'BIC',
		ledgerNumber: 'Kontonummer (DATEV)',
		clearLedgerNumber: 'Kontonummer entfernen',
		confirm: 'Bestätigt',
		unitId: 'Wohnung',
		tenantId: 'Mieter',
		id: 'Datensatz',
		reading: 'Zählerstand',
		meterId: 'Zähler',
		contraAccountId: 'Gegenkonto',
		splits: 'Aufteilung'
	};

	/** The fields of a proposed change, in German where known; the requestId of a retry is left out. */
	function fields(pending: PendingAction): [string, string][] {
		return Object.entries(pending.input)
			.filter(([key]) => key !== 'requestId')
			.map(([key, value]) => [fieldLabels[key] ?? key, shown(key, value, pending)]);
	}

	/** A value of a proposed change as the card shows it: amounts in euros, dates as TT.MM.JJJJ. */
	function shown(
		key: string,
		value: unknown,
		{ tool, contraAccountLabels }: PendingAction
	): string {
		// Tasks and expenses use the same key "maintenance" for different categories.
		const categoryLabels: Record<string, string> = tool.endsWith('_task')
			? taskCategoryLabels
			: expenseCategoryLabels;
		const accountLabel = (id: string) => contraAccountLabels?.[id] ?? id;
		if (key === 'contraAccountId' && typeof value === 'string') return accountLabel(value);
		if (typeof value === 'number' && (/amount/i.test(key) || key === 'associationTotal'))
			return formatCents(value);
		if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return formatDate(value);
		if (key === 'category' && typeof value === 'string') return categoryLabels[value] ?? value;
		if (key === 'splits' && Array.isArray(value)) {
			return value
				.map((item) => {
					if (!item || typeof item !== 'object') return JSON.stringify(item);
					const part = item as Record<string, unknown>;
					const amount = typeof part.amount === 'number' ? formatCents(part.amount) : '';
					const target =
						typeof part.category === 'string'
							? (categoryLabels[part.category] ?? part.category)
							: typeof part.contraAccountId === 'string'
								? accountLabel(part.contraAccountId)
								: '';
					return [target, amount].filter(Boolean).join(': ');
				})
				.join(', ');
		}
		if (typeof value === 'string') return value;
		if (typeof value === 'boolean') return value ? 'ja' : 'nein';
		return JSON.stringify(value);
	}

	function submit(event: SubmitEvent) {
		event.preventDefault();
		void ask(draft);
	}

	function keydown(event: KeyboardEvent) {
		if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
			event.preventDefault();
			void ask(draft);
		}
	}

	/**
	 * Follows a link of an answer to a page of the app and points the page out: its entry in the
	 * sidebar and its heading light up in neon for a moment. On a phone the panel closes, so
	 * the page shows.
	 */
	async function openAppLink(event: MouseEvent) {
		const link = (event.target as Element | null)?.closest<HTMLAnchorElement>('a[data-app-link]');
		if (
			!link ||
			event.button !== 0 ||
			event.metaKey ||
			event.ctrlKey ||
			event.shiftKey ||
			event.altKey
		)
			return;
		event.preventDefault();
		const path = link.getAttribute('href') ?? '/';
		if (matchMedia('(max-width: 40rem)').matches) open = false;
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- a path of the app, checked by chatMarkdown
		await goto(path);
		await tick();
		const items = [...document.querySelectorAll<HTMLAnchorElement>('.site-nav a.nav-item')];
		const item = items
			.filter((entry) => {
				const href = entry.getAttribute('href') ?? '';
				return path === href || path.startsWith(`${href}/`);
			})
			.sort(
				(a, b) => (b.getAttribute('href')?.length ?? 0) - (a.getAttribute('href')?.length ?? 0)
			)[0];
		const heading = document.querySelector<HTMLElement>('#main-content h1');
		for (const element of [item, heading]) {
			if (!element) continue;
			const previous = glowTimers.get(element);
			if (previous) clearTimeout(previous);
			element.classList.remove('assistant-glow');
			void element.offsetWidth;
			element.classList.add('assistant-glow');
			glowTimers.set(
				element,
				setTimeout(() => {
					element.classList.remove('assistant-glow');
					glowTimers.delete(element);
				}, 4000)
			);
		}
	}

	function restart() {
		messages = [];
		void tick().then(() => input?.focus());
	}
</script>

<svelte:window
	onkeydown={(event) => {
		if (open && event.key === 'Escape' && !document.querySelector('dialog[open]')) hide();
	}}
/>

<div class="chat" class:open>
	{#if open}
		<div
			class="panel"
			bind:this={panel}
			role="dialog"
			aria-labelledby="{id}-title"
			aria-modal="false"
		>
			<header class="panel-head">
				<span class="badge" aria-hidden="true"><Icon name="robot" size={18} /></span>
				<div class="titles">
					<h2 id="{id}-title">Hilfe-Assistent</h2>
					<p>{subtitles[status?.role ?? 'help']}</p>
				</div>
				{#if messages.length && !status?.consentNeeded}
					<button
						type="button"
						class="icon-button"
						aria-label="Neuer Chat"
						title="Neuer Chat"
						onclick={restart}><Icon name="plus" size={18} /></button
					>
				{/if}
				<button
					type="button"
					class="icon-button"
					aria-label="Schließen"
					title="Schließen"
					onclick={hide}><Icon name="close" size={20} /></button
				>
			</header>

			{#if !status}
				<div class="body center">
					{#if loadError}
						<p class="muted">{loadError}</p>
						<button type="button" onclick={load}>Erneut versuchen</button>
					{:else}
						<p class="muted" role="status">Lädt …</p>
					{/if}
				</div>
			{:else if status.consentNeeded && status.provider}
				<form class="body consent" onsubmit={consent}>
					<p class="consent-title">Bevor du fragst</p>
					<p>
						Damit der Assistent antworten kann, gehen deine Fragen und der bisherige Verlauf dieses
						Chats an <strong>{status.provider.company}</strong> ({status.provider.country}), den
						Anbieter des Sprachmodells {status.provider.label}.
					</p>
					<ul>
						{#if status.role === 'help'}
							<li>
								Daten aus deinem Konto, etwa Mieter, Verträge oder Zahlungen, gehen nicht mit.
							</li>
							<li>Schreib bitte keine Namen oder anderen persönlichen Angaben in deine Fragen.</li>
						{:else}
							<li>
								Für die Antwort liest der Assistent Daten aus deinem Konto, auch von Mietern, und
								schickt das Nötige mit. Das hat der Vermieter unter Zugänge freigegeben.
							</li>
							{#if status.role === 'write'}
								<li>Änderungen schlägt er nur vor. Ausgeführt wird erst, was du bestätigst.</li>
							{/if}
						{/if}
						<li>Der Chat wird nicht gespeichert. Nach dem Neuladen der Seite ist er weg.</li>
					</ul>
					{#if status.privacyUrl}
						<p>
							<a href={status.privacyUrl} target="_blank" rel="noreferrer"
								>Datenschutzhinweise zum Assistenten</a
							>
						</p>
					{/if}
					<label class="check">
						<input type="checkbox" bind:checked={agreed} />
						<span
							>Ich bin einverstanden, dass meine Fragen{status.role === 'help'
								? ''
								: ' und die dafür nötigen Daten des Kontos'} an {status.provider.company} gehen.</span
						>
					</label>
					{#if loadError}<p class="error" role="alert">{loadError}</p>{/if}
					<button type="submit" class="primary" disabled={!agreed || consenting}>Weiter</button>
					<p class="hint muted">
						Die Zustimmung gilt für dein Konto. Wechselt der Anbieter, fragen wir neu.
					</p>
				</form>
			{:else}
				<!-- Links in answers are real links; a click on one to a page of the app is taken over. -->
				<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
				<div class="body log" bind:this={log} aria-live="polite" onclick={openAppLink}>
					{#if messages.length === 0}
						<div class="welcome">
							<p>
								Hallo! Ich beantworte Fragen zur Bedienung von mietkartei und zur Vermietung, etwa
								zur Nebenkostenabrechnung oder zu Umlageschlüsseln.
							</p>
							<p class="muted">
								{#if status.role === 'write'}
									Ich sehe in deinem Konto nach und schlage Änderungen vor; ausgeführt wird erst,
									was du bestätigst.
								{:else if status.role === 'read'}
									Ich kann in deinem Konto nachsehen, ändere aber nichts.
								{:else}
									Daten aus deinem Konto sehe ich nicht. Der Kontoinhaber kann mir unter
									<a href="/einstellungen/zugaenge">Zugänge</a> erlauben, sie zu lesen; dann beantworte
									ich auch Fragen wie „Welcher Mieter ist am wenigsten profitabel?“.
								{/if}
							</p>
							<div class="suggestions">
								{#each suggestions as suggestion (suggestion)}
									<button type="button" class="suggestion" onclick={() => ask(suggestion)}
										>{suggestion}</button
									>
								{/each}
							</div>
						</div>
					{/if}
					{#each messages as message, index (index)}
						<div
							class="message {message.role}"
							class:error={message.error}
							class:fixed={message.fixed}
						>
							{#if message.role === 'user'}
								<p>{message.content}</p>
							{:else}
								{#if message.fixed}<span class="tag">Demo</span>{/if}
								<!-- eslint-disable-next-line svelte/no-at-html-tags -- chatMarkdown escapes the text first -->
								{@html chatMarkdown(message.content)}
								{#if message.pending}
									{@const pending = message.pending}
									<div
										class="proposal"
										class:destructive={pending.destructive}
										class:closed={pending.state !== 'open'}
									>
										<p class="proposal-action">
											<Icon name="check" size={14} />
											<span>{pending.actionLabel}</span>
											{#if pending.destructive}
												<span class="proposal-warn">löscht oder ersetzt Daten</span>
											{/if}
										</p>
										<p class="proposal-title">{pending.title}</p>
										<dl>
											{#each fields(pending) as [label, value] (label)}
												<dt>{label}</dt>
												<dd>{value}</dd>
											{/each}
										</dl>
										{#if pending.state === 'open' || pending.state === 'running'}
											<div class="proposal-actions">
												<button
													type="button"
													class="primary small"
													disabled={pending.state === 'running'}
													onclick={() => decide(pending, true)}>Ausführen</button
												>
												<button
													type="button"
													class="secondary small"
													disabled={pending.state === 'running'}
													onclick={() => decide(pending, false)}>Verwerfen</button
												>
											</div>
										{:else if pending.state === 'done'}
											<p class="proposal-state" role="status">Erledigt.</p>
										{:else if pending.state === 'discarded'}
											<p class="proposal-state muted" role="status">Verworfen.</p>
										{/if}
										{#if pending.note}<p class="error" role="alert">{pending.note}</p>{/if}
									</div>
								{/if}
							{/if}
						</div>
					{/each}
					{#if sending}
						<div class="message assistant typing" role="status" aria-label="Der Assistent schreibt">
							<span></span><span></span><span></span>
						</div>
					{/if}
				</div>
				<form class="composer" onsubmit={submit}>
					<textarea
						bind:this={input}
						bind:value={draft}
						onkeydown={keydown}
						rows="1"
						maxlength={QUESTION_MAX}
						placeholder="Deine Frage …"
						aria-label="Deine Frage"></textarea>
					<button
						type="submit"
						class="send"
						aria-label="Senden"
						title="Senden"
						disabled={sending || !draft.trim()}><Icon name="send" size={18} /></button
					>
				</form>
				<p class="foot muted">
					{#if remaining !== null}
						{#if status.period === 'demo'}
							Demo: noch {remaining} von {status.limit} Antworten.
						{:else}
							Noch {remaining} von {status.limit} Fragen in diesem Monat.
						{/if}
					{/if}
					KI-Antworten können Fehler enthalten.
				</p>
			{/if}
		</div>
	{/if}
	<button
		bind:this={launcher}
		type="button"
		class="launcher"
		aria-expanded={open}
		aria-label={open ? 'Hilfe-Assistent schließen' : 'Hilfe-Assistent öffnen'}
		title="Hilfe-Assistent"
		onclick={() => (open ? hide() : show())}
	>
		<Icon name={open ? 'close' : 'robot'} size={22} />
	</button>
</div>

<style>
	.chat {
		position: fixed;
		right: 1.25rem;
		bottom: 1.25rem;
		z-index: 40;
		display: flex;
		flex-direction: column;
		align-items: flex-end;
		gap: 0.75rem;
		pointer-events: none;
	}

	.chat > * {
		pointer-events: auto;
	}

	.launcher {
		display: grid;
		place-items: center;
		width: 3.25rem;
		height: 3.25rem;
		padding: 0;
		border: 0;
		border-radius: 999px;
		background: var(--color-accent);
		color: var(--color-accent-text);
		box-shadow:
			0 6px 20px rgb(0 0 0 / 18%),
			0 1px 3px rgb(0 0 0 / 12%);
		cursor: pointer;
		transition: transform 0.15s ease;
	}

	.launcher:hover {
		transform: translateY(-1px);
	}

	.launcher:focus-visible {
		outline: 3px solid var(--color-highlight);
		outline-offset: 2px;
	}

	.panel {
		display: flex;
		flex-direction: column;
		width: min(24.5rem, calc(100vw - 2.5rem));
		height: min(36rem, calc(100dvh - 7rem));
		overflow: hidden;
		border: 1px solid var(--color-border);
		border-radius: 16px;
		background: var(--color-surface);
		color: var(--color-text);
		box-shadow:
			0 18px 50px rgb(0 0 0 / 18%),
			0 2px 8px rgb(0 0 0 / 8%);
	}

	.panel-head {
		display: flex;
		align-items: center;
		gap: 0.65rem;
		padding: 0.8rem 0.6rem 0.8rem 1rem;
		border-bottom: 1px solid var(--color-border);
	}

	.badge {
		display: grid;
		flex: none;
		place-items: center;
		width: 2rem;
		height: 2rem;
		border-radius: 999px;
		background: var(--color-highlight);
		color: var(--color-highlight-text);
	}

	.titles {
		flex: 1;
		min-width: 0;
	}

	.titles h2 {
		margin: 0;
		font-size: var(--text-base);
		line-height: 1.25;
	}

	.titles p {
		margin: 0;
		color: var(--color-muted);
		font-size: var(--text-xs);
	}

	.body {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		padding: 1rem;
		font-size: var(--text-sm);
		line-height: 1.5;
	}

	.center {
		display: grid;
		place-content: center;
		justify-items: center;
		gap: 0.75rem;
		text-align: center;
	}

	.consent {
		display: flex;
		flex-direction: column;
		gap: 0.7rem;
	}

	.consent p,
	.consent ul {
		margin: 0;
	}

	.consent ul {
		display: grid;
		gap: 0.35rem;
		padding-left: 1.1rem;
		color: var(--color-muted);
	}

	.consent-title {
		font-size: var(--text-base);
		font-weight: 600;
	}

	.check {
		display: flex;
		align-items: flex-start;
		gap: 0.55rem;
		padding: 0.75rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius);
		background: var(--color-subtle);
		cursor: pointer;
	}

	.check input {
		flex: none;
		margin-top: 0.2rem;
	}

	.consent .primary {
		align-self: flex-start;
	}

	.hint {
		font-size: var(--text-xs);
	}

	.error {
		color: var(--color-danger);
	}

	.log {
		display: flex;
		flex-direction: column;
		gap: 0.65rem;
	}

	.welcome p {
		margin: 0 0 0.5rem;
	}

	.suggestions {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 0.4rem;
		margin-top: 0.75rem;
	}

	.suggestion {
		padding: 0.45rem 0.75rem;
		border: 1px solid var(--color-border);
		border-radius: 999px;
		background: var(--color-surface);
		color: var(--color-text);
		font-size: var(--text-sm);
		text-align: left;
		cursor: pointer;
	}

	.suggestion:hover {
		background: var(--color-hover);
	}

	.message {
		max-width: 88%;
		padding: 0.55rem 0.8rem;
		border-radius: 14px;
		overflow-wrap: anywhere;
	}

	.message :global(p),
	.message :global(ul),
	.message :global(ol) {
		margin: 0 0 0.5rem;
	}

	.message :global(> :last-child) {
		margin-bottom: 0;
	}

	.message :global(ul),
	.message :global(ol) {
		padding-left: 1.2rem;
	}

	.message :global(a) {
		color: inherit;
		text-decoration: underline;
		text-underline-offset: 2px;
	}

	.message :global(a.app-link) {
		text-decoration-color: var(--color-highlight);
		text-decoration-thickness: 2px;
	}

	.message :global(code) {
		padding: 0 0.25rem;
		border-radius: 4px;
		background: var(--color-hover);
		font-size: 0.92em;
	}

	.message.user {
		align-self: flex-end;
		border-bottom-right-radius: 4px;
		background: var(--color-accent);
		color: var(--color-accent-text);
		white-space: pre-wrap;
	}

	.message.user p {
		margin: 0;
	}

	.message.assistant {
		align-self: flex-start;
		border-bottom-left-radius: 4px;
		background: var(--color-subtle);
		border: 1px solid var(--color-border);
	}

	.proposal {
		margin-top: 0.6rem;
		padding: 0.6rem 0.7rem;
		border: 1px solid var(--color-highlight);
		border-radius: 10px;
		background: var(--color-surface);
		box-shadow: 0 0 0 3px color-mix(in srgb, var(--color-highlight) 25%, transparent);
	}

	.proposal.destructive {
		border-color: var(--color-danger-border);
		box-shadow: 0 0 0 3px color-mix(in srgb, var(--color-danger) 15%, transparent);
	}

	.proposal.closed {
		border-color: var(--color-border);
		box-shadow: none;
	}

	.proposal-action {
		display: flex;
		flex-wrap: wrap;
		gap: 0.35rem;
		align-items: center;
		margin: 0 0 0.25rem;
		color: var(--color-muted);
		font-size: var(--text-xs);
		font-weight: 600;
	}

	.proposal-warn {
		color: var(--color-danger);
	}

	.proposal-title {
		margin: 0 0 0.45rem;
		font-weight: 600;
	}

	.proposal dl {
		display: grid;
		grid-template-columns: auto 1fr;
		gap: 0.15rem 0.6rem;
		margin: 0 0 0.5rem;
		font-size: var(--text-sm);
	}

	.proposal dt {
		color: var(--color-muted);
	}

	.proposal dd {
		margin: 0;
	}

	.proposal-actions {
		display: flex;
		gap: 0.5rem;
	}

	.proposal-state {
		font-weight: 600;
	}

	.message.error {
		border-color: var(--color-danger-border);
		background: var(--color-danger-subtle);
		color: var(--color-danger);
	}

	.tag {
		display: inline-block;
		margin-bottom: 0.35rem;
		padding: 0.05rem 0.45rem;
		border-radius: 999px;
		background: var(--color-highlight);
		color: var(--color-highlight-text);
		font-size: var(--text-xs);
		font-weight: 600;
	}

	.typing {
		display: flex;
		gap: 0.3rem;
		padding: 0.75rem 0.9rem;
	}

	.typing span {
		width: 0.4rem;
		height: 0.4rem;
		border-radius: 999px;
		background: var(--color-muted);
		animation: blink 1.2s infinite ease-in-out;
	}

	.typing span:nth-child(2) {
		animation-delay: 0.2s;
	}

	.typing span:nth-child(3) {
		animation-delay: 0.4s;
	}

	@keyframes blink {
		0%,
		80%,
		100% {
			opacity: 0.25;
		}
		40% {
			opacity: 1;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.typing span {
			animation: none;
		}
		.launcher {
			transition: none;
		}
	}

	.composer {
		display: flex;
		align-items: flex-end;
		gap: 0.5rem;
		padding: 0.65rem 0.75rem 0.4rem;
		border-top: 1px solid var(--color-border);
	}

	.composer textarea {
		flex: 1;
		min-height: 2.5rem;
		max-height: 8rem;
		resize: none;
		field-sizing: content;
	}

	.send {
		display: grid;
		flex: none;
		place-items: center;
		width: 2.5rem;
		height: 2.5rem;
		padding: 0;
		border-radius: 999px;
	}

	.foot {
		margin: 0;
		padding: 0 0.9rem 0.65rem;
		font-size: var(--text-xs);
	}

	/* On a phone the panel takes the width of the screen and most of its height. */
	@media (max-width: 40rem), (width < 60rem) and (pointer: coarse) {
		.chat {
			right: 1rem;
			bottom: 1rem;
		}

		.chat.open {
			inset: auto 0.5rem calc(var(--keyboard-inset) + 0.5rem);
		}

		.chat.open .launcher {
			display: none;
		}

		.panel {
			width: 100%;
			height: min(40rem, calc(var(--visible-height, 100dvh) - 1rem));
			overflow-y: auto;
			overscroll-behavior: contain;
		}
		.body {
			overscroll-behavior: contain;
		}
		.composer textarea {
			min-height: var(--touch-target);
		}
		.send {
			width: var(--touch-target);
			height: var(--touch-target);
		}
	}

	@media print {
		.chat {
			display: none;
		}
	}
</style>
