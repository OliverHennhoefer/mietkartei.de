import { beforeEach, describe, expect, it, vi } from 'vitest';
import homepage from '../../../../../website/.well-known/security.txt?raw';
import { GET } from './+server';

const env = vi.hoisted(() => ({ HOSTED: false }));
vi.mock('$app/env/private', () => env);

beforeEach(() => {
	env.HOSTED = false;
});

async function securityTxt(origin: string) {
	const response = await GET({ url: new URL(`${origin}/.well-known/security.txt`) } as never);
	expect(response.headers.get('content-type')).toBe('text/plain; charset=utf-8');
	return response.text();
}

describe('security.txt', () => {
	it('names the hosted app or demo as its own canonical address', async () => {
		env.HOSTED = true;
		const text = await securityTxt('https://demo.mietkartei.de');
		expect(text).toBe(
			homepage.replace(
				/^Canonical: .*$/m,
				'Canonical: https://demo.mietkartei.de/.well-known/security.txt'
			)
		);
	});

	it('leaves out Canonical on a self-hosted instance but keeps contact, policy and expiry', async () => {
		const text = await securityTxt('https://mietkartei.example.org');
		expect(text).not.toContain('Canonical:');
		expect(text).toMatch(/^Contact: mailto:/m);
		expect(text).toMatch(/^Expires: /m);
		expect(text).toMatch(/^Policy: /m);
	});
});
