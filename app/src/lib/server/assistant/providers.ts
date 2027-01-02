// One adapter per provider of language models: each turns the same conversation into its own
// HTTP request and reads the text of the answer back, and the tools the model wants to call. Plain
// fetch, as for Resend and Stripe, so the same code runs on Cloudflare Workers and Node without an
// SDK per provider.

import type { ChatAttachment, ImageAttachment } from '../../ai-attachments';
import { readBytesLimited } from '../limited-response';
import { validRemoteUrl } from '../url-safety';

export const providers = ['anthropic', 'openai', 'gemini', 'mistral', 'openai_compatible'] as const;
export type Provider = (typeof providers)[number];

export function isProvider(value: string): value is Provider {
	return (providers as readonly string[]).includes(value);
}

/** What the consent step and the privacy notes name, and the model used when none is set. */
export const providerInfo: Record<
	Provider,
	{ label: string; company: string; country: string; defaultModel: string }
> = {
	anthropic: {
		label: 'Anthropic (Claude)',
		company: 'Anthropic, PBC',
		country: 'USA',
		defaultModel: 'claude-haiku-5-5'
	},
	openai: {
		label: 'OpenAI (ChatGPT)',
		company: 'OpenAI, L.L.C.',
		country: 'USA',
		defaultModel: 'gpt-6-luna'
	},
	gemini: {
		label: 'Google (Gemini)',
		company: 'Google LLC',
		country: 'USA',
		defaultModel: 'gemini-3.5-flash-lite'
	},
	mistral: {
		label: 'Mistral AI (EU)',
		company: 'Mistral AI SAS',
		country: 'Frankreich (EU)',
		defaultModel: 'mistral-small-latest'
	},
	openai_compatible: {
		label: 'Eigener Endpunkt (OpenAI-kompatibel)',
		company: 'Eigener Anbieter',
		country: 'Selbst gewählt',
		defaultModel: ''
	}
};

/** Display metadata for consent and settings UIs, including the configured host for custom endpoints. */
export function providerDisplay(
	provider: Provider,
	apiBase?: string
): { label: string; company: string; country: string } {
	const info = providerInfo[provider];
	if (provider !== 'openai_compatible' || !apiBase || !URL.canParse(apiBase)) {
		return { label: info.label, company: info.company, country: info.country };
	}
	const host = new URL(apiBase).host;
	return {
		label: `Eigener Endpunkt (${host})`,
		company: `Eigener Anbieter (${host})`,
		country: info.country
	};
}

export type ChatTurn = {
	role: 'user' | 'assistant';
	content: string;
	attachments?: ChatAttachment[];
};

/** A tool the model may call, with a JSON schema of its input. */
export type ToolSpec = { name: string; description: string; parameters: Record<string, unknown> };

/** A call the model asked for; `id` pairs it with its result. */
export type ToolCall = {
	id: string;
	name: string;
	input: Record<string, unknown>;
	/** Explicit call id returned by Gemini 3+, echoed back on functionResponse when present. */
	callId?: string;
};

/**
 * One round of tools: the model's answer as the provider sent it (`raw`, passed back unchanged,
 * with any reasoning in it) and the results of the calls it asked for.
 */
export type ToolStep = {
	raw: unknown;
	results: { id: string; callId?: string; name: string; output: string; isError?: boolean }[];
};

export type CompletionRequest = {
	provider: Provider;
	apiKey: string;
	model: string;
	system: string;
	/** Per-request dynamic context appended after `system` so the static prefix stays cacheable. */
	systemDynamic?: string;
	messages: ChatTurn[];
	maxTokens: number;
	/**
	 * For cloud providers: another origin for the API (its path stays).
	 * For `openai_compatible`: the full base URL (e.g. `http://localhost:11434/v1` or
	 * `https://openrouter.ai/api/v1`), normalized to `/chat/completions`.
	 */
	apiBase?: string;
	/** Whether `openai_compatible` may connect to local/private HTTP(S) hosts (self-hosted only). */
	allowPrivate?: boolean;
	/** Whether the request uses the account's own key/endpoint (tailors 4xx error guidance). */
	ownKey?: boolean;
	tools?: ToolSpec[];
	/** When true on the final round, keeps tool schemas for history/caching but forbids further tool calls. */
	forbidToolCalls?: boolean;
	/** The rounds of tools of this answer so far, after `messages`. */
	steps?: ToolStep[];
	/** Aborts the provider fetch when the caller disconnects or cancels the request. */
	signal?: AbortSignal;
};

export type Completion =
	| { ok: true; text: string; calls: ToolCall[]; raw: unknown; truncated?: boolean }
	| { ok: false; status: number; error: string };

/** Answers longer than this are cut off by the provider: room for rankings/tables plus thinking tokens. */
export const MAX_ANSWER_TOKENS = 4000;
/** How long a provider may take before the user gets an error instead of waiting on. */
const TIMEOUT_MS = 45_000;
/** Largest provider JSON body read into memory before rejecting (Cloudflare Workers headroom). */
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

type HttpRequest = { url: string; headers: Record<string, string>; body: unknown };

/**
 * Checks a user-supplied base URL for an OpenAI-compatible endpoint.
 * On hosted instances (`allowPrivate = false`), only public HTTPS hosts are permitted;
 * on self-hosted instances, explicit local/private HTTP(S) endpoints (e.g. Ollama) are allowed
 * while cloud-metadata/link-local addresses, credentials, query/hash, `//` paths and `\` remain forbidden.
 */
export function validAssistantApiBase(url: string, allowPrivate: boolean): boolean {
	const trimmed = url.trim();
	if (!trimmed || trimmed.includes('\\')) return false;
	if (!validRemoteUrl(trimmed, allowPrivate)) return false;
	const parsed = new URL(trimmed);
	if (parsed.search || parsed.hash) return false;
	const schemeEnd = trimmed.indexOf('://');
	const afterScheme = schemeEnd >= 0 ? trimmed.slice(schemeEnd + 3) : trimmed;
	const pathPart = afterScheme.split(/[?#]/)[0] ?? '';
	if (pathPart.includes('//') || parsed.pathname.includes('//') || parsed.pathname.includes('\\')) {
		return false;
	}
	return true;
}

/**
 * Normalizes a base URL for an OpenAI-compatible endpoint to its `/chat/completions` endpoint:
 * - `.../chat/completions` stays as-is
 * - bare origin `http://localhost:11434` becomes `.../v1/chat/completions`
 * - versioned base `.../v1` or `.../api/v1` becomes `.../chat/completions`
 */
export function normalizeOpenAiBase(apiBase: string): string {
	const trimmed = apiBase.trim();
	if (trimmed.includes('\\')) throw new Error('Invalid API base URL');
	const parsed = new URL(trimmed);
	const originalOrigin = parsed.origin;
	if (parsed.pathname.includes('//') || parsed.pathname.includes('\\')) {
		throw new Error('Invalid API base URL');
	}
	const segments = parsed.pathname.split('/').filter(Boolean);
	if (segments.length === 0) {
		segments.push('v1', 'chat', 'completions');
	} else if (!(
		segments.length >= 2 &&
		segments.at(-2) === 'chat' &&
		segments.at(-1) === 'completions'
	)) {
		segments.push('chat', 'completions');
	}
	parsed.pathname = '/' + segments.join('/');
	parsed.search = '';
	parsed.hash = '';
	if (parsed.origin !== originalOrigin) {
		throw new Error('Invalid API base URL');
	}
	return parsed.href;
}

/** The provider's request for a conversation. Exported for the tests. */
export function buildRequest(request: CompletionRequest): HttpRequest {
	const http = providerRequest(request);
	if (request.apiBase && request.provider !== 'openai_compatible') {
		const url = new URL(http.url);
		http.url = new URL(url.pathname, request.apiBase).href;
	}
	return http;
}

function combinedSystem(request: CompletionRequest): string {
	return request.systemDynamic ? `${request.system}\n\n${request.systemDynamic}` : request.system;
}

function splitAttachments(turn: ChatTurn): { text: string; images: ImageAttachment[] } {
	const attachments = turn.attachments ?? [];
	const images: ImageAttachment[] = [];
	const pdfs: string[] = [];
	for (const attachment of attachments) {
		if (attachment.kind === 'image') images.push(attachment);
		else
			pdfs.push(`[Angehängtes PDF „${attachment.name}“]\n${attachment.text}\n[/Angehängtes PDF]`);
	}
	const text = pdfs.length ? `${turn.content}\n\n${pdfs.join('\n\n')}` : turn.content;
	return { text, images };
}

function anthropicTurn(turn: ChatTurn) {
	if (!turn.attachments?.length) return { role: turn.role, content: turn.content };
	const { text, images } = splitAttachments(turn);
	if (!images.length) return { role: turn.role, content: text };
	return {
		role: turn.role,
		content: [
			...images.map((image) => ({
				type: 'image',
				source: { type: 'base64', media_type: image.mimeType, data: image.data }
			})),
			{ type: 'text', text }
		]
	};
}

function openaiTurn(turn: ChatTurn) {
	if (!turn.attachments?.length) return { role: turn.role, content: turn.content };
	const { text, images } = splitAttachments(turn);
	if (!images.length) return { role: turn.role, content: text };
	return {
		role: turn.role,
		content: [
			{ type: 'input_text', text },
			...images.map((image) => ({
				type: 'input_image',
				image_url: `data:${image.mimeType};base64,${image.data}`
			}))
		]
	};
}

function geminiTurn(turn: ChatTurn) {
	const role = turn.role === 'assistant' ? 'model' : 'user';
	if (!turn.attachments?.length) return { role, parts: [{ text: turn.content }] };
	const { text, images } = splitAttachments(turn);
	return {
		role,
		parts: [
			{ text },
			...images.map((image) => ({
				inlineData: { mimeType: image.mimeType, data: image.data }
			}))
		]
	};
}

function chatCompletionsTurn(turn: ChatTurn) {
	if (!turn.attachments?.length) return { role: turn.role, content: turn.content };
	const { text, images } = splitAttachments(turn);
	if (!images.length) return { role: turn.role, content: text };
	return {
		role: turn.role,
		content: [
			{ type: 'text', text },
			...images.map((image) => ({
				type: 'image_url',
				image_url: { url: `data:${image.mimeType};base64,${image.data}` }
			}))
		]
	};
}

function chatCompletionsAssistantStep(provider: 'mistral' | 'openai_compatible', step: ToolStep) {
	const raw = object(step.raw);
	const rawContent =
		typeof raw.content === 'string'
			? raw.content
			: Array.isArray(raw.content)
				? texts(raw.content, (part) =>
						part.type === 'text' && typeof part.text === 'string' ? part.text : undefined
					)
				: null;
	const rawCalls = Array.isArray(raw.tool_calls) ? raw.tool_calls.map(object) : [];
	const normalizedCalls = rawCalls
		.filter((call) => {
			const fn = object(call.function);
			return typeof fn.name === 'string' && (call.type === undefined || call.type === 'function');
		})
		.map((call, index) => {
			const fn = object(call.function);
			const id =
				typeof call.id === 'string' && call.id
					? call.id
					: (step.results[index]?.id ?? `${String(fn.name)}-${index}`);
			const args =
				typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(object(fn.arguments));
			return {
				id,
				type: 'function',
				function: { name: String(fn.name), arguments: args }
			};
		});
	return {
		role: 'assistant',
		content: provider === 'mistral' ? (rawContent ?? '') : (rawContent ?? null),
		...(normalizedCalls.length ? { tool_calls: normalizedCalls } : {})
	};
}

function providerRequest(request: CompletionRequest): HttpRequest {
	const { provider, apiKey, model, system, systemDynamic, messages, maxTokens, forbidToolCalls } =
		request;
	const tools = request.tools ?? [];
	const steps = request.steps ?? [];
	const fullSystem = combinedSystem(request);
	switch (provider) {
		case 'anthropic': {
			// Cache the static system prefix and the tool definitions across multi-round tool loops.
			const anthropicSystem =
				systemDynamic || tools.length
					? [
							{ type: 'text', text: system, cache_control: { type: 'ephemeral' } },
							...(systemDynamic ? [{ type: 'text', text: systemDynamic }] : [])
						]
					: system;
			return {
				url: 'https://api.anthropic.com/v1/messages',
				headers: { 'x-api-key': apiKey, 'anthropic-version': '2026-10-21' },
				body: {
					model,
					max_tokens: maxTokens,
					system: anthropicSystem,
					messages: [
						...messages.map(anthropicTurn),
						...steps.flatMap((step) => [
							{ role: 'assistant', content: step.raw },
							{
								role: 'user',
								content: step.results.map((result) => ({
									type: 'tool_result',
									tool_use_id: result.id,
									content: result.output,
									...(result.isError ? { is_error: true } : {})
								}))
							}
						])
					],
					...(tools.length
						? {
								tools: tools.map((tool, index) => ({
									name: tool.name,
									description: tool.description,
									input_schema: tool.parameters,
									...(index === tools.length - 1 ? { cache_control: { type: 'ephemeral' } } : {})
								})),
								...(forbidToolCalls ? { tool_choice: { type: 'none' } } : {})
							}
						: {}),
					// Short help answers need little reasoning; low keeps them fast and cheap.
					output_config: { effort: 'low' }
				}
			};
		}
		case 'openai':
			return {
				url: 'https://api.openai.com/v1/responses',
				headers: { authorization: `Bearer ${apiKey}` },
				body: {
					model,
					instructions: fullSystem,
					input: [
						...messages.map(openaiTurn),
						...steps.flatMap((step) => [
							...(Array.isArray(step.raw)
								? step.raw.filter(
										(item) =>
											!(
												item &&
												typeof item === 'object' &&
												(item as Json).type === 'reasoning' &&
												!(item as Json).encrypted_content
											)
									)
								: []),
							...step.results.map((result) => ({
								type: 'function_call_output',
								call_id: result.id,
								output: result.output
							}))
						])
					],
					max_output_tokens: maxTokens,
					...(tools.length
						? {
								tools: tools.map((tool) => ({
									type: 'function',
									name: tool.name,
									description: tool.description,
									parameters: tool.parameters,
									// Responses defaults to strict: true, which refuses optional fields and schemas without additionalProperties: false.
									strict: false
								})),
								...(forbidToolCalls ? { tool_choice: 'none' } : {}),
								// Without a stored copy, the reasoning comes back encrypted to be passed along.
								include: ['reasoning.encrypted_content']
							}
						: {}),
					// No copy of the conversation at OpenAI for later requests.
					store: false
				}
			};
		case 'gemini':
			return {
				url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
				headers: { 'x-goog-api-key': apiKey },
				body: {
					systemInstruction: { parts: [{ text: fullSystem }] },
					contents: [
						...messages.map(geminiTurn),
						...steps.flatMap((step) => [
							step.raw,
							{
								role: 'user',
								parts: step.results.map((result) => ({
									functionResponse: {
										...(result.callId ? { id: result.callId } : {}),
										name: result.name,
										response: result.isError ? { error: result.output } : { result: result.output }
									}
								}))
							}
						])
					],
					...(tools.length
						? {
								tools: [
									{
										// Gemini refuses an object without properties: a tool without input has none.
										functionDeclarations: tools.map((tool) => ({
											name: tool.name,
											description: tool.description,
											...(Object.keys((tool.parameters.properties as object | undefined) ?? {})
												.length
												? { parameters: tool.parameters }
												: {})
										}))
									}
								],
								...(forbidToolCalls
									? { toolConfig: { functionCallingConfig: { mode: 'NONE' } } }
									: {})
							}
						: {}),
					generationConfig: { maxOutputTokens: maxTokens }
				}
			};
		case 'mistral':
		case 'openai_compatible': {
			const url =
				provider === 'mistral'
					? 'https://api.mistral.ai/v1/chat/completions'
					: normalizeOpenAiBase(request.apiBase ?? '');
			return {
				url,
				headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
				body: {
					model,
					max_tokens: maxTokens,
					messages: [
						{ role: 'system', content: fullSystem },
						...messages.map(chatCompletionsTurn),
						...steps.flatMap((step) => [
							chatCompletionsAssistantStep(provider, step),
							...step.results.map((result) => ({
								role: 'tool',
								tool_call_id: result.id,
								name: result.name,
								content: result.output
							}))
						])
					],
					...(tools.length
						? {
								tools: tools.map((tool) => ({
									type: 'function',
									function: {
										name: tool.name,
										description: tool.description,
										parameters: tool.parameters
									}
								})),
								...(forbidToolCalls ? { tool_choice: 'none' } : {})
							}
						: {})
				}
			};
		}
	}
}

type Json = Record<string, unknown>;

function texts(list: unknown, pick: (item: Json) => string | undefined): string {
	if (!Array.isArray(list)) return '';
	return list
		.map((item) => (item && typeof item === 'object' ? (pick(item as Json) ?? '') : ''))
		.join('');
}

function firstChoice(json: Json): Json {
	return object(Array.isArray(json.choices) ? json.choices[0] : undefined);
}

/** The text of a provider's answer, or '' when it has none (refused, filtered, cut off at once). */
export function answerText(provider: Provider, body: unknown): string {
	if (!body || typeof body !== 'object') return '';
	const json = body as Json;
	switch (provider) {
		case 'anthropic':
			return texts(json.content, (block) =>
				block.type === 'text' && typeof block.text === 'string' ? block.text : undefined
			).trim();
		case 'openai':
			return texts(json.output, (item) =>
				item.type === 'message'
					? texts(item.content, (part) =>
							part.type === 'output_text' && typeof part.text === 'string' ? part.text : undefined
						)
					: undefined
			).trim();
		case 'gemini': {
			const [candidate] = Array.isArray(json.candidates) ? (json.candidates as Json[]) : [];
			const content = candidate?.content as Json | undefined;
			return texts(content?.parts, (part) =>
				typeof part.text === 'string' && part.thought !== true ? part.text : undefined
			).trim();
		}
		case 'mistral':
		case 'openai_compatible': {
			const content = object(firstChoice(json).message).content;
			if (typeof content === 'string') return content.trim();
			return texts(content, (part) =>
				part.type === 'text' && typeof part.text === 'string' ? part.text : undefined
			).trim();
		}
	}
}

function object(value: unknown): Json {
	return value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {};
}

function parsedArguments(value: unknown): Json {
	if (typeof value !== 'string') return object(value);
	try {
		return object(JSON.parse(value));
	} catch {
		return {};
	}
}

/** The tools a provider's answer asks to call. */
export function toolCalls(provider: Provider, body: unknown): ToolCall[] {
	const json = object(body);
	const list = (value: unknown) => (Array.isArray(value) ? value.map(object) : []);
	switch (provider) {
		case 'anthropic':
			return list(json.content)
				.filter((block) => block.type === 'tool_use' && typeof block.name === 'string')
				.map((block) => ({
					id: String(block.id),
					name: String(block.name),
					input: object(block.input)
				}));
		case 'openai':
			return list(json.output)
				.filter((item) => item.type === 'function_call' && typeof item.name === 'string')
				.map((item) => ({
					id: String(item.call_id),
					name: String(item.name),
					input: parsedArguments(item.arguments)
				}));
		case 'gemini': {
			const [candidate] = list(json.candidates);
			return list(object(candidate?.content).parts)
				.map((part) => object(part.functionCall))
				.filter((call) => typeof call.name === 'string')
				.map((call, index) => ({
					id: typeof call.id === 'string' ? call.id : `${String(call.name)}-${index}`,
					...(typeof call.id === 'string' ? { callId: call.id } : {}),
					name: String(call.name),
					input: object(call.args)
				}));
		}
		case 'mistral':
		case 'openai_compatible': {
			const message = object(firstChoice(json).message);
			return list(message.tool_calls)
				.filter((call) => {
					const fn = object(call.function);
					return (
						typeof fn.name === 'string' && (call.type === undefined || call.type === 'function')
					);
				})
				.map((call, index) => {
					const fn = object(call.function);
					return {
						id: typeof call.id === 'string' && call.id ? call.id : `${String(fn.name)}-${index}`,
						name: String(fn.name),
						input: parsedArguments(fn.arguments)
					};
				});
		}
	}
}

/** The model's answer as it goes back to the provider in the next round of tools. */
export function rawAnswer(provider: Provider, body: unknown): unknown {
	const json = object(body);
	switch (provider) {
		case 'anthropic':
			return json.content;
		case 'openai':
			return json.output;
		case 'gemini':
			return object(Array.isArray(json.candidates) ? json.candidates[0] : undefined).content;
		case 'mistral':
		case 'openai_compatible':
			return firstChoice(json).message;
	}
}

/** Whether the provider cut the response short at its output token ceiling. */
export function wasTruncated(provider: Provider, body: unknown): boolean {
	const json = object(body);
	switch (provider) {
		case 'anthropic':
			return json.stop_reason === 'max_tokens';
		case 'openai':
			return (
				json.status === 'incomplete' &&
				object(json.incomplete_details).reason === 'max_output_tokens'
			);
		case 'gemini': {
			const [candidate] = Array.isArray(json.candidates) ? (json.candidates as Json[]) : [];
			return object(candidate).finishReason === 'MAX_TOKENS';
		}
		case 'mistral':
		case 'openai_compatible':
			return firstChoice(json).finish_reason === 'length';
	}
}

/** Sends the conversation to the provider. Errors come back as a German message for the chat. */
export async function complete(request: CompletionRequest): Promise<Completion> {
	const aborted = { ok: false, status: 499, error: 'Anfrage abgebrochen.' } as const;
	if (request.signal?.aborted) return aborted;
	const configError = request.ownKey
		? 'Der hinterlegte Zugang oder Endpunkt wurde vom Anbieter abgelehnt. Bitte prüfe Einstellungen → Zugänge.'
		: 'Der Assistent ist falsch eingerichtet. Bitte wende dich an den Betreiber.';
	if (
		request.provider === 'openai_compatible' &&
		(!request.apiBase || !validAssistantApiBase(request.apiBase, request.allowPrivate ?? false))
	) {
		return { ok: false, status: 502, error: configError };
	}
	let http: HttpRequest;
	try {
		http = buildRequest(request);
	} catch {
		return { ok: false, status: 502, error: configError };
	}
	const timeout = AbortSignal.timeout(TIMEOUT_MS);
	const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout;
	let bytes: Uint8Array | null;
	try {
		const response = await fetch(http.url, {
			method: 'POST',
			headers: { 'content-type': 'application/json', ...http.headers },
			body: JSON.stringify(http.body),
			// Refuse redirects on every provider so SSRF checks and credentials cannot leak across hops.
			redirect: 'error',
			signal
		});
		if (!response.ok) {
			await response.body?.cancel().catch(() => {});
			if (request.signal?.aborted) return aborted;
			// The log names the status only: the provider's message may quote the question.
			console.error(`assistant: ${request.provider} answered ${response.status}`);
			const busy = response.status === 429 || response.status >= 500;
			return {
				ok: false,
				status: 502,
				error: busy
					? 'Der Assistent ist gerade ausgelastet. Bitte versuch es gleich noch einmal.'
					: configError
			};
		}
		bytes = await readBytesLimited(response, MAX_RESPONSE_BYTES);
	} catch (error) {
		if (request.signal?.aborted) return aborted;
		console.error(`assistant: ${request.provider} unreachable`, error);
		return { ok: false, status: 502, error: 'Der Assistent ist gerade nicht erreichbar.' };
	}
	if (request.signal?.aborted) return aborted;
	if (!bytes) {
		return {
			ok: false,
			status: 502,
			error: 'Die Antwort des Assistenten war zu groß und wurde verworfen.'
		};
	}
	let body: unknown;
	try {
		body = JSON.parse(new TextDecoder().decode(bytes));
	} catch {
		body = undefined;
	}
	const text = answerText(request.provider, body);
	const calls = toolCalls(request.provider, body);
	if (!text && !calls.length) {
		return {
			ok: false,
			status: 502,
			error: 'Darauf hat der Assistent keine Antwort gegeben. Formuliere die Frage bitte anders.'
		};
	}
	const truncated = wasTruncated(request.provider, body);
	return {
		ok: true,
		text,
		calls,
		raw: rawAnswer(request.provider, body),
		...(truncated ? { truncated: true } : {})
	};
}
