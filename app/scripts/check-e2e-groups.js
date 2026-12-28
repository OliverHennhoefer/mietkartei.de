// Compare the tests Playwright actually selects, including project dependencies. A file count
// would miss a test moving between projects or the same test running in both groups.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const appDir = new URL('..', import.meta.url);
const cli = fileURLToPath(import.meta.resolve('@playwright/test/cli'));

function tests(suite) {
	return [
		...(suite.specs ?? []).flatMap((spec) =>
			spec.tests.map((test) => ({
				project: test.projectName,
				id: spec.id,
				file: spec.file,
				title: spec.title
			}))
		),
		...(suite.suites ?? []).flatMap(tests)
	];
}

function list(target, group) {
	const env = { ...process.env, DEPLOY_TARGET: target, E2E_GROUP: group };
	delete env.PLAYWRIGHT_JSON_OUTPUT_NAME;
	delete env.PLAYWRIGHT_JSON_OUTPUT_FILE;
	const report = JSON.parse(
		execFileSync(process.execPath, [cli, 'test', '--list', '--reporter=json'], {
			cwd: appDir,
			env,
			encoding: 'utf8',
			maxBuffer: 16 * 1024 * 1024
		})
	);
	const selected = tests(report);
	console.log(`${target}/${group} — ${selected.length} tests`);
	assert(
		selected.some((test) => test.project === 'signed in'),
		`No signed-in tests in ${target}/${group}`
	);
	return { selected, report };
}

const setup = (test) => test.project === 'setup';
const byKey = (a, b) => a.id.localeCompare(b.id) || a.project.localeCompare(b.project);

for (const target of ['node', 'cloudflare']) {
	const { selected: all } = list(target, 'all');
	const { selected: account } = list(target, 'account');
	const { selected: features, report: featuresReport } = list(target, 'features');
	assert(all.some(setup), `Missing registration in ${target}`);
	for (const group of [account, features]) {
		assert.deepEqual(group.filter(setup), all.filter(setup));
	}

	// Every file named in the features list must actually select at least one signed-in test.
	const signedInProject = featuresReport.config?.projects?.find(
		(project) => project.name === 'signed in'
	);
	const matchedFiles = new Set(
		features.filter((test) => test.project === 'signed in').map((test) => test.file)
	);
	const configuredPatterns = Array.isArray(signedInProject?.testMatch)
		? signedInProject.testMatch
		: [];
	assert(configuredPatterns.length > 0, `No feature files configured for ${target}`);
	for (const pattern of configuredPatterns) {
		if (typeof pattern === 'string') {
			assert(
				matchedFiles.has(pattern),
				`Configured features file selected no tests in ${target}: ${pattern}`
			);
		}
	}

	assert.deepEqual(
		[...account, ...features.filter((test) => !setup(test))].sort(byKey),
		all.sort(byKey)
	);
}
