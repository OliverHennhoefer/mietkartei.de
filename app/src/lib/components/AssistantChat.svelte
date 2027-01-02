<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { goto, invalidateAll } from '$app/navigation';
	import { page } from '$app/state';
	import { chatMarkdown } from '#lib/chat-markdown.ts';
	import AssistantResult from '#lib/components/AssistantResult.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import {
		actionResult,
		conversation,
		deleteStoredThreads,
		deriveThreadTitle,
		fields,
		loadThreads,
		messageActions,
		parseSseEvents,
		saveThreads,
		threadStorageKey,
		upsertThread,
		type ChatThread,
		type Message,
		type Pending
	} from '#lib/chat-actions.ts';
	import {
		MAX_IMAGE_ATTACHMENTS,
		MAX_IMAGE_BASE64_TOTAL,
		MAX_PDF_ATTACHMENTS,
		MAX_PDF_TEXT_CHARS,
		type ChatAttachment,
		type ImageMimeType
	} from '#lib/server/assistant/providers.ts';
	import type { PendingAction } from '#lib/server/assistant/tools.ts';

	// The chat assistant at the bottom right of every page of a signed-in user
	// (#lib/server/assistant): a round button that opens a panel. Before the first question it
	// says where the questions go and asks for a tick; then it answers from the documentation.
	// Threads persist locally in the browser (localStorage, scoped per account and user) so
	// nothing is stored on the server and one-time secret links are stripped before saving.
	// Where the owner let it read or change the account (Zugänge), it answers from the data too,
	// streams live tool progress over SSE, accepts images/PDF text and voice dictation, and
	// presents single or multi-step action plans that run only when confirmed.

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
		accountId: string;
		userId: string;
	};

	type DraftAttachment = ChatAttachment & {
		id: string;
		previewUrl?: string;
		sizeLabel: string;
	};

	type SpeechRecognitionEventLike = {
		results: ArrayLike<ArrayLike<{ transcript: string }>>;
	};
	type SpeechRecognitionLike = {
		lang: string;
		continuous: boolean;
		interimResults: boolean;
		onresult: ((event: SpeechRecognitionEventLike) => void) | null;
		onerror: (() => void) | null;
		onend: (() => void) | null;
		start(): void;
		stop(): void;
	};
	type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

	const QUESTION_MAX = 1000;
	const MAX_PDF_PAGES = 20;
	const SECRET_PATH_PREFIXES = [
		'/mieterportal/',
		'/selbstauskunft/',
		'/besichtigung/',
		'/termin/',
		'/einladung/',
		'/passwort-zuruecksetzen/',
		'/e-mail-bestaetigen/',
		'/registrieren/',
		'/erinnerung/',
		'/oauth/'
	];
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
	let threads = $state<ChatThread[]>([]);
	let activeThreadId = $state(newThreadId());
	let historyOpen = $state(false);
	let draft = $state('');
	let attachments = $state<DraftAttachment[]>([]);
	let attachError = $state('');
	let readingAttachment = $state(false);
	let dragOver = $state(false);
	let sending = $state(false);
	let liveStatus = $state('');
	let agreed = $state(false);
	let consenting = $state(false);
	let uncheckedIds = $state<Record<string, boolean>>({});
	let speechSupported = $state(false);
	let listening = $state(false);
	let recognition: SpeechRecognitionLike | undefined;
	let launcher = $state<HTMLButtonElement>();
	let panel = $state<HTMLDivElement>();
	let input = $state<HTMLTextAreaElement>();
	let fileInput = $state<HTMLInputElement>();
	let log = $state<HTMLDivElement>();

	const storageKey = $derived(
		status?.accountId && status?.userId ? threadStorageKey(status.accountId, status.userId) : ''
	);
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
	const hasRunningAction = $derived(
		messages.some((message) => messageActions(message).some((item) => item.state === 'running'))
	);

	function newThreadId(): string {
		return typeof crypto !== 'undefined' && 'randomUUID' in crypto
			? crypto.randomUUID()
			: `chat-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
	}

	function browserStorage(): Storage | undefined {
		try {
			return typeof localStorage !== 'undefined' ? localStorage : undefined;
		} catch {
			return undefined;
		}
	}

	function getSpeechCtor(): SpeechRecognitionCtor | undefined {
		if (typeof window === 'undefined') return undefined;
		const win = window as unknown as {
			SpeechRecognition?: SpeechRecognitionCtor;
			webkitSpeechRecognition?: SpeechRecognitionCtor;
		};
		return win.SpeechRecognition ?? win.webkitSpeechRecognition;
	}

	onMount(() => {
		speechSupported = Boolean(getSpeechCtor());
		return () => {
			recognition?.stop();
			recognition = undefined;
		};
	});

	function formatThreadDate(timestamp: number): string {
		try {
			return new Intl.DateTimeFormat('de-DE', {
				day: '2-digit',
				month: '2-digit',
				hour: '2-digit',
				minute: '2-digit'
			}).format(new Date(timestamp));
		} catch {
			return '';
		}
	}

	function restoreThreads() {
		if (!storageKey || status?.consentNeeded) return;
		const stored = loadThreads(browserStorage(), storageKey);
		threads = stored;
		if (!messages.length && stored.length > 0) {
			activeThreadId = stored[0].id;
			messages = structuredClone(stored[0].messages);
		}
	}

	function persistCurrentThread() {
		if (!storageKey || status?.consentNeeded || !messages.length) return;
		const thread: ChatThread = {
			id: activeThreadId,
			title: deriveThreadTitle(messages),
			updatedAt: Date.now(),
			messages
		};
		threads = saveThreads(browserStorage(), storageKey, upsertThread(threads, thread));
	}

	function selectThread(thread: ChatThread) {
		if (sending || hasRunningAction) return;
		activeThreadId = thread.id;
		messages = structuredClone(thread.messages);
		uncheckedIds = {};
		historyOpen = false;
		void scrollDown();
		void tick().then(() => input?.focus());
	}

	function clearHistory() {
		if (sending || hasRunningAction) return;
		if (storageKey) deleteStoredThreads(browserStorage(), storageKey);
		threads = [];
		messages = [];
		activeThreadId = newThreadId();
		uncheckedIds = {};
		historyOpen = false;
		void tick().then(() => input?.focus());
	}

	async function load() {
		loadError = '';
		try {
			const response = await fetch('/assistent', { headers: { accept: 'application/json' } });
			if (!response.ok) throw new Error(String(response.status));
			status = (await response.json()) as Status;
			restoreThreads();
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
		stopDictation();
		open = false;
		historyOpen = false;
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
			restoreThreads();
			await tick();
			input?.focus();
		} catch {
			loadError = 'Das hat nicht geklappt. Bitte versuch es noch einmal.';
		} finally {
			consenting = false;
		}
	}

	function currentPageContext(): { path: string; title?: string } | undefined {
		const path = page.url.pathname;
		const lower = path.toLowerCase();
		if (
			SECRET_PATH_PREFIXES.some(
				(prefix) => lower === prefix.slice(0, -1) || lower.startsWith(prefix)
			)
		) {
			return undefined;
		}
		if (status?.role === 'help') return { path };
		const title = typeof document !== 'undefined' ? document.title.trim() : '';
		return title ? { path, title } : { path };
	}

	function imageBase64Total(list: DraftAttachment[]): number {
		return list.reduce((sum, item) => sum + (item.kind === 'image' ? item.data.length : 0), 0);
	}

	function formatSize(chars: number, unit: 'kb' | 'chars'): string {
		if (unit === 'chars') return `${chars.toLocaleString('de-DE')} Zeichen`;
		return `${Math.max(1, Math.round(chars / 1024))} KB`;
	}

	async function addFiles(fileList: FileList | File[]) {
		attachError = '';
		const files = Array.from(fileList);
		if (!files.length) return;
		readingAttachment = true;
		try {
			const pdfReader = files.some(
				(file) => file.type === 'application/pdf' || /\.pdf$/i.test(file.name)
			)
				? await import('#lib/pdf-reader.ts')
				: undefined;
			for (const file of files) {
				const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
				if (isPdf) {
					const pdfCount = attachments.filter((item) => item.kind === 'pdf').length;
					if (pdfCount >= MAX_PDF_ATTACHMENTS) {
						attachError = `Du kannst höchstens ${MAX_PDF_ATTACHMENTS} PDFs pro Nachricht anhängen.`;
						break;
					}
					try {
						const text = await pdfReader!.withPdf(
							file,
							async (doc) => {
								const collected: string[] = [];
								let used = 0;
								for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber++) {
									const pdfPage = await doc.getPage(pageNumber);
									try {
										const { lines } = await pdfReader!.extractPageLines(pdfPage, pageNumber);
										for (const line of lines) {
											if (used >= MAX_PDF_TEXT_CHARS) break;
											collected.push(line.text);
											used += line.text.length + 1;
										}
									} finally {
										pdfPage.cleanup();
									}
									if (used >= MAX_PDF_TEXT_CHARS) break;
								}
								return collected.join('\n').slice(0, MAX_PDF_TEXT_CHARS).trim();
							},
							{
								maxPages: MAX_PDF_PAGES,
								maxPagesMessage: `Bitte wähle eine PDF mit höchstens ${MAX_PDF_PAGES} Seiten.`
							}
						);
						if (!text) {
							attachError =
								'Die PDF enthält keinen lesbaren Text. Hänge sie stattdessen als Foto an.';
							continue;
						}
						attachments.push({
							id: newThreadId(),
							kind: 'pdf',
							name: file.name || 'Dokument.pdf',
							text,
							sizeLabel: formatSize(text.length, 'chars')
						});
					} catch (err) {
						attachError =
							err instanceof Error
								? err.message
								: 'Die PDF konnte im Browser nicht gelesen werden.';
					}
					continue;
				}
				if (file.type !== 'image/jpeg' && file.type !== 'image/png' && file.type !== 'image/webp') {
					attachError = 'Bitte wähle ein JPEG-, PNG- oder WebP-Bild oder eine PDF-Datei.';
					continue;
				}
				const imageCount = attachments.filter((item) => item.kind === 'image').length;
				if (imageCount >= MAX_IMAGE_ATTACHMENTS) {
					attachError = `Du kannst höchstens ${MAX_IMAGE_ATTACHMENTS} Bilder pro Nachricht anhängen.`;
					break;
				}
				try {
					const { renderImageToCanvas } = await import('#lib/pdf-reader.ts');
					const canvas = await renderImageToCanvas(file, { maxSide: 1600 });
					let mimeType: ImageMimeType =
						file.type === 'image/png' || file.type === 'image/webp' ? file.type : 'image/jpeg';
					let dataUrl = canvas.toDataURL(mimeType, 0.84);
					if (mimeType === 'image/png' && dataUrl.length > 1_400_000) {
						mimeType = 'image/jpeg';
						dataUrl = canvas.toDataURL(mimeType, 0.82);
					}
					const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
					if (imageBase64Total(attachments) + base64.length > MAX_IMAGE_BASE64_TOTAL) {
						attachError = 'Die angehängten Bilder sind zusammen zu groß (max. 3 MB).';
						continue;
					}
					attachments.push({
						id: newThreadId(),
						kind: 'image',
						name: file.name || 'Bild.jpg',
						mimeType,
						data: base64,
						previewUrl: dataUrl,
						sizeLabel: formatSize(Math.floor((base64.length * 3) / 4), 'kb')
					});
				} catch {
					attachError = 'Das Bild konnte im Browser nicht verarbeitet werden.';
				}
			}
		} finally {
			readingAttachment = false;
			if (fileInput) fileInput.value = '';
		}
	}

	function removeAttachment(attachmentId: string) {
		attachments = attachments.filter((item) => item.id !== attachmentId);
		attachError = '';
	}

	function onFilePick(event: Event) {
		const target = event.currentTarget as HTMLInputElement;
		if (target.files) void addFiles(target.files);
	}

	function onPaste(event: ClipboardEvent) {
		const items = Array.from(event.clipboardData?.items ?? []);
		const imageFiles = items
			.filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
			.map((item) => item.getAsFile())
			.filter((file): file is File => Boolean(file));
		if (imageFiles.length) {
			event.preventDefault();
			void addFiles(imageFiles);
		}
	}

	function onDragOver(event: DragEvent) {
		if (!status || status.consentNeeded) return;
		event.preventDefault();
		dragOver = true;
	}

	function onDragLeave(event: DragEvent) {
		if (
			panel &&
			event.currentTarget === panel &&
			!panel.contains(event.relatedTarget as Node | null)
		) {
			dragOver = false;
		}
	}

	function onDrop(event: DragEvent) {
		if (!status || status.consentNeeded) return;
		event.preventDefault();
		dragOver = false;
		if (event.dataTransfer?.files?.length) void addFiles(event.dataTransfer.files);
	}

	function stopDictation() {
		if (recognition) {
			try {
				recognition.stop();
			} catch {
				// Ignore stop errors when already inactive.
			}
			recognition = undefined;
		}
		listening = false;
	}

	function toggleDictation() {
		if (listening) {
			stopDictation();
			return;
		}
		const Ctor = getSpeechCtor();
		if (!Ctor) return;
		const instance = new Ctor();
		instance.lang = 'de-DE';
		instance.continuous = false;
		instance.interimResults = false;
		instance.onresult = (event) => {
			const parts: string[] = [];
			for (let i = 0; i < event.results.length; i++) {
				const transcript = event.results[i][0]?.transcript?.trim();
				if (transcript) parts.push(transcript);
			}
			if (parts.length) {
				const joined = parts.join(' ');
				draft = (draft ? `${draft.trimEnd()} ${joined}` : joined).slice(0, QUESTION_MAX);
			}
		};
		instance.onerror = () => {
			stopDictation();
		};
		instance.onend = () => {
			listening = false;
			recognition = undefined;
		};
		recognition = instance;
		listening = true;
		try {
			instance.start();
		} catch {
			stopDictation();
		}
	}

	function applyProposalList(list: PendingAction[] | undefined, single: PendingAction | undefined) {
		const raw = list?.length ? list : single ? [single] : [];
		if (!raw.length) return {};
		const wrapped: Pending[] = raw.map((item) => ({ ...item, state: 'open' as const }));
		return wrapped.length === 1
			? { pending: wrapped[0] }
			: { pending: wrapped[0], pendingActions: wrapped };
	}

	async function ask(question: string) {
		stopDictation();
		const text = question.trim();
		const sentAttachments: ChatAttachment[] = attachments.map((item) =>
			item.kind === 'image'
				? { kind: 'image', name: item.name, mimeType: item.mimeType, data: item.data }
				: { kind: 'pdf', name: item.name, text: item.text }
		);
		const attachmentNames = attachments.map((item) => item.name);
		if ((!text && !sentAttachments.length) || sending || readingAttachment || !status) return;
		const displayText = text || 'Bitte werte den angehängten Inhalt aus.';
		const questionIndex = messages.length;
		messages.push({
			role: 'user',
			content: displayText,
			...(attachmentNames.length ? { attachmentNames } : {})
		});
		draft = '';
		attachments = [];
		attachError = '';
		sending = true;
		liveStatus = 'Denke nach …';
		void scrollDown();
		let streamingIndex = -1;
		try {
			const headers: Record<string, string> = {
				'content-type': 'application/json',
				accept: 'text/event-stream, application/json'
			};
			if (sentAttachments.length) headers['x-assistant-attachments'] = '1';
			const response = await fetch('/assistent', {
				method: 'POST',
				headers,
				body: JSON.stringify({
					messages: conversation(messages, sentAttachments.length ? sentAttachments : undefined),
					context: currentPageContext()
				})
			});
			const contentType = response.headers.get('content-type') ?? '';
			if (response.ok && contentType.includes('text/event-stream') && response.body) {
				const reader = response.body.getReader();
				const decoder = new TextDecoder();
				let buffer = '';
				let gotTerminalEvent = false;
				const handleFrame = (frame: { event: string; data: unknown }) => {
					const data = (frame.data ?? {}) as {
						label?: string;
						text?: string;
						answer?: string;
						used?: number;
						fixed?: boolean;
						pending?: PendingAction;
						pendingActions?: PendingAction[];
						error?: string;
						consentNeeded?: boolean;
					};
					if (frame.event === 'status' && typeof data.label === 'string') {
						liveStatus = data.label;
					} else if (frame.event === 'delta' && typeof data.text === 'string') {
						if (streamingIndex === -1) {
							streamingIndex = messages.length;
							messages.push({ role: 'assistant', content: data.text });
							void scrollToAnswer();
						} else {
							messages[streamingIndex].content += data.text;
						}
					} else if (frame.event === 'done') {
						gotTerminalEvent = true;
						const proposalFields = applyProposalList(data.pendingActions, data.pending);
						if (streamingIndex === -1) {
							messages.push({
								role: 'assistant',
								content: data.answer ?? '',
								fixed: data.fixed,
								...proposalFields
							});
						} else {
							messages[streamingIndex].content = data.answer ?? messages[streamingIndex].content;
							messages[streamingIndex].fixed = data.fixed;
							Object.assign(messages[streamingIndex], proposalFields);
						}
						if (typeof data.used === 'number' && status) status.used = data.used;
					} else if (frame.event === 'error') {
						gotTerminalEvent = true;
						if (streamingIndex !== -1) {
							messages.splice(streamingIndex, 1);
							streamingIndex = -1;
						}
						messages[questionIndex].failed = true;
						if (data.consentNeeded && status) {
							status.consentNeeded = true;
							void load();
						}
						messages.push({
							role: 'assistant',
							content: data.error ?? 'Das hat nicht geklappt. Bitte versuch es später noch einmal.',
							error: true
						});
					}
				};
				for (;;) {
					const { done, value } = await reader.read();
					if (done) break;
					buffer += decoder.decode(value, { stream: true });
					const parsed = parseSseEvents(buffer);
					buffer = parsed.rest;
					for (const frame of parsed.events) handleFrame(frame);
				}
				buffer += decoder.decode();
				if (buffer.trim()) {
					for (const frame of parseSseEvents(`${buffer}\n\n`).events) handleFrame(frame);
				}
				if (!gotTerminalEvent) {
					messages[questionIndex].failed = true;
					messages.push({
						role: 'assistant',
						content: 'Die Antwort wurde unterbrochen. Bitte versuch es noch einmal.',
						error: true
					});
				}
			} else {
				const body = (await response.json().catch(() => ({}))) as {
					answer?: string;
					used?: number;
					fixed?: boolean;
					error?: string;
					message?: string;
					consentNeeded?: boolean;
					pending?: PendingAction;
					pendingActions?: PendingAction[];
				};
				if (response.ok && body.answer) {
					messages.push({
						role: 'assistant',
						content: body.answer,
						fixed: body.fixed,
						...applyProposalList(body.pendingActions, body.pending)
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
			}
		} catch {
			if (streamingIndex !== -1) messages.splice(streamingIndex, 1);
			messages[questionIndex].failed = true;
			messages.push({
				role: 'assistant',
				content: 'Keine Verbindung. Bitte versuch es später noch einmal.',
				error: true
			});
		} finally {
			sending = false;
			liveStatus = '';
			persistCurrentThread();
			void scrollToAnswer();
			await tick();
			input?.focus();
		}
	}

	/** Runs or discards a single change the assistant proposed; after a run the page shows the new data. */
	async function decide(pending: Pending, confirm: boolean) {
		if (pending.state !== 'open') return;
		pending.state = 'running';
		try {
			const response = await fetch('/assistent/aktion', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ id: pending.id, confirm })
			});
			const body = (await response.json()) as {
				ok?: boolean;
				result?: string;
				error?: string;
				message?: string;
			};
			if (!response.ok || !body.ok) {
				pending.state = 'failed';
				pending.note = body.error ?? body.message ?? 'Das hat nicht geklappt.';
				persistCurrentThread();
				return;
			}
			pending.state = confirm ? 'done' : 'discarded';
			if (confirm) pending.result = actionResult(pending.tool, body.result, location.origin);
		} catch {
			pending.state = 'failed';
			pending.note = 'Keine Antwort erhalten. Prüfe in der App, ob die Änderung ausgeführt wurde.';
			persistCurrentThread();
			return;
		}
		persistCurrentThread();
		// A failed refresh must never reopen a confirmed action or hide a newly issued link.
		if (confirm) {
			try {
				await invalidateAll();
			} catch {
				pending.note = 'Die Ansicht konnte nicht aktualisiert werden.';
			}
		}
	}

	/** Runs checked actions or discards all open steps in a multi-step action plan sequentially. */
	async function decideBatch(actions: Pending[], discardAll: boolean) {
		const openActions = actions.filter((item) => item.state === 'open');
		if (!openActions.length) return;
		const payload = openActions.map((item) => ({
			id: item.id,
			confirm: !discardAll && !uncheckedIds[item.id]
		}));
		for (const item of openActions) item.state = 'running';
		let ranAnyConfirmed = false;
		try {
			const response = await fetch('/assistent/aktion', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ actions: payload })
			});
			const body = (await response.json()) as {
				ok?: boolean;
				error?: string;
				message?: string;
				results?: { id: string; ok: boolean; result?: string; error?: string }[];
			};
			if (!response.ok || !body.ok || !Array.isArray(body.results)) {
				const note = body.error ?? body.message ?? 'Das hat nicht geklappt.';
				for (const item of openActions) {
					item.state = 'failed';
					item.note = note;
				}
				persistCurrentThread();
				return;
			}
			const byId = new Map(body.results.map((entry) => [entry.id, entry]));
			for (const entry of payload) {
				const item = openActions.find((candidate) => candidate.id === entry.id);
				if (!item) continue;
				const outcome = byId.get(entry.id);
				if (!outcome || !outcome.ok) {
					item.state = 'failed';
					item.note = outcome?.error ?? 'Das hat nicht geklappt.';
				} else if (entry.confirm) {
					item.state = 'done';
					item.result = actionResult(item.tool, outcome.result, location.origin);
					ranAnyConfirmed = true;
				} else {
					item.state = 'discarded';
				}
			}
		} catch {
			for (const item of openActions) {
				item.state = 'failed';
				item.note = 'Keine Antwort erhalten. Prüfe in der App, welche Schritte ausgeführt wurden.';
			}
			persistCurrentThread();
			return;
		}
		persistCurrentThread();
		if (ranAnyConfirmed) {
			try {
				await invalidateAll();
			} catch {
				const last = openActions.findLast((item) => item.state === 'done');
				if (last) last.note = 'Die Ansicht konnte nicht aktualisiert werden.';
			}
		}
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
		if (sending || hasRunningAction) return;
		messages = [];
		activeThreadId = newThreadId();
		attachments = [];
		attachError = '';
		uncheckedIds = {};
		historyOpen = false;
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
			class={['panel', { 'drag-over': dragOver }]}
			bind:this={panel}
			role="dialog"
			tabindex="-1"
			aria-labelledby="{id}-title"
			aria-modal="false"
			ondragover={onDragOver}
			ondragleave={onDragLeave}
			ondrop={onDrop}
		>
			<header class="panel-head">
				<span class="badge" aria-hidden="true"><Icon name="robot" size={18} /></span>
				<div class="titles">
					<h2 id="{id}-title">Hilfe-Assistent</h2>
					<p>{subtitles[status?.role ?? 'help']}</p>
				</div>
				{#if status && !status.consentNeeded}
					{#if threads.length > 0}
						<button
							type="button"
							class="icon-button"
							aria-label="Chat-Verlauf"
							aria-expanded={historyOpen}
							title="Chat-Verlauf"
							disabled={sending || hasRunningAction}
							onclick={() => (historyOpen = !historyOpen)}><Icon name="history" size={18} /></button
						>
					{/if}
					{#if messages.length}
						<button
							type="button"
							class="icon-button"
							aria-label="Neuer Chat"
							title="Neuer Chat"
							disabled={sending || hasRunningAction}
							onclick={restart}><Icon name="plus" size={18} /></button
						>
					{/if}
				{/if}
				<button
					type="button"
					class="icon-button"
					aria-label="Schließen"
					title="Schließen"
					onclick={hide}><Icon name="close" size={20} /></button
				>
			</header>

			{#snippet singleProposal(pending: Pending)}
				<div
					class={[
						'proposal',
						{ destructive: pending.destructive, closed: pending.state !== 'open' }
					]}
				>
					<p class="proposal-action">
						<Icon name="check" size={14} />
						<span>{pending.actionLabel}</span>
						{#if pending.destructive}
							<span class="proposal-warn">{pending.warning ?? 'Löscht oder ersetzt Daten.'}</span>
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
						{#if pending.result}
							<AssistantResult result={pending.result} />
						{/if}
					{:else if pending.state === 'discarded'}
						<p class="proposal-state muted" role="status">Verworfen.</p>
					{/if}
					{#if pending.note}<p class="error" role="alert">{pending.note}</p>{/if}
				</div>
			{/snippet}

			{#snippet planCard(actions: Pending[])}
				<div
					class={[
						'proposal plan',
						{
							closed:
								actions.every((item) => item.state !== 'open') &&
								actions.every((item) => item.state !== 'running')
						}
					]}
				>
					<p class="proposal-action">
						<Icon name="list" size={14} />
						<span>Aktionsplan ({actions.length} Schritte)</span>
					</p>
					<ol class="plan-list">
						{#each actions as step, stepIndex (step.id)}
							<li class={['plan-step', { destructive: step.destructive }]}>
								<label class="plan-check">
									<input
										type="checkbox"
										checked={!uncheckedIds[step.id]}
										disabled={step.state !== 'open'}
										onchange={(event) => {
											const checked = (event.currentTarget as HTMLInputElement).checked;
											uncheckedIds = { ...uncheckedIds, [step.id]: !checked };
										}}
									/>
									<span class="plan-step-body">
										<span class="plan-step-head">
											<strong>{stepIndex + 1}. {step.actionLabel}</strong>
											{#if step.destructive}
												<span class="proposal-warn"
													>{step.warning ?? 'Löscht oder ersetzt Daten.'}</span
												>
											{/if}
										</span>
										<span class="proposal-title">{step.title}</span>
									</span>
								</label>
								<details class="plan-details">
									<summary>Details</summary>
									<dl>
										{#each fields(step) as [label, value] (label)}
											<dt>{label}</dt>
											<dd>{value}</dd>
										{/each}
									</dl>
								</details>
								{#if step.state === 'done'}
									<p class="proposal-state" role="status">Erledigt.</p>
									{#if step.result}
										<AssistantResult result={step.result} />
									{/if}
								{:else if step.state === 'discarded'}
									<p class="proposal-state muted" role="status">Verworfen.</p>
								{:else if step.state === 'running'}
									<p class="proposal-state muted" role="status">Wird ausgeführt …</p>
								{/if}
								{#if step.note}<p class="error" role="alert">{step.note}</p>{/if}
							</li>
						{/each}
					</ol>
					{#if actions.some((item) => item.state === 'open' || item.state === 'running')}
						<div class="proposal-actions">
							<button
								type="button"
								class="primary small"
								disabled={actions.some((item) => item.state === 'running') ||
									actions.filter((item) => item.state === 'open' && !uncheckedIds[item.id])
										.length === 0}
								onclick={() => decideBatch(actions, false)}>Ausgewählte ausführen</button
							>
							<button
								type="button"
								class="secondary small"
								disabled={actions.some((item) => item.state === 'running')}
								onclick={() => decideBatch(actions, true)}>Alle verwerfen</button
							>
						</div>
					{/if}
				</div>
			{/snippet}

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
								schickt das Nötige sowie den Pfad und Titel der aktuellen Seite mit (ohne geheime
								Links). Das hat der Vermieter unter Zugänge freigegeben.
							</li>
							{#if status.role === 'write'}
								<li>
									Änderungen oder Aktionspläne schlägt er nur vor. Ausgeführt wird erst, was du
									auswählst und bestätigst.
								</li>
							{/if}
						{/if}
						<li>
							Anhänge (Bilder oder lokal im Browser ausgelesener PDF-Text) gehen nur mit deiner
							Frage an den Anbieter.
						</li>
						<li>
							Verläufe werden nur lokal in deinem Browser gespeichert (nicht auf dem Server).
							Einmalige Zugangslinks werden dabei ausgelassen.
						</li>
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
				{#if historyOpen}
					<div class="thread-drawer" aria-label="Gespeicherte Chats">
						<div class="thread-list">
							{#each threads as thread (thread.id)}
								<button
									type="button"
									class={['thread-item', { active: thread.id === activeThreadId }]}
									onclick={() => selectThread(thread)}
								>
									<span class="thread-title">{thread.title}</span>
									<span class="thread-meta muted">{formatThreadDate(thread.updatedAt)}</span>
								</button>
							{/each}
						</div>
						<button type="button" class="secondary small thread-clear" onclick={clearHistory}>
							<Icon name="trash" size={14} />Verlauf löschen
						</button>
					</div>
				{/if}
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
									Ich sehe in deinem Konto nach und schlage Änderungen oder ganze Aktionspläne vor;
									ausgeführt wird erst, was du bestätigst.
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
								{#if message.attachmentNames?.length}
									<p class="user-attachments">
										{#each message.attachmentNames as name (name)}
											<span class="att-badge"><Icon name="paperclip" size={12} />{name}</span>
										{/each}
									</p>
								{/if}
								<p>{message.content}</p>
							{:else}
								{#if message.fixed}<span class="tag">Demo</span>{/if}
								<!-- eslint-disable-next-line svelte/no-at-html-tags -- chatMarkdown escapes the text first -->
								{@html chatMarkdown(message.content)}
								{#if messageActions(message).length === 1}
									{@render singleProposal(messageActions(message)[0])}
								{:else if messageActions(message).length > 1}
									{@render planCard(messageActions(message))}
								{/if}
							{/if}
						</div>
					{/each}
					{#if sending}
						<div
							class="message assistant typing"
							role="status"
							aria-label={liveStatus || 'Der Assistent schreibt'}
						>
							<span class="dots" aria-hidden="true"><span></span><span></span><span></span></span>
							{#if liveStatus}<span class="typing-label">{liveStatus}</span>{/if}
						</div>
					{/if}
				</div>
				{#if attachments.length || attachError}
					<div class="attachment-bar">
						{#each attachments as item (item.id)}
							<span class="attachment-chip">
								{#if item.previewUrl}
									<img src={item.previewUrl} alt="" />
								{:else}
									<Icon name="file" size={14} />
								{/if}
								<span class="chip-name">{item.name}</span>
								<span class="muted chip-size">{item.sizeLabel}</span>
								<button
									type="button"
									class="chip-remove"
									aria-label="{item.name} entfernen"
									onclick={() => removeAttachment(item.id)}><Icon name="close" size={12} /></button
								>
							</span>
						{/each}
						{#if attachError}<p class="error attach-error" role="alert">{attachError}</p>{/if}
					</div>
				{/if}
				<form class="composer" onsubmit={submit}>
					<input
						bind:this={fileInput}
						type="file"
						accept="image/jpeg,image/png,image/webp,application/pdf"
						multiple
						hidden
						onchange={onFilePick}
					/>
					<button
						type="button"
						class="tool-button"
						aria-label="Bild oder PDF anhängen"
						title="Bild oder PDF anhängen"
						disabled={sending || readingAttachment}
						onclick={() => fileInput?.click()}><Icon name="paperclip" size={18} /></button
					>
					<textarea
						bind:this={input}
						bind:value={draft}
						onkeydown={keydown}
						onpaste={onPaste}
						rows="1"
						maxlength={QUESTION_MAX}
						placeholder={readingAttachment ? 'Datei wird gelesen …' : 'Deine Frage …'}
						aria-label="Deine Frage"></textarea>
					{#if speechSupported}
						<button
							type="button"
							class={['tool-button', { listening }]}
							aria-pressed={listening}
							aria-label={listening ? 'Spracheingabe stoppen' : 'Spracheingabe starten'}
							title={listening ? 'Spracheingabe stoppen' : 'Spracheingabe starten'}
							disabled={sending}
							onclick={toggleDictation}><Icon name="mic" size={18} /></button
						>
					{/if}
					<button
						type="submit"
						class="send"
						aria-label="Senden"
						title="Senden"
						disabled={sending || readingAttachment || (!draft.trim() && !attachments.length)}
						><Icon name="send" size={18} /></button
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
		width: min(25rem, calc(100vw - 2.5rem));
		height: min(38rem, calc(100dvh - 7rem));
		overflow: hidden;
		border: 1px solid var(--color-border);
		border-radius: 16px;
		background: var(--color-surface);
		color: var(--color-text);
		box-shadow:
			0 18px 50px rgb(0 0 0 / 18%),
			0 2px 8px rgb(0 0 0 / 8%);
	}

	.panel.drag-over {
		border-color: var(--color-highlight);
		box-shadow:
			0 0 0 3px color-mix(in srgb, var(--color-highlight) 35%, transparent),
			0 18px 50px rgb(0 0 0 / 18%);
	}

	.panel-head {
		display: flex;
		align-items: center;
		gap: 0.45rem;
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

	.thread-drawer {
		display: flex;
		flex-direction: column;
		gap: 0.45rem;
		max-height: 13rem;
		padding: 0.6rem 0.75rem;
		border-bottom: 1px solid var(--color-border);
		background: var(--color-subtle);
	}

	.thread-list {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		overflow-y: auto;
	}

	.thread-item {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 0.5rem;
		width: 100%;
		padding: 0.4rem 0.55rem;
		border: 1px solid transparent;
		border-radius: var(--radius);
		background: transparent;
		color: var(--color-text);
		text-align: left;
		cursor: pointer;
	}

	.thread-item:hover {
		background: var(--color-hover);
	}

	.thread-item.active {
		border-color: var(--color-border);
		background: var(--color-surface);
		font-weight: 600;
	}

	.thread-title {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: var(--text-sm);
	}

	.thread-meta {
		flex: none;
		font-size: var(--text-xs);
	}

	.thread-clear {
		display: inline-flex;
		align-self: flex-start;
		align-items: center;
		gap: 0.35rem;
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
		max-width: 92%;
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

	.user-attachments {
		display: flex;
		flex-wrap: wrap;
		gap: 0.25rem;
		margin-bottom: 0.35rem !important;
	}

	.att-badge {
		display: inline-flex;
		align-items: center;
		gap: 0.2rem;
		padding: 0.1rem 0.45rem;
		border-radius: 999px;
		background: color-mix(in srgb, var(--color-accent-text) 18%, transparent);
		font-size: var(--text-xs);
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
		font-size: var(--text-xs);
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
		flex-wrap: wrap;
		gap: 0.5rem;
	}

	.proposal-state {
		margin: 0.3rem 0 0;
		font-weight: 600;
	}

	.plan-list {
		display: grid;
		gap: 0.55rem;
		margin: 0.45rem 0 0.6rem;
		padding: 0;
		list-style: none;
	}

	.plan-step {
		padding: 0.5rem;
		border: 1px solid var(--color-border);
		border-radius: 8px;
		background: var(--color-subtle);
	}

	.plan-step.destructive {
		border-color: var(--color-danger-border);
	}

	.plan-check {
		display: flex;
		align-items: flex-start;
		gap: 0.45rem;
		cursor: pointer;
	}

	.plan-check input {
		flex: none;
		margin-top: 0.2rem;
	}

	.plan-step-body {
		display: grid;
		gap: 0.15rem;
		min-width: 0;
	}

	.plan-step-head {
		display: flex;
		flex-wrap: wrap;
		gap: 0.25rem 0.4rem;
		font-size: var(--text-xs);
	}

	.plan-details {
		margin-top: 0.3rem;
		padding-left: 1.4rem;
		font-size: var(--text-xs);
	}

	.plan-details summary {
		color: var(--color-muted);
		cursor: pointer;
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
		align-items: center;
		gap: 0.5rem;
		padding: 0.65rem 0.85rem;
	}

	.dots {
		display: flex;
		gap: 0.28rem;
	}

	.dots span {
		width: 0.38rem;
		height: 0.38rem;
		border-radius: 999px;
		background: var(--color-muted);
		animation: blink 1.2s infinite ease-in-out;
	}

	.dots span:nth-child(2) {
		animation-delay: 0.2s;
	}

	.dots span:nth-child(3) {
		animation-delay: 0.4s;
	}

	.typing-label {
		color: var(--color-muted);
		font-size: var(--text-xs);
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
		.dots span {
			animation: none;
		}
		.launcher {
			transition: none;
		}
	}

	.attachment-bar {
		display: flex;
		flex-wrap: wrap;
		gap: 0.35rem;
		padding: 0.45rem 0.75rem 0;
		border-top: 1px solid var(--color-border);
	}

	.attachment-chip {
		display: inline-flex;
		align-items: center;
		gap: 0.3rem;
		max-width: 100%;
		padding: 0.2rem 0.35rem 0.2rem 0.45rem;
		border: 1px solid var(--color-border);
		border-radius: 999px;
		background: var(--color-subtle);
		font-size: var(--text-xs);
	}

	.attachment-chip img {
		width: 1.2rem;
		height: 1.2rem;
		border-radius: 4px;
		object-fit: cover;
	}

	.chip-name {
		max-width: 9rem;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.chip-size {
		flex: none;
	}

	.chip-remove {
		display: grid;
		place-items: center;
		width: 1.15rem;
		height: 1.15rem;
		padding: 0;
		border: 0;
		border-radius: 999px;
		background: transparent;
		color: var(--color-muted);
		cursor: pointer;
	}

	.chip-remove:hover {
		background: var(--color-hover);
		color: var(--color-text);
	}

	.attach-error {
		width: 100%;
		margin: 0;
		font-size: var(--text-xs);
	}

	.composer {
		display: flex;
		align-items: flex-end;
		gap: 0.35rem;
		padding: 0.65rem 0.75rem 0.4rem;
		border-top: 1px solid var(--color-border);
	}

	.attachment-bar + .composer {
		border-top: 0;
		padding-top: 0.45rem;
	}

	.composer textarea {
		flex: 1;
		min-height: 2.5rem;
		max-height: 8rem;
		resize: none;
		field-sizing: content;
	}

	.tool-button {
		display: grid;
		flex: none;
		place-items: center;
		width: 2.35rem;
		height: 2.5rem;
		padding: 0;
		border: 1px solid transparent;
		border-radius: 999px;
		background: transparent;
		color: var(--color-muted);
		cursor: pointer;
	}

	.tool-button:hover:not(:disabled) {
		background: var(--color-hover);
		color: var(--color-text);
	}

	.tool-button.listening {
		border-color: var(--color-danger-border);
		background: var(--color-danger-subtle);
		color: var(--color-danger);
	}

	.tool-button:disabled {
		opacity: 0.5;
		cursor: default;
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
		.tool-button,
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
