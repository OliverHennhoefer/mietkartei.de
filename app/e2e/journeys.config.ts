import { join } from 'node:path';
import { defineConfig } from '@playwright/test';

// One Node build, two independent instances. A public demo redirects signed-out tenants
// to /demo, so portal links must come from a regular installation.
const port = Number(process.env.E2E_PORT || 4173);
const origin = (port: number) => `http://127.0.0.1:${port}`;
export const demoURL = origin(port + 1);
export const ownerFile = join(import.meta.dirname, '..', '.e2e', 'journeys-owner.json');
const browsers = ['chromium', 'firefox', 'webkit'] as const;
const themes = ['light', 'dark'] as const;
const sizes = [
	{ name: 'desktop', viewport: { width: 1440, height: 900 } },
	{ name: 'phone', viewport: { width: 390, height: 844 } }
];

export default defineConfig({
	workers: 1,
	reporter: process.env.CI ? 'github' : 'list',
	use: { baseURL: origin(port), locale: 'de-DE', timezoneId: 'Europe/Berlin' },
	projects: [
		{ name: 'setup', testMatch: 'journeys.setup.ts' },
		...browsers.flatMap((browserName, browser) =>
			sizes.flatMap(({ name, viewport }, size) =>
				themes.map((colorScheme, theme) => ({
					name: `${browserName}-${name}-${colorScheme}`,
					testMatch: 'journeys.spec.ts',
					dependencies: ['setup'],
					use: {
						browserName,
						viewport,
						colorScheme,
						hasTouch: name === 'phone',
						// Firefox supports touch and narrow viewports but not isMobile.
						isMobile: name === 'phone' && browserName !== 'firefox',
						launchOptions:
							browserName === 'chromium' && process.env.PLAYWRIGHT_CHROMIUM_PATH
								? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH }
								: {},
						// Keep each project's demo starts and portal posts within its own rate limit.
						extraHTTPHeaders: {
							'cf-connecting-ip': `192.0.2.${1 + browser * 4 + size * 2 + theme}`
						}
					}
				}))
			)
		)
	],
	webServer: [port, port + 1].map((serverPort) => ({
		cwd: `${import.meta.dirname}/..`,
		command: 'node server.js',
		url: `${origin(serverPort)}/health`,
		reuseExistingServer: false,
		env: {
			HOST: '127.0.0.1',
			PORT: String(serverPort),
			DATABASE_PATH: ':memory:',
			DATA_DIR: `.e2e/journeys-${serverPort}`,
			ADDRESS_HEADER: 'cf-connecting-ip',
			MAIL_TRANSPORT: 'outbox',
			GEOCODER_URL: 'off',
			UPDATE_CHECK_URL: 'off',
			DEMO: String(serverPort !== port),
			E2E: String(serverPort === port)
		}
	}))
});
