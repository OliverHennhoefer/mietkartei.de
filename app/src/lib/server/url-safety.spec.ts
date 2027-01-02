import { describe, expect, it } from 'vitest';
import { allowedRemoteHost, validRemoteUrl } from './url-safety';

describe('url-safety', () => {
	it('blocks private, loopback, metadata and internal hosts when allowPrivate is false', () => {
		for (const bad of [
			'http://example.com',
			'https://localhost/v1',
			'https://sub.localhost/v1',
			'https://mybox.local/v1',
			'https://service.internal/v1',
			'https://ollama/v1',
			'https://127.0.0.1/v1',
			'https://10.0.0.1/v1',
			'https://172.16.0.1/v1',
			'https://172.31.255.255/v1',
			'https://192.168.1.1/v1',
			'https://100.64.0.1/v1',
			'https://169.254.169.254/latest',
			'https://0.0.0.0/v1',
			'https://224.0.0.1/v1',
			'https://[::]/v1',
			'https://[::1]/v1',
			'https://[fc00::1]/v1',
			'https://[fd00::1]/v1',
			'https://[ff02::1]/v1',
			'https://[fe80::1]/v1',
			'https://[::ffff:127.0.0.1]/v1',
			'https://[::ffff:169.254.169.254]/v1',
			'https://user:pass@example.com/v1',
			'not-a-url'
		]) {
			expect(validRemoteUrl(bad, false), bad).toBe(false);
		}
		expect(validRemoteUrl('https://api.mistral.ai/v1', false)).toBe(true);
		expect(validRemoteUrl('https://[::ffff:8.8.8.8]/v1', false)).toBe(true);
		expect(validRemoteUrl('https://' + 'a'.repeat(500) + '.com', false)).toBe(false);
	});

	it('allows local and private HTTP(S) endpoints when allowPrivate is true but still blocks link-local', () => {
		expect(validRemoteUrl('http://localhost:11434/v1', true)).toBe(true);
		expect(validRemoteUrl('http://ollama:11434/v1', true)).toBe(true);
		expect(validRemoteUrl('http://192.168.1.10:11434/v1', true)).toBe(true);
		expect(validRemoteUrl('http://[::1]:11434/v1', true)).toBe(true);
		expect(validRemoteUrl('http://[::ffff:127.0.0.1]:11434/v1', true)).toBe(true);
		expect(validRemoteUrl('http://169.254.169.254/latest', true)).toBe(false);
		expect(validRemoteUrl('http://[::ffff:169.254.169.254]/v1', true)).toBe(false);
		expect(validRemoteUrl('http://[fe80::1]/v1', true)).toBe(false);
		expect(validRemoteUrl('http://user:pass@localhost:11434/v1', true)).toBe(false);
		expect(allowedRemoteHost('192.168.1.5', true)).toBe(true);
		expect(allowedRemoteHost('192.168.1.5', false)).toBe(false);
		expect(validRemoteUrl('https://999.0.0.1/v1', false)).toBe(false);
	});
});
