import { describe, expect, it } from 'vitest';
import { allowedRemoteHost, validRemoteUrl } from './url-safety';

describe('url-safety', () => {
	it('blocks private, loopback, metadata, embedding IPv6, public HTTP and internal hosts when allowPrivate is false', () => {
		for (const bad of [
			'http://example.com',
			'https://localhost/v1',
			'https://sub.localhost/v1',
			'https://mybox.local/v1',
			'https://service.internal/v1',
			'https://ollama/v1',
			'https://metadata.google.internal/computeMetadata/v1',
			'https://sub.metadata.google.internal/v1',
			'https://metadata.goog/v1',
			'https://127.0.0.1/v1',
			'https://10.0.0.1/v1',
			'https://172.16.0.1/v1',
			'https://172.31.255.255/v1',
			'https://192.168.1.1/v1',
			'https://100.64.0.1/v1',
			'https://100.100.100.200/latest',
			'https://169.254.169.254/latest',
			'https://0.0.0.0/v1',
			'https://224.0.0.1/v1',
			'https://[::]/v1',
			'https://[::1]/v1',
			'https://[::127.0.0.1]/v1',
			'https://[fc00::1]/v1',
			'https://[fd00::1]/v1',
			'https://[fd00:ec2::254]/v1',
			'https://[64:ff9b::169.254.169.254]/v1',
			'https://[64:ff9b:1::1]/v1',
			'https://[2002:a9fe:a9fe::]/v1',
			'https://[fec0::1]/v1',
			'https://[ff02::1]/v1',
			'https://[fe80::1]/v1',
			'https://[::ffff:127.0.0.1]/v1',
			'https://[::ffff:8.8.8.8]/v1',
			'https://[::ffff:169.254.169.254]/v1',
			'https://user:pass@example.com/v1',
			'not-a-url'
		]) {
			expect(validRemoteUrl(bad, false), bad).toBe(false);
		}
		expect(validRemoteUrl('https://api.mistral.ai/v1', false)).toBe(true);
		expect(validRemoteUrl('https://[2001:db8::1]/v1', false)).toBe(true);
		expect(validRemoteUrl('https://' + 'a'.repeat(500) + '.com', false)).toBe(false);
	});

	it('allows local and private HTTP(S) endpoints when allowPrivate is true but blocks metadata, embedding IPv6, and public HTTP', () => {
		expect(validRemoteUrl('http://localhost:11434/v1', true)).toBe(true);
		expect(validRemoteUrl('http://ollama:11434/v1', true)).toBe(true);
		expect(validRemoteUrl('http://home.local:11434/v1', true)).toBe(true);
		expect(validRemoteUrl('http://192.168.1.10:11434/v1', true)).toBe(true);
		expect(validRemoteUrl('http://10.0.0.5:11434/v1', true)).toBe(true);
		expect(validRemoteUrl('http://[::1]:11434/v1', true)).toBe(true);
		expect(validRemoteUrl('http://[fd00::1]:11434/v1', true)).toBe(true);
		expect(validRemoteUrl('https://openrouter.ai/api/v1', true)).toBe(true);
		expect(validRemoteUrl('https://[2001:db8::1]/v1', true)).toBe(true);
		// Plaintext HTTP to public internet hosts is rejected even when allowPrivate is true.
		expect(validRemoteUrl('http://openrouter.ai/api/v1', true)).toBe(false);
		expect(validRemoteUrl('http://8.8.8.8/v1', true)).toBe(false);
		expect(validRemoteUrl('http://[2001:db8::1]/v1', true)).toBe(false);
		expect(validRemoteUrl('ftp://localhost/v1', true)).toBe(false);
		// Metadata and IPv4-embedding IPv6 ranges are unconditionally blocked everywhere.
		for (const blocked of [
			'http://169.254.169.254/latest',
			'http://100.100.100.200/latest',
			'https://metadata.google.internal/v1',
			'http://metadata.goog/v1',
			'http://[::ffff:127.0.0.1]:11434/v1',
			'http://[::ffff:169.254.169.254]/v1',
			'https://[fd00:ec2::254]/latest',
			'https://[64:ff9b::169.254.169.254]/v1',
			'https://[64:ff9b:1::1]/v1',
			'https://[::127.0.0.1]/v1',
			'https://[2002:7f00:1::]/v1',
			'http://[fe80::1]/v1',
			'http://[fec0::1]/v1',
			'http://user:pass@localhost:11434/v1'
		]) {
			expect(validRemoteUrl(blocked, true), blocked).toBe(false);
		}
		expect(allowedRemoteHost('192.168.1.5', true)).toBe(true);
		expect(allowedRemoteHost('192.168.1.5', false)).toBe(false);
		expect(allowedRemoteHost('metadata.google.internal', true)).toBe(false);
		expect(allowedRemoteHost('[fd00:ec2::254]', true)).toBe(false);
		expect(allowedRemoteHost('[::ffff:127.0.0.1]', true)).toBe(false);
		expect(allowedRemoteHost('[::ffff:999.0.0.1]', true)).toBe(false);
		expect(allowedRemoteHost('[1.2.3.4]', true)).toBe(false);
		expect(allowedRemoteHost('[1::2::3]', true)).toBe(false);
		expect(allowedRemoteHost('[1:2:3:4:5:6:7]', true)).toBe(false);
		expect(allowedRemoteHost('[1:2:3:4::5:6:7:8]', true)).toBe(false);
		expect(allowedRemoteHost('[zzzz::1]', true)).toBe(false);
		expect(allowedRemoteHost('[2001:0db8:0000:0000:0000:0000:0000:0001]', false)).toBe(true);
		expect(validRemoteUrl('https://999.0.0.1/v1', false)).toBe(false);
	});
});
