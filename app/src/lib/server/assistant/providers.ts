// One adapter per provider of language models: each turns the same conversation into its own
// HTTP request and reads the text of the answer back. Plain fetch, as for Resend and Stripe, so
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

export type ChatTurn = { role: 'user' | 'assistant'; content: string };

export type CompletionRequest = {
	provider: Provider;
	apiKey: string;
	model: string;
	system: string;
	messages: ChatTurn[];
	maxTokens: number;
	/** Another origin for the provider's API, e.g. a fake in tests; its path stays. */
	apiBase?: string;
};

export type Completion = { ok: true; text: string } | { ok: false; status: number; error: string };

/** Answers longer than this are cut off by the provider: a few paragraphs, plus what a model spends on thinking first. */
export const MAX_ANSWER_TOKENS = 2000;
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

function providerRequest(request: CompletionRequest): HttpRequest {
	const { provider, apiKey, model, system, messages, maxTokens } = request;
	switch (provider) {
		case 'anthropic':
			return {
				url: 'https://api.anthropic.com/v1/messages',
				headers: { 'x-api-key': apiKey, 'anthropic-version': '2026-10-21' },
				body: {
					model,
					max_tokens: maxTokens,
					system,
					messages,
					// Short help answers need little reasoning; low keeps them fast and cheap.
					output_config: { effort: 'low' }
				}
			};
		case 'openai':
			return {
				url: 'https://api.openai.com/v1/responses',
				headers: { authorization: `Bearer ${apiKey}` },
				body: {
					model,
					instructions: system,
					input: messages.map((turn) => ({ role: turn.role, content: turn.content })),
					max_output_tokens: maxTokens,
					// No copy of the conversation at OpenAI for later requests.
					store: false
				}
			};
		case 'gemini':
			return {
				url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
				headers: { 'x-goog-api-key': apiKey },
				body: {
					systemInstruction: { parts: [{ text: system }] },
					contents: messages.map((turn) => ({
						role: turn.role === 'assistant' ? 'model' : 'user',
						parts: [{ text: turn.content }]
					})),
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
	if (!text) {
		return {
			ok: false,
			status: 502,
			error: 'Darauf hat der Assistent keine Antwort gegeben. Formuliere die Frage bitte anders.'
		};
	}
	return { ok: true, text };
}
