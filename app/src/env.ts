import { defineEnvVars } from '@sveltejs/kit/env';
import { RELEASE_FEED_URL } from './lib/release-feed';

export const variables = defineEnvVars({
	DATABASE_PATH: {
		description: 'Path of the SQLite database file. Only used by the node target.',
		schema: (value) => value || './data/mietkartei.db'
	},
	DATA_DIR: {
		description:
			'Directory for uploaded documents. Only used by the node target. Defaults to a ' +
			'"documents" directory next to the database file, so one volume holds both.',
		schema: (value) => value || ''
	},
	BACKUP_DIR: {
		description:
			'Directory for the daily copies of the database and the mirror of the documents. Only used ' +
			'by the node target. Defaults to a "backups" directory next to the database file; point it ' +
			'at a second disk or share so a copy survives the data folder. "off" turns them off.',
		schema: (value) => value || ''
	},
	REGISTRATION_EMAILS: {
		description:
			'Email addresses that may register, besides those of FREE_ACCOUNT_EMAILS on the hosted variant, separated by commas, semicolons or whitespace. Set, only they can, each through ' +
			'a link mailed to it. Unset, a ' +
			'self-hosted instance lets only the first person register, who takes over the existing ' +
			'data, and the hosted variant lets nobody. Keep it a secret on the hosted variant.',
		schema: (value) => value || ''
	},
	SETUP_CODE: {
		description:
			'A code the first person must enter to register on an instance without REGISTRATION_EMAILS, ' +
			'so nobody else can take over a fresh instance that is already public, such as one on ' +
			'workers.dev. Unset, the first person registers without one. A secret.',
		schema: (value) => value || ''
	},
	HOSTED: {
		description:
			'"true" only on app.mietkartei.de and its demo: without REGISTRATION_EMAILS nobody may ' +
			'register, not even into an empty database, and the app announces its launch. Self-hosted ' +
			'instances, also on Cloudflare, leave it unset.',
		schema: (value) => value === 'true'
	},
	ACCOUNT_LIMITS: {
		description:
			'"on": every account has upper limits, e.g. 2,000 documents or 1 GB of them, 500 ' +
			'properties (src/lib/server/quotas.ts), so one account cannot fill a database that many ' +
			'share. Always on with HOSTED. A self-hosted instance has none unless it sets "on", e.g. ' +
			'when people it does not know may register.',
		schema: (value) => value === 'on'
	},
	TURNSTILE_SITE_KEY: {
		description:
			'Site key of a Cloudflare Turnstile widget. Together with TURNSTILE_SECRET_KEY it puts the ' +
			"bot check on the registration form and the demo's start; unset, they have none. The " +
			'hosted variant sets both.',
		schema: (value) => value || ''
	},
	TURNSTILE_SECRET_KEY: {
		description: 'Secret key of the Turnstile widget, for the server-side check of its token.',
		schema: (value) => value || ''
	},
	ORIGIN: {
		description:
			'Public URL of the app, e.g. "https://mietkartei.example.de". On node server.js derives ' +
			'the request origin from it; password reset mails need it unless the app is opened at localhost.',
		schema: (value) => value || ''
	},
	MAIL_TRANSPORT: {
		description:
			'How mails (password reset, invitations, address confirmation) are sent: "console" ' +
			'(default) logs them, which the cloudflare target refuses, "resend" uses the Resend HTTP ' +
			'API with MAIL_API_KEY and MAIL_FROM, "outbox" stores them in the database for tests.',
		schema: (value) => {
			if (!value) return 'console' as const;
			if (value === 'console' || value === 'resend' || value === 'outbox') return value;
			throw new Error('MAIL_TRANSPORT is "console", "resend" or "outbox"');
		}
	},
	MAIL_API_KEY: {
		description:
			'API key of the mail provider, for MAIL_TRANSPORT=resend. A secret on the hosted variant.',
		schema: (value) => value || ''
	},
	MAIL_FROM: {
		description: 'Sender address, e.g. "mietkartei <noreply@mietkartei.de>".',
		schema: (value) => value || 'mietkartei <noreply@mietkartei.de>'
	},
	INBOUND_EMAIL_SECRET: {
		description:
			'Secret bearer token (at least 32 characters) authenticating POST /api/inbound-email ' +
			'deliveries from Cloudflare Email Routing or a webhook adapter. Unset, the inbound email ' +
			'receipt inbox is disabled. A secret.',
		schema: (value) => {
			const trimmed = value?.trim() ?? '';
			if (!trimmed) return '';
			if (trimmed.length < 32) {
				throw new Error('INBOUND_EMAIL_SECRET must be at least 32 characters');
			}
			return trimmed;
		}
	},
	INBOUND_EMAIL_DOMAIN: {
		description:
			'Optional domain used to display the forwarding address in Einstellungen → E-Mail-Eingang, ' +
			'e.g. "eingang.mietkartei.de" (produces "belege+<token>@eingang.mietkartei.de").',
		schema: (value) => (value ? value.trim().replace(/^@+/, '').toLowerCase() : '')
	},
	GENESIS_API_TOKEN: {
		description:
			'API token of a GENESIS-Online account of Destatis (free registration at ' +
			'genesis.destatis.de). Set, the app fetches the Verbraucherpreisindex for index rents ' +
			'from Destatis; unset, it has no VPI values. A secret on the hosted variant.',
		schema: (value) => value || ''
	},
	MAP_TILES_PATH: {
		description:
			'Path of a PMTiles archive with vector tiles of OpenStreetMap in the Protomaps schema, e.g. ' +
			'an extract of Germany (see docs/selbst-hosten.md). Set, the property list shows each ' +
			'property on a small street map; unset, on an outline map of Germany. Only used by the node ' +
			'target; the cloudflare target reads the map from the R2 bucket MAP.',
		schema: (value) => value || ''
	},
	GEOCODER_URL: {
		description:
			'Search endpoint of a Nominatim server that turns property addresses into map positions, ' +
			'asked once per address when it is saved. Defaults to the public server of OpenStreetMap; ' +
			'"off" asks none and places properties by their postal code.',
		schema: (value) => value || 'https://nominatim.openstreetmap.org/search'
	},
	STRIPE_SECRET_KEY: {
		description:
			'Stripe secret key (sk_test_… in test mode). Together with STRIPE_PRICE_ID it turns on the ' +
			'subscription of the hosted variant; unset, a self-hosted instance shows nothing of it. ' +
			'A secret on the hosted variant.',
		schema: (value) => value || ''
	},
	STRIPE_PRICE_ID: {
		description: 'Stripe price of the monthly subscription at the regular price (price_…).',
		schema: (value) => value || ''
	},
	STRIPE_YEARLY_PRICE_ID: {
		description:
			'Stripe price of the yearly subscription (price_…). Unset, only the monthly one is offered.',
		schema: (value) => value || ''
	},
	ENABLE_BANKING_APP_ID: {
		description:
			'Application id at Enable Banking (enablebanking.com). Together with ' +
			'ENABLE_BANKING_PRIVATE_KEY it turns on the Bankabruf, which fetches the transactions of ' +
			'a bank account instead of a file import; unset, there is none.',
		schema: (value) => value || ''
	},
	ENABLE_BANKING_PRIVATE_KEY: {
		description:
			'The private key of that application as PKCS#8 PEM ("-----BEGIN PRIVATE KEY-----"); ' +
			'line breaks may be written as \\n. A secret.',
		schema: (value) => value || ''
	},
	BANK_SYNC_EMAILS: {
		description:
			'Email addresses whose accounts get the Bankabruf, separated by commas, semicolons or ' +
			'whitespace: an account whose owner currently has one of them sees it. Unset, every account ' +
			'of an instance with an Enable Banking application does. The hosted variant sets it, since ' +
			'an application without a contract only fetches the accounts linked to it. A secret on the ' +
			'hosted variant.',
		schema: (value) => value || ''
	},
	ENABLE_BANKING_API_BASE: {
		description: 'Base URL of the Enable Banking API; the tests point it at a fake.',
		schema: (value) => value || 'https://api.enablebanking.com'
	},
	VAPID_PRIVATE_KEY: {
		description:
			'The key the server signs its push Mitteilungen with (VAPID), a P-256 key as PKCS#8 PEM ' +
			'("-----BEGIN PRIVATE KEY-----"); line breaks may be written as \\n. Unset, the app offers ' +
			'no Mitteilungen on phones and computers. Create one with "openssl ecparam -name ' +
			'prime256v1 -genkey -noout | openssl pkcs8 -topk8 -nocrypt" and never change it: every ' +
			'device subscribed with the old key has to be connected again. A secret.',
		schema: (value) => value || ''
	},
	STRIPE_WEBHOOK_SECRET: {
		description:
			'Signing secret of the Stripe webhook endpoint /api/webhooks/stripe (whsec_…). A secret ' +
			'on the hosted variant.',
		schema: (value) => value || ''
	},
	STRIPE_API_BASE: {
		description: 'Base URL of the Stripe API; the end-to-end tests point it at a fake server.',
		schema: (value) => value || 'https://api.stripe.com'
	},
	BILLING_REQUIRED: {
		description:
			'"true": once the 30-day trial has ended, accounts without an active subscription can ' +
			'only read. Only with the Stripe keys.',
		schema: (value) => value === 'true'
	},
	FREE_ACCOUNT_EMAILS: {
		description:
			'Email addresses whose accounts never pay, separated by commas, semicolons or whitespace: an ' +
			'account whose owner currently has one of them is free, with no trial, notice or read-only ' +
			'state. A secret on the hosted variant.',
		schema: (value) => value || ''
	},
	TRIAL_FINGERPRINT_KEY: {
		description:
			'Secret key for the fingerprints of addresses that had a free trial, so an address gets only ' +
			'one trial, even after its account was deleted. Unset, every new account gets a trial. A ' +
			'long random string, a secret on the hosted variant.',
		schema: (value) => value || ''
	},
	FEEDBACK_URL: {
		description:
			'Where the feedback form in the app sends what people write: by default the central ' +
			'endpoint of mietkartei.de (https://app.mietkartei.de/api/feedback), which mails it to the ' +
			'developers, so a self-hosted instance reaches them as well. It sends the title, the ' +
			'description and technical context (version, page, browser), never an email address or ' +
			'data of the account. "off" hides the form. The hosted variant mails it itself.',
		schema: (value) => value || 'https://app.mietkartei.de/api/feedback'
	},
	UPDATE_CHECK_URL: {
		description:
			'Static release feed a self-hosted instance checks once a day and on request under ' +
			'Einstellungen → Updates (GitHub Releases). Sends no account or user ' +
			'data. "off" disables outbound checks; the bundled changelog remains readable. Unused on ' +
			'the hosted variant (HOSTED=true) and the demo.',
		schema: (value) => value || RELEASE_FEED_URL
	},
	ASSISTANT_PROVIDER: {
		description:
			'Provider of the chat assistant at the bottom right of the app, which answers questions ' +
			'about using mietkartei and about renting from the documentation: "anthropic", "openai", ' +
			'"gemini", "mistral" or "openai_compatible". Together with ASSISTANT_API_KEY (or ' +
			'ASSISTANT_API_BASE and ASSISTANT_MODEL for "openai_compatible") it turns the assistant on; ' +
			'unset, the app shows none. Questions go to that provider, never data of the account. The ' +
			'demo shows the assistant with a fixed text without a key.',
		schema: (value) => {
			if (!value) return '' as const;
			if (
				value === 'anthropic' ||
				value === 'openai' ||
				value === 'gemini' ||
				value === 'mistral' ||
				value === 'openai_compatible'
			)
				return value;
			throw new Error(
				'ASSISTANT_PROVIDER is "anthropic", "openai", "gemini", "mistral" or "openai_compatible"'
			);
		}
	},
	ASSISTANT_API_KEY: {
		description:
			'API key at the provider of ASSISTANT_PROVIDER (optional for "openai_compatible", e.g. local Ollama). A secret.',
		schema: (value) => value || ''
	},
	ASSISTANT_MODEL: {
		description:
			'Model of the chat assistant. Required for "openai_compatible"; otherwise defaults to a ' +
			'small, inexpensive model of the provider (src/lib/server/assistant/providers.ts).',
		schema: (value) => value || ''
	},
	ASSISTANT_MONTHLY_LIMIT: {
		description:
			'Questions per account and calendar month. Unset, 50 on the hosted variant and no limit on ' +
			'a self-hosted instance. The demo always allows 2 real answers per visitor.',
		schema: (value) => {
			if (!value) return undefined;
			const limit = Number(value);
			if (!Number.isInteger(limit) || limit < 0)
				throw new Error('ASSISTANT_MONTHLY_LIMIT is a whole number, 0 for no limit');
			return limit;
		}
	},
	ASSISTANT_DAILY_LIMIT: {
		description:
			'Answers per day for the whole instance, all accounts together, so a flood of demo or ' +
			'sign-up accounts cannot run up the provider bill. Unset, 200 in the demo, 1000 on the ' +
			'hosted variant and no limit on a self-hosted instance; 0 for no limit.',
		schema: (value) => {
			if (!value) return undefined;
			const limit = Number(value);
			if (!Number.isInteger(limit) || limit < 0)
				throw new Error('ASSISTANT_DAILY_LIMIT is a whole number, 0 for no limit');
			return limit;
		}
	},
	ASSISTANT_API_BASE: {
		description:
			"Another origin for the API of ASSISTANT_PROVIDER, e.g. a company's proxy; the screenshots point it at a fake.",
		schema: (value) => value || ''
	},
	PAPERLESS_ALLOWED_URLS: {
		description:
			'Exact Paperless-ngx base URLs trusted by this self-hosted instance, separated by commas.',
		schema: (value) => value || ''
	},
	PAPERLESS_KEY_SECRET: {
		description:
			'Stable random secret for the Paperless API token. Store it separately from the database.',
		schema: (value) => value || ''
	},
	TOTP_KEY_SECRET: {
		description:
			'Stable random secret for authenticator keys. Preserve it separately from the database. ' +
			'Without it new setup is unavailable and existing users need a recovery code.',
		schema: (value) => value || ''
	},
	ASSISTANT_KEY_SECRET: {
		description:
			'Secret that encrypts the API keys accounts store for the chat assistant under Zugänge. ' +
			'Unset, accounts cannot store a key of their own. A long random string, a secret; ' +
			'changing it makes the stored keys unreadable, so their owners enter them again.',
		schema: (value) => value || ''
	},
	ASSISTANT_PRIVACY_URL: {
		description:
			'Address of the privacy notice the consent step of the chat assistant links to. The hosted ' +
			"variant links its own; a self-hosted instance names its operator's, as the operator is " +
			'responsible for passing the questions on.',
		schema: (value) => value || ''
	},
	DEMO: {
		description:
			'"true" makes the instance the public demo: every visitor starts an account of their own ' +
			'with the demo data at /demo, signed in without a password, deleted after 24 hours. Only ' +
			'for demo.mietkartei.de.',
		schema: (value) => value === 'true'
	},
	E2E: {
		description:
			'"true" enables the /api/e2e routes the end-to-end tests use to seed data and read the ' +
			'mail outbox. Never set it elsewhere.',
		schema: (value) => value === 'true'
	}
});
