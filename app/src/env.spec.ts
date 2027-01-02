import { describe, expect, it } from 'vitest';
import { variables } from './env';

function read(name: keyof typeof variables, value: string | undefined) {
	const schema = variables[name].schema as {
		'~standard': { validate(value: unknown): { value?: unknown; issues?: { message: string }[] } };
	};
	return schema['~standard'].validate(value);
}

describe('environment variables', () => {
	it('falls back to the defaults of a self-hosted instance', () => {
		expect(read('DATABASE_PATH', undefined)).toEqual({ value: './data/mietkartei.db' });
		expect(read('MAIL_TRANSPORT', '')).toEqual({ value: 'console' });
		expect(read('MAIL_FROM', '')).toEqual({ value: 'mietkartei <noreply@mietkartei.de>' });
		expect(read('STRIPE_API_BASE', '')).toEqual({ value: 'https://api.stripe.com' });
		expect(read('ORIGIN', undefined)).toEqual({ value: '' });
	});

	it('lets every variable be unset', () => {
		for (const name of Object.keys(variables) as (keyof typeof variables)[]) {
			expect(read(name, undefined).issues).toBeUndefined();
		}
	});

	it('takes only the known mail transports', () => {
		expect(read('MAIL_TRANSPORT', 'resend')).toEqual({ value: 'resend' });
		expect(read('MAIL_TRANSPORT', 'smtp')).toEqual({
			issues: [{ message: 'MAIL_TRANSPORT is "console", "resend" or "outbox"' }]
		});
	});

	it('turns on billing, the demo, the hosted variant and the test routes only with "true"', () => {
		for (const name of ['BILLING_REQUIRED', 'DEMO', 'E2E', 'HOSTED'] as const) {
			expect(read(name, 'true')).toEqual({ value: true });
			expect(read(name, '1')).toEqual({ value: false });
		}
	});

	it('takes only the known assistant providers and whole-number limits', () => {
		expect(read('ASSISTANT_PROVIDER', 'gemini')).toEqual({ value: 'gemini' });
		expect(read('ASSISTANT_PROVIDER', 'mistral').issues).toBeDefined();
		for (const name of ['ASSISTANT_MONTHLY_LIMIT', 'ASSISTANT_DAILY_LIMIT'] as const) {
			expect(read(name, '30')).toEqual({ value: 30 });
			expect(read(name, '0')).toEqual({ value: 0 });
			expect(read(name, '-1').issues).toBeDefined();
			expect(read(name, 'viele').issues).toBeDefined();
		}
		expect(read('ASSISTANT_API_BASE', 'http://localhost:4300')).toEqual({
			value: 'http://localhost:4300'
		});
		expect(read('ASSISTANT_PRIVACY_URL', 'https://example.org/datenschutz')).toEqual({
			value: 'https://example.org/datenschutz'
		});
	});

	it('normalizes INBOUND_EMAIL_DOMAIN and keeps INBOUND_EMAIL_SECRET optional', () => {
		expect(read('INBOUND_EMAIL_SECRET', undefined)).toEqual({ value: '' });
		expect(read('INBOUND_EMAIL_SECRET', 'super-secret')).toEqual({ value: 'super-secret' });
		expect(read('INBOUND_EMAIL_DOMAIN', undefined)).toEqual({ value: '' });
		expect(read('INBOUND_EMAIL_DOMAIN', '  @Eingang.Mietkartei.DE ')).toEqual({
			value: 'eingang.mietkartei.de'
		});
	});
});
