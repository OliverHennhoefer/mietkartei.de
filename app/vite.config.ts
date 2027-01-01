import { coverageConfigDefaults, defineConfig } from 'vitest/config';
import cloudflare from '@sveltejs/adapter-cloudflare';
import node from '@sveltejs/adapter-node';
import { sveltekit } from '@sveltejs/kit/vite';
import type { Adapter } from '@sveltejs/kit';
import { copyFileSync, readFileSync, renameSync, rmSync } from 'node:fs';

// The version shown at the bottom of the sidebar; set in package.json for each release.
const { version } = JSON.parse(readFileSync(new URL('package.json', import.meta.url), 'utf8'));

/**
 * adapter-cloudflare, with worker.js in front of the worker it builds: the adapter's worker only
 * answers requests, worker.js also runs the cron trigger. The adapter's entry is renamed and
 * worker.js takes its place, so the wrangler.json the adapter writes next to it stays valid.
 *
 * That wrangler.json is wrangler.jsonc resolved for one environment, and the adapter also points
 * every later wrangler command in app/ at it through .wrangler/deploy/config.json. wrangler then
 * ignores --env, so `wrangler secret put … --env demo` would reach the Worker built last. The
 * pointer is removed: deploys name the built config with --config, everything else reads
 * wrangler.jsonc as before.
 */
function withScheduledJobs(adapter: Adapter): Adapter {
	return {
		...adapter,
		async adapt(builder) {
			await adapter.adapt(builder);
			const worker = `${builder.getBuildDirectory('cloudflare')}/worker`;
			renameSync(`${worker}/index.js`, `${worker}/app-worker.js`);
			copyFileSync(new URL('worker.js', import.meta.url), `${worker}/index.js`);
			rmSync(new URL('.wrangler/deploy/config.json', import.meta.url), { force: true });
		}
	};
}

// The same code builds for self-hosting (Node, one SQLite file) and for Cloudflare Workers (D1).
const target = process.env.DEPLOY_TARGET || 'node';
// The tests of the limits per account need them on, as on the hosted variant;
// quotas.self-hosted.spec.ts checks an instance without. Set here, since the variables of
// $app/env/private are read before test.env applies. Same for UPDATE_CHECK_URL, so no test hits
// the public release feed unless it mocks $app/env/private.
if (process.env.VITEST) {
	process.env.ACCOUNT_LIMITS ??= 'on';
	process.env.UPDATE_CHECK_URL ??= 'off';
}
if (target !== 'node' && target !== 'cloudflare') {
	throw new Error('DEPLOY_TARGET must be "node" or "cloudflare"');
}

export default defineConfig({
	plugins: [
		{
			// PDF.js imports these scan decoders by their exact filenames inside the worker.
			// Emit them without Vite's asset hashes and keep their licenses alongside them.
			name: 'pdfjs-scan-decoders',
			apply: 'build',
			buildStart() {
				if (this.environment.config.build.ssr) return;
				for (const file of [
					'jbig2_nowasm_fallback.js',
					'openjpeg_nowasm_fallback.js',
					'LICENSE_JBIG2',
					'LICENSE_OPENJPEG',
					'LICENSE_PDFJS_JBIG2',
					'LICENSE_PDFJS_OPENJPEG'
				]) {
					this.emitFile({
						type: 'asset',
						fileName: 'pdfjs/' + file,
						source: readFileSync(new URL('node_modules/pdfjs-dist/wasm/' + file, import.meta.url))
					});
				}
			}
		},
		sveltekit({
			compilerOptions: {
				// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},
			// WRANGLER_CONFIG names another configuration than app/wrangler.jsonc, such as the one of a
			// self-hosted copy (../wrangler.jsonc); CLOUDFLARE_ENV picks one of its environments.
			adapter:
				target === 'cloudflare'
					? withScheduledJobs(cloudflare({ config: process.env.WRANGLER_CONFIG }))
					: node(),
			// The hook checks the origin of form posts instead, with an exception for the OAuth
			// token endpoint; see #lib/server/csrf.ts.
			csrf: { trustedOrigins: ['*'] },
			// Only the app's own scripts and styles run; SvelteKit adds a nonce to the inline ones it
			// renders. Nothing may frame the app, and forms only post to it.
			csp: {
				mode: 'auto',
				directives: {
					'default-src': ['self'],
					// Cloudflare Turnstile, the bot check of registration and the demo, loads its script
					// from there and shows its challenge in a frame from there. The app's own PDFs
					// show in a frame of the preview dialog.
					'script-src': ['self', 'https://challenges.cloudflare.com'],
					'frame-src': ['self', 'https://challenges.cloudflare.com'],
					'style-src': ['self'],
					// SvelteKit's route announcer for screen readers is hidden with a style attribute.
					// Style attributes cannot run scripts; <style> elements still need the nonce.
					'style-src-attr': ['unsafe-inline'],
					'img-src': ['self', 'data:'],
					'font-src': ['self'],
					'connect-src': ['self'],
					'object-src': ['none'],
					'base-uri': ['none'],
					// The subscription page's forms answer with a redirect to Stripe Checkout or the
					// Customer Portal, and the Bankabruf's with one to Enable Banking, which a browser
					// without JavaScript follows as part of the post.
					'form-action': [
						'self',
						'https://checkout.stripe.com',
						'https://billing.stripe.com',
						'https://*.enablebanking.com'
					],
					'frame-ancestors': ['none']
				}
			}
		})
	],
	define: {
		// Replaced at build time, so the bundle for one target never contains the other's driver.
		__DEPLOY_TARGET__: JSON.stringify(target),
		__APP_VERSION__: JSON.stringify(version),
		__APP_REVISION__: JSON.stringify(process.env.APP_REVISION || null)
	},
	server: {
		// The logo and favicon are shared with the website and docs in ../assets/brand.
		fs: { allow: ['../assets/brand'] }
	},
	test: {
		globalSetup: ['./src/lib/server/testing-setup.ts'],
		// Integration tests that seed the full eight-year demo or scan the source tree can exceed
		// Vitest's 5 s default under V8 coverage on slower CI runners.
		testTimeout: 20_000,
		hookTimeout: 20_000,
		expect: { requireAssertions: true },
		// No test asks the public geocoder or release feed; unit tests pass their own fetch.
		env: { GEOCODER_URL: 'off', UPDATE_CHECK_URL: 'off' },
		// CI uploads the lcov report to Codecov; the e2e tests are not part of the coverage. The
		// unit tests never render a component, so the .svelte files are left out: their markup is
		// what the Playwright tests click through on both targets, and logic worth a unit test
		// belongs in a .ts module. Also left out: the unit test fixtures and the /api/e2e routes,
		// which exist only for the end-to-end tests.
		coverage: {
			provider: 'v8',
			include: ['src/**/*.{js,ts}'],
			exclude: [
				...coverageConfigDefaults.exclude,
				'src/**/*.d.ts',
				'src/lib/server/testing.ts',
				'src/lib/server/testing-setup.ts',
				'src/routes/api/e2e/**'
			],
			reporter: ['text-summary', 'lcov']
		},
		projects: [
			{
				extends: './vite.config.ts',
				test: {
					name: 'server',
					environment: 'node',
					include: ['src/**/*.{test,spec}.{js,ts}'],
					exclude: ['src/**/*.svelte.{test,spec}.{js,ts}', 'src/**/*.cloudflare.spec.ts']
				}
			},
			{
				// The same modules built for the cloudflare target, to test which binding each one
				// picks there. Their coverage is merged with the node run.
				extends: './vite.config.ts',
				define: { __DEPLOY_TARGET__: JSON.stringify('cloudflare') },
				test: {
					name: 'cloudflare',
					environment: 'node',
					include: ['src/**/*.cloudflare.spec.ts']
				}
			}
		]
	}
});
