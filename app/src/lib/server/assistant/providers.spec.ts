import { afterEach, describe, expect, it, vi } from 'vitest';
import { answerText, buildRequest, complete, type CompletionRequest } from './providers';

const base: Omit<CompletionRequest, 'provider'> = {
	apiKey: 'key',
	model: 'model-1',
	system: 'Hilf.',
	messages: [
		{ role: 'user', content: 'Frage' },
		{ role: 'assistant', content: 'Antwort' },
		{ role: 'user', content: 'Noch eine' }
	],
	maxTokens: 100
};

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('providers', () => {
	it('builds the request of each provider', () => {
		expect(buildRequest({ ...base, provider: 'anthropic' })).toMatchObject({
			url: 'https://api.anthropic.com/v1/messages',
			headers: { 'x-api-key': 'key' },
			body: { model: 'model-1', system: 'Hilf.', max_tokens: 100, messages: base.messages }
		});
		expect(buildRequest({ ...base, provider: 'openai' })).toMatchObject({
			url: 'https://api.openai.com/v1/responses',
			headers: { authorization: 'Bearer key' },
			body: { instructions: 'Hilf.', max_output_tokens: 100, store: false }
		});
		expect(buildRequest({ ...base, provider: 'gemini' })).toMatchObject({
			url: 'https://generativelanguage.googleapis.com/v1beta/models/model-1:generateContent',
			headers: { 'x-goog-api-key': 'key' },
			body: {
				systemInstruction: { parts: [{ text: 'Hilf.' }] },
				contents: [
					{ role: 'user', parts: [{ text: 'Frage' }] },
					{ role: 'model', parts: [{ text: 'Antwort' }] },
					{ role: 'user', parts: [{ text: 'Noch eine' }] }
				]
			}
		});
	});

	it('sends to another origin when asked, keeping the path', () => {
		expect(
			buildRequest({ ...base, provider: 'anthropic', apiBase: 'http://localhost:4300' }).url
		).toBe('http://localhost:4300/v1/messages');
	});

	it('reads the text of each answer and skips thinking', () => {
		expect(
			answerText('anthropic', {
				content: [
					{ type: 'thinking', thinking: '' },
					{ type: 'text', text: 'Hallo' }
				]
			})
		).toBe('Hallo');
		expect(
			answerText('openai', {
				output: [
					{ type: 'reasoning', summary: [] },
					{ type: 'message', content: [{ type: 'output_text', text: 'Hallo' }] }
				]
			})
		).toBe('Hallo');
		expect(
			answerText('gemini', {
				candidates: [{ content: { parts: [{ text: 'denk', thought: true }, { text: 'Hallo' }] } }]
			})
		).toBe('Hallo');
		expect(answerText('gemini', {})).toBe('');
	});

	it('answers errors of the provider in German without its message', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => Response.json({ error: { message: 'Frage: geheim' } }, { status: 401 }))
		);
		expect(await complete({ ...base, provider: 'anthropic' })).toEqual({
			ok: false,
			status: 502,
			error: 'Der Assistent ist falsch eingerichtet. Bitte wende dich an den Betreiber.'
		});
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('busy', { status: 529 }))
		);
		expect(await complete({ ...base, provider: 'anthropic' })).toMatchObject({
			error: expect.stringContaining('ausgelastet')
		});
		expect(String(vi.mocked(console.error).mock.calls)).not.toContain('geheim');
	});

	it('says so when the provider cannot be reached or gives no text', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => {
				throw new TypeError('fetch failed');
			})
		);
		expect(await complete({ ...base, provider: 'gemini' })).toEqual({
			ok: false,
			status: 502,
			error: 'Der Assistent ist gerade nicht erreichbar.'
		});
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => Response.json({ candidates: [] }))
		);
		expect(await complete({ ...base, provider: 'gemini' })).toMatchObject({
			ok: false,
			error: expect.stringContaining('keine Antwort')
		});
	});

	it('reads no text from answers of an unexpected shape', () => {
		expect(answerText('openai', null)).toBe('');
		expect(answerText('openai', { output: [null, { content: [{ type: 'refusal' }] }] })).toBe('');
	});
});
