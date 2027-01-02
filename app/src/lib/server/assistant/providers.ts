// One adapter per provider of language models: each turns the same conversation into its own
// HTTP request and reads the text of the answer back, and the tools the model wants to call. Plain fetch, as for Resend and Stripe, so
// the same code runs on Cloudflare Workers and Node without an SDK per provider.

export const providers = ['anthropic', 'openai', 'gemini'] as const;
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
	}
};

export const IMAGE_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type ImageMimeType = (typeof IMAGE_MIME_TYPES)[number];

/** Strict attachment limits shared between client, parser, and provider adapters. */
export const MAX_IMAGE_ATTACHMENTS = 2;
export const MAX_IMAGE_BASE64_TOTAL = 3 * 1024 * 1024;
export const MAX_PDF_ATTACHMENTS = 2;
export const MAX_PDF_TEXT_CHARS = 12_000;

export type ImageAttachment = {
	kind: 'image';
	name: string;
	mimeType: ImageMimeType;
	/** Raw base64 payload without a data URL prefix. */
	data: string;
};

export type TextAttachment = {
	kind: 'pdf';
	name: string;
	text: string;
};

export type ChatAttachment = ImageAttachment | TextAttachment;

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
	/** Another origin for the provider's API, e.g. a fake in tests; its path stays. */
	apiBase?: string;
	tools?: ToolSpec[];
	/** When true on the final round, keeps tool schemas for history/caching but forbids further tool calls. */
	forbidToolCalls?: boolean;
	/** The rounds of tools of this answer so far, after `messages`. */
	steps?: ToolStep[];
};

export type Completion =
	| { ok: true; text: string; calls: ToolCall[]; raw: unknown; truncated?: boolean }
	| { ok: false; status: number; error: string };

/** Answers longer than this are cut off by the provider: room for rankings/tables plus thinking tokens. */
export const MAX_ANSWER_TOKENS = 4000;
/** How long a provider may take before the user gets an error instead of waiting on. */
const TIMEOUT_MS = 45_000;

type HttpRequest = { url: string; headers: Record<string, string>; body: unknown };

/** The provider's request for a conversation. Exported for the tests. */
export function buildRequest(request: CompletionRequest): HttpRequest {
	const http = providerRequest(request);
	if (request.apiBase) {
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
	}
}

type Json = Record<string, unknown>;

function texts(list: unknown, pick: (item: Json) => string | undefined): string {
	if (!Array.isArray(list)) return '';
	return list
		.map((item) => (item && typeof item === 'object' ? (pick(item as Json) ?? '') : ''))
		.join('');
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
	}
}

/** Sends the conversation to the provider. Errors come back as a German message for the chat. */
export async function complete(request: CompletionRequest): Promise<Completion> {
	const http = buildRequest(request);
	let response: Response;
	try {
		response = await fetch(http.url, {
			method: 'POST',
			headers: { 'content-type': 'application/json', ...http.headers },
			body: JSON.stringify(http.body),
			signal: AbortSignal.timeout(TIMEOUT_MS)
		});
	} catch (error) {
		console.error(`assistant: ${request.provider} unreachable`, error);
		return { ok: false, status: 502, error: 'Der Assistent ist gerade nicht erreichbar.' };
	}
	const body: unknown = await response.json().catch(() => undefined);
	if (!response.ok) {
		// The log names the status only: the provider's message may quote the question.
		console.error(`assistant: ${request.provider} answered ${response.status}`);
		const busy = response.status === 429 || response.status >= 500;
		return {
			ok: false,
			status: 502,
			error: busy
				? 'Der Assistent ist gerade ausgelastet. Bitte versuch es gleich noch einmal.'
				: 'Der Assistent ist falsch eingerichtet. Bitte wende dich an den Betreiber.'
		};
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
