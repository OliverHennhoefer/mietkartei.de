import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	answerText,
	buildRequest,
	complete,
	rawAnswer,
	toolCalls,
	type CompletionRequest
} from './providers';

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

	it('offers tools and passes earlier rounds back as each provider wants them', () => {
		const tool = { name: 'call_tool', description: 'Ruft auf.', parameters: { type: 'object' } };
		const step = { raw: 'RAW', results: [{ id: 'c1', name: 'call_tool', output: '[]' }] };
		const withTools = { ...base, tools: [tool], steps: [step] };
		expect(buildRequest({ ...withTools, provider: 'anthropic' }).body).toMatchObject({
			tools: [{ name: 'call_tool', input_schema: { type: 'object' } }],
			messages: [
				...base.messages,
				{ role: 'assistant', content: 'RAW' },
				{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c1', content: '[]' }] }
			]
		});
		const openaiStep = {
			...step,
			raw: [
				{ type: 'reasoning', id: 'rs_1', encrypted_content: null },
				{ type: 'reasoning', id: 'rs_2', encrypted_content: 'enc' },
				{ type: 'function_call', call_id: 'c1' }
			]
		};
		expect(
			buildRequest({ ...withTools, steps: [openaiStep], provider: 'openai' }).body
		).toMatchObject({
			tools: [
				{ type: 'function', name: 'call_tool', parameters: { type: 'object' }, strict: false }
			],
			include: ['reasoning.encrypted_content'],
			input: [
				...base.messages,
				{ type: 'reasoning', id: 'rs_2', encrypted_content: 'enc' },
				{ type: 'function_call', call_id: 'c1' },
				{ type: 'function_call_output', call_id: 'c1', output: '[]' }
			]
		});
		expect(buildRequest({ ...withTools, provider: 'gemini' }).body).toMatchObject({
			tools: [{ functionDeclarations: [{ name: 'call_tool' }] }],
			contents: [
				...base.messages.map(() => expect.anything()),
				'RAW',
				{
					role: 'user',
					parts: [{ functionResponse: { name: 'call_tool', response: { result: '[]' } } }]
				}
			]
		});
		expect(
			buildRequest({
				...withTools,
				steps: [
					{ raw: 'RAW', results: [{ id: 'g1', callId: 'g1', name: 'call_tool', output: '[]' }] }
				],
				provider: 'gemini'
			}).body
		).toMatchObject({
			contents: [
				...base.messages.map(() => expect.anything()),
				'RAW',
				{
					role: 'user',
					parts: [{ functionResponse: { id: 'g1', name: 'call_tool', response: { result: '[]' } } }]
				}
			]
		});
	});

	it('sends Gemini the parameters only of a tool that has inputs', () => {
		const tools = [
			{ name: 'list_tasks', description: 'Liest.', parameters: { type: 'object', properties: {} } },
			{
				name: 'get_lease',
				description: 'Liest einen.',
				parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }
			}
		];
		const body = buildRequest({ ...base, tools, provider: 'gemini' }).body as {
			tools: { functionDeclarations: Record<string, unknown>[] }[];
		};
		const [none, some] = body.tools[0].functionDeclarations;
		expect(none).toEqual({ name: 'list_tasks', description: 'Liest.' });
		expect(some.parameters).toEqual(tools[1].parameters);
	});

	it('reads the calls each provider asks for', () => {
		expect(
			toolCalls('anthropic', {
				content: [
					{ type: 'text', text: 'Moment.' },
					{ type: 'tool_use', id: 't1', name: 'search_tools', input: { query: 'Miete' } }
				]
			})
		).toEqual([{ id: 't1', name: 'search_tools', input: { query: 'Miete' } }]);
		expect(
			toolCalls('openai', {
				output: [
					{ type: 'reasoning' },
					{ type: 'function_call', call_id: 'c1', name: 'call_tool', arguments: '{"name":"x"}' },
					{ type: 'function_call', call_id: 'c2', name: 'call_tool', arguments: 'kaputt' }
				]
			})
		).toEqual([
			{ id: 'c1', name: 'call_tool', input: { name: 'x' } },
			{ id: 'c2', name: 'call_tool', input: {} }
		]);
		const gemini = {
			candidates: [
				{
					content: {
						role: 'model',
						parts: [
							{ functionCall: { name: 'search_tools', args: { query: 'Frist' } } },
							{ functionCall: { id: 'fc-2', name: 'call_tool', args: { name: 'list_tasks' } } }
						]
					}
				}
			]
		};
		expect(toolCalls('gemini', gemini)).toEqual([
			{ id: 'search_tools-0', name: 'search_tools', input: { query: 'Frist' } },
			{ id: 'fc-2', callId: 'fc-2', name: 'call_tool', input: { name: 'list_tasks' } }
		]);
		expect(rawAnswer('gemini', gemini)).toEqual(gemini.candidates[0].content);
		expect(rawAnswer('openai', { output: [1] })).toEqual([1]);
		expect(rawAnswer('anthropic', { content: [2] })).toEqual([2]);
		expect(toolCalls('gemini', {})).toEqual([]);
	});

	it('takes an answer of calls only as an answer', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () =>
				Response.json({
					content: [{ type: 'tool_use', id: 't1', name: 'search_tools', input: {} }]
				})
			)
		);
		expect(await complete({ ...base, provider: 'anthropic' })).toMatchObject({
			ok: true,
			text: '',
			calls: [{ id: 't1' }]
		});
	});

	it('marks tool errors, caches Anthropic static context, forbids tools on final round, and flags truncation', async () => {
		const tools = [
			{ name: 'list_tasks', description: 'Liest.', parameters: { type: 'object', properties: {} } },
			{
				name: 'get_lease',
				description: 'Liest einen.',
				parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }
			}
		];
		const errorStep = {
			raw: 'RAW',
			results: [{ id: 'e1', name: 'get_lease', output: 'Fehler: Missing', isError: true }]
		};
		const req = {
			...base,
			systemDynamic: 'Quellen: eins',
			tools,
			steps: [errorStep],
			forbidToolCalls: true
		};

		expect(buildRequest({ ...req, provider: 'anthropic' }).body).toMatchObject({
			system: [
				{ type: 'text', text: 'Hilf.', cache_control: { type: 'ephemeral' } },
				{ type: 'text', text: 'Quellen: eins' }
			],
			tools: [{ name: 'list_tasks' }, { name: 'get_lease', cache_control: { type: 'ephemeral' } }],
			tool_choice: { type: 'none' },
			messages: [
				...base.messages,
				{ role: 'assistant', content: 'RAW' },
				{
					role: 'user',
					content: [
						{ type: 'tool_result', tool_use_id: 'e1', content: 'Fehler: Missing', is_error: true }
					]
				}
			]
		});
		expect(buildRequest({ ...req, provider: 'openai' }).body).toMatchObject({
			instructions: 'Hilf.\n\nQuellen: eins',
			tool_choice: 'none'
		});
		expect(buildRequest({ ...req, provider: 'gemini' }).body).toMatchObject({
			systemInstruction: { parts: [{ text: 'Hilf.\n\nQuellen: eins' }] },
			toolConfig: { functionCallingConfig: { mode: 'NONE' } },
			contents: [
				...base.messages.map(() => expect.anything()),
				'RAW',
				{
					role: 'user',
					parts: [
						{ functionResponse: { name: 'get_lease', response: { error: 'Fehler: Missing' } } }
					]
				}
			]
		});

		vi.stubGlobal(
			'fetch',
			vi.fn(async () =>
				Response.json({
					stop_reason: 'max_tokens',
					content: [{ type: 'text', text: 'Abgeschnitten' }]
				})
			)
		);
		expect(await complete({ ...base, provider: 'anthropic' })).toMatchObject({
			ok: true,
			text: 'Abgeschnitten',
			truncated: true
		});

		vi.stubGlobal(
			'fetch',
			vi.fn(async () =>
				Response.json({
					status: 'incomplete',
					incomplete_details: { reason: 'max_output_tokens' },
					output: [{ type: 'message', content: [{ type: 'output_text', text: 'Kurz' }] }]
				})
			)
		);
		expect(await complete({ ...base, provider: 'openai' })).toMatchObject({
			ok: true,
			text: 'Kurz',
			truncated: true
		});

		vi.stubGlobal(
			'fetch',
			vi.fn(async () =>
				Response.json({
					candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: 'Halb' }] } }]
				})
			)
		);
		expect(await complete({ ...base, provider: 'gemini' })).toMatchObject({
			ok: true,
			text: 'Halb',
			truncated: true
		});
	});

	it('builds requests and reads answers for mistral and openai_compatible', async () => {
		const { normalizeOpenAiBase, providerDisplay, validAssistantApiBase } =
			await import('./providers');
		expect(normalizeOpenAiBase('http://localhost:11434')).toBe(
			'http://localhost:11434/v1/chat/completions'
		);
		expect(normalizeOpenAiBase('http://localhost:11434/v1/')).toBe(
			'http://localhost:11434/v1/chat/completions'
		);
		expect(normalizeOpenAiBase('https://openrouter.ai/api/v1/chat/completions/')).toBe(
			'https://openrouter.ai/api/v1/chat/completions'
		);
		expect(() => normalizeOpenAiBase('https://openrouter.ai//evil.example/v1')).toThrow();
		expect(() => normalizeOpenAiBase('https://openrouter.ai/\\evil')).toThrow();

		expect(providerDisplay('mistral')).toEqual({
			label: 'Mistral AI (EU)',
			company: 'Mistral AI SAS',
			country: 'Frankreich (EU)'
		});
		expect(providerDisplay('openai_compatible', 'http://localhost:11434/v1')).toEqual({
			label: 'Eigener Endpunkt (localhost:11434)',
			company: 'Eigener Anbieter (localhost:11434)',
			country: 'Selbst gewählt'
		});
		expect(providerDisplay('openai_compatible')).toEqual({
			label: 'Eigener Endpunkt (OpenAI-kompatibel)',
			company: 'Eigener Anbieter',
			country: 'Selbst gewählt'
		});

		expect(validAssistantApiBase('https://openrouter.ai/api/v1', false)).toBe(true);
		expect(validAssistantApiBase('http://localhost:11434/v1', true)).toBe(true);
		expect(validAssistantApiBase('http://169.254.169.254/v1', true)).toBe(false);
		expect(validAssistantApiBase('https://openrouter.ai/api/v1?x=1', false)).toBe(false);
		expect(validAssistantApiBase('https://openrouter.ai/api/v1#frag', false)).toBe(false);
		expect(validAssistantApiBase('https://openrouter.ai//evil.example/v1', false)).toBe(false);
		expect(validAssistantApiBase('https://openrouter.ai/api\\v1', false)).toBe(false);
		expect(validAssistantApiBase('http://localhost:11434/v1', false)).toBe(false);
		expect(validAssistantApiBase('http://openrouter.ai/api/v1', true)).toBe(false);

		const tools = [
			{ name: 'list_tasks', description: 'Liest.', parameters: { type: 'object', properties: {} } }
		];
		const step = {
			raw: {
				role: 'assistant',
				content: null,
				tool_calls: [
					{
						id: 'm1',
						type: 'function',
						function: { name: 'list_tasks', arguments: { limit: 1 } }
					}
				]
			},
			results: [{ id: 'm1', name: 'list_tasks', output: '[]' }]
		};
		expect(
			buildRequest({ ...base, provider: 'mistral', tools, steps: [step], forbidToolCalls: true })
		).toMatchObject({
			url: 'https://api.mistral.ai/v1/chat/completions',
			headers: { authorization: 'Bearer key' },
			body: {
				model: 'model-1',
				max_tokens: 100,
				tools: [{ type: 'function', function: { name: 'list_tasks', description: 'Liest.' } }],
				tool_choice: 'none',
				messages: [
					{ role: 'system', content: 'Hilf.' },
					...base.messages,
					{
						role: 'assistant',
						content: '',
						tool_calls: [
							{
								id: 'm1',
								type: 'function',
								function: { name: 'list_tasks', arguments: '{"limit":1}' }
							}
						]
					},
					{ role: 'tool', tool_call_id: 'm1', name: 'list_tasks', content: '[]' }
				]
			}
		});
		expect(
			buildRequest({
				...base,
				provider: 'openai_compatible',
				apiBase: 'https://openrouter.ai/api/v1',
				tools,
				steps: [
					{
						raw: {
							role: 'assistant',
							content: [{ type: 'text', text: 'Moment' }],
							tool_calls: [
								{
									function: { name: 'list_tasks', arguments: '{}' }
								}
							]
						},
						results: [{ id: 'list_tasks-0', name: 'list_tasks', output: '[]' }]
					}
				]
			}).body
		).toMatchObject({
			messages: [
				{ role: 'system', content: 'Hilf.' },
				...base.messages,
				{
					role: 'assistant',
					content: 'Moment',
					tool_calls: [
						{
							id: 'list_tasks-0',
							type: 'function',
							function: { name: 'list_tasks', arguments: '{}' }
						}
					]
				},
				{ role: 'tool', tool_call_id: 'list_tasks-0', name: 'list_tasks', content: '[]' }
			]
		});
		expect(
			buildRequest({
				...base,
				provider: 'mistral',
				apiBase: 'http://localhost:4300'
			}).url
		).toBe('http://localhost:4300/v1/chat/completions');
		expect(
			buildRequest({
				...base,
				provider: 'openai_compatible',
				apiKey: '',
				apiBase: 'http://localhost:11434/v1'
			})
		).toMatchObject({
			url: 'http://localhost:11434/v1/chat/completions',
			headers: {}
		});

		const reply = {
			choices: [
				{
					finish_reason: 'length',
					message: {
						role: 'assistant',
						content: 'Mistral-Antwort',
						tool_calls: [
							{
								id: 'tc1',
								type: 'function',
								function: { name: 'list_tasks', arguments: '{"limit":5}' }
							},
							{
								function: { name: 'search_tools', arguments: 'bad-json' }
							}
						]
					}
				}
			]
		};
		expect(answerText('mistral', reply)).toBe('Mistral-Antwort');
		expect(answerText('mistral', { choices: [{}] })).toBe('');
		expect(
			answerText('mistral', { choices: [{ message: { content: [null, { type: 'other' }] } }] })
		).toBe('');
		expect(
			answerText('openai_compatible', {
				choices: [
					{
						message: {
							content: [
								{ type: 'text', text: 'Teil ' },
								{ type: 'text', text: '2' }
							]
						}
					}
				]
			})
		).toBe('Teil 2');
		expect(toolCalls('mistral', reply)).toEqual([
			{ id: 'tc1', name: 'list_tasks', input: { limit: 5 } },
			{ id: 'search_tools-1', name: 'search_tools', input: {} }
		]);
		expect(toolCalls('mistral', {})).toEqual([]);
		expect(rawAnswer('openai_compatible', reply)).toEqual(reply.choices[0].message);
		expect(rawAnswer('openai_compatible', {})).toBeUndefined();

		const fetchMock = vi.fn(async () => Response.json(reply));
		vi.stubGlobal('fetch', fetchMock);
		expect(
			await complete({
				...base,
				provider: 'openai_compatible',
				apiBase: 'http://localhost:11434/v1',
				allowPrivate: true
			})
		).toMatchObject({ ok: true, text: 'Mistral-Antwort', truncated: true });
		expect(fetchMock).toHaveBeenCalledWith(
			'http://localhost:11434/v1/chat/completions',
			expect.objectContaining({ redirect: 'error' })
		);
		// Defense in depth: private base URL is rejected when allowPrivate is false.
		expect(
			await complete({
				...base,
				provider: 'openai_compatible',
				apiBase: 'http://localhost:11434/v1',
				allowPrivate: false
			})
		).toMatchObject({ ok: false, status: 502 });
		expect(await complete({ ...base, provider: 'openai_compatible' })).toMatchObject({
			ok: false,
			status: 502
		});
		expect(
			await complete({ ...base, provider: 'openai_compatible', apiBase: 'not-a-url' })
		).toMatchObject({ ok: false, status: 502 });

		// Own-key 4xx points users to Einstellungen → Zugänge instead of blaming the operator.
		vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('unauthorized', { status: 401 }))
		);
		expect(await complete({ ...base, provider: 'mistral', ownKey: true })).toEqual({
			ok: false,
			status: 502,
			error:
				'Der hinterlegte Zugang oder Endpunkt wurde vom Anbieter abgelehnt. Bitte prüfe Einstellungen → Zugänge.'
		});
		expect(vi.mocked(fetch).mock.calls[0]?.[1]).toMatchObject({ redirect: 'error' });

		// Oversized successful responses are dropped safely.
		vi.stubGlobal(
			'fetch',
			vi.fn(
				async () =>
					new Response('x'.repeat(2 * 1024 * 1024 + 10), {
						status: 200,
						headers: { 'content-type': 'application/json' }
					})
			)
		);
		expect(await complete({ ...base, provider: 'mistral' })).toMatchObject({
			ok: false,
			status: 502,
			error: expect.stringContaining('zu groß')
		});

		// Malformed JSON on 200 returns "keine Antwort".
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('{broken', { status: 200 }))
		);
		expect(await complete({ ...base, provider: 'mistral' })).toMatchObject({
			ok: false,
			status: 502,
			error: expect.stringContaining('keine Antwort')
		});
	});

	it('formats multimodal image and pdf attachments for all five providers', () => {
		const withAttachments = {
			...base,
			messages: [
				{
					role: 'user' as const,
					content: 'Lies den Beleg.',
					attachments: [
						{
							kind: 'image' as const,
							name: 'scan.jpg',
							mimeType: 'image/jpeg' as const,
							data: 'YWJj'
						},
						{ kind: 'pdf' as const, name: 'rechnung.pdf', text: 'Rechnungsbetrag 42 EUR' }
					]
				}
			]
		};
		expect(buildRequest({ ...withAttachments, provider: 'anthropic' }).body).toMatchObject({
			messages: [
				{
					role: 'user',
					content: [
						{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'YWJj' } },
						{ type: 'text', text: '[PDF: rechnung.pdf]\nRechnungsbetrag 42 EUR' },
						{ type: 'text', text: 'Lies den Beleg.' }
					]
				}
			]
		});
		expect(buildRequest({ ...withAttachments, provider: 'openai' }).body).toMatchObject({
			input: [
				{
					role: 'user',
					content: [
						{ type: 'input_text', text: 'Lies den Beleg.' },
						{ type: 'input_image', image_url: 'data:image/jpeg;base64,YWJj' },
						{ type: 'input_text', text: '[PDF: rechnung.pdf]\nRechnungsbetrag 42 EUR' }
					]
				}
			]
		});
		expect(buildRequest({ ...withAttachments, provider: 'gemini' }).body).toMatchObject({
			contents: [
				{
					role: 'user',
					parts: [
						{ text: 'Lies den Beleg.' },
						{ inlineData: { mimeType: 'image/jpeg', data: 'YWJj' } },
						{ text: '[PDF: rechnung.pdf]\nRechnungsbetrag 42 EUR' }
					]
				}
			]
		});
		for (const provider of ['mistral', 'openai_compatible'] as const) {
			expect(
				buildRequest({
					...withAttachments,
					provider,
					apiBase: provider === 'openai_compatible' ? 'https://openrouter.ai/api/v1' : undefined
				}).body
			).toMatchObject({
				messages: [
					{ role: 'system', content: 'Hilf.' },
					{
						role: 'user',
						content: [
							{ type: 'text', text: 'Lies den Beleg.' },
							{ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,YWJj' } },
							{ type: 'text', text: '[PDF: rechnung.pdf]\nRechnungsbetrag 42 EUR' }
						]
					}
				]
			});
		}
	});
});
