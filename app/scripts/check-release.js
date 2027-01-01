// A temporary authenticated Wrangler session calls the deployed Workers, including live D1.
// No public probe route or exception to the site's browser protections is needed.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { getPlatformProxy } from 'wrangler';
import { activeWorker, homepageFeed, production, retry } from '../../.github/release/checks.mjs';

const phase = process.argv[2];
const { TAG: tag, GITHUB_SHA: sha, WORKER_VERSION: worker } = process.env;
assert.ok(['preflight', 'deployed', 'homepage'].includes(phase));
if (phase === 'preflight') await retry(() => activeWorker());
if (phase === 'deployed') {
	assert.ok(worker, 'Missing Wrangler deployment output');
	await retry(() => activeWorker(worker));
}

const session = await getPlatformProxy({
	configPath: fileURLToPath(new URL('./release-bindings.jsonc', import.meta.url)),
	remoteBindings: true,
	persist: false,
	envFiles: []
});
try {
	const { APP, HOMEPAGE } = session.env;
	if (phase === 'preflight') {
		await retry(() => production(APP));
		await retry(() => homepageFeed(HOMEPAGE));
	} else if (phase === 'deployed') {
		await retry(() => production(APP, { tag, sha }), 6);
	} else {
		assert.ok(tag);
		await retry(() => homepageFeed(HOMEPAGE, tag), 6);
	}
} finally {
	await session.dispose();
}
