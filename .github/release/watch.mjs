import assert from 'node:assert/strict';
import {
	api,
	checkFeed,
	matchesPublication,
	oldestActive,
	production,
	retry,
	runState,
	verifyStable
} from './checks.mjs';

const title = 'Release-Prüfung fehlgeschlagen';
const repository = process.env.GITHUB_REPOSITORY;
const actions = `https://github.com/${repository}/actions`;

function runs(workflow, query) {
	return api(`actions/workflows/${workflow}.yml/runs?branch=main&${query}`).workflow_runs.filter(
		(r) => r.head_repository?.full_name === repository && ['push', 'workflow_dispatch'].includes(r.event)
	);
}

async function check() {
	const main = api('commits/main');
	const builds = runs('app', 'per_page=100');
	const app = builds.find((run) => run.head_sha === main.sha);
	const releases = runs('release', 'event=workflow_dispatch&per_page=100');
	const activeApp = oldestActive(builds);
	const activeRelease = oldestActive(releases);
	const failures = [];
	const pending = Boolean(activeApp || activeRelease);
	for (const [name, run] of [
		['App', activeApp ?? app],
		['Release', activeRelease]
	]) {
		if (!run) continue;
		const state = runState(run);
		if (state !== 'pending' && state !== 'success')
			failures.push(`[${name} für ${run.head_sha.slice(0, 7)}](${run.html_url}) – ${state}`);
	}
	if (!app && Date.now() - Date.parse(main.commit.committer.date) > 45 * 60_000) {
		failures.push(`[App](${actions}/workflows/app.yml) fehlt für ${main.sha.slice(0, 7)}.`);
	}
	// Promotion briefly puts production, Docker and the public release on different versions.
	if (!activeRelease) {
		const release = releases[0];
		const latest = api('releases/latest');
		const tag = latest.tag_name;
		const sha = api(`git/ref/tags/${tag}`).object.sha;
		const checks = [
			['Produktivsystem', () => production(tag, sha, !release)],
			['Docker stable', () => verifyStable(tag, sha)],
			['Update-Hinweis', () => checkFeed(tag)]
		];
		// Websites can repair a failed announcement independently. Require the exact publication
		// and all live checks even when the last Release run reported success.
		if (release && !matchesPublication(release, latest, sha)) {
			failures.push(
				`[Release](${release.html_url}) (${release.conclusion}) stimmt nicht mit ${tag} und den veröffentlichten Dateien überein.`
			);
		}
		for (const [name, probe] of checks) {
			try {
				await retry(probe);
			} catch (error) {
				console.error(error);
				failures.push(`${name} konnte für ${tag} (${sha.slice(0, 7)}) nicht bestätigt werden.`);
			}
		}
	}
	return { failures, pending };
}

function report({ failures, pending }) {
	const issue = api('issues?creator=github-actions%5Bbot%5D&state=open&per_page=100').find(
		(i) => i.title === title && i.user.login === 'github-actions[bot]'
	);
	if (!failures.length) {
		if (issue && !pending)
			api(`issues/${issue.number}`, 'PATCH', { state: 'closed', state_reason: 'completed' });
		return;
	}
	const details = failures.map((text) => `- ${text}`).join('\n');
	if (issue?.body?.split('\n\n')[0] !== details) {
		const body = `${details}\n\n[Prüfprotokoll](${actions}/runs/${process.env.GITHUB_RUN_ID}) · [Vorgehen bei Fehlern](https://github.com/${repository}/blob/main/.github/MAINTENANCE.md#publishing-a-release)`;
		if (issue) api(`issues/${issue.number}`, 'PATCH', { body });
		else
			api('issues', 'POST', {
				title,
				body,
				labels: ['wartung'],
				assignees: [process.env.GITHUB_REPOSITORY_OWNER]
			});
	}
	assert.fail('Release checks failed. See the incident in GitHub Issues.');
}

const result = await retry(check).catch((error) => {
	console.error(error);
	return { failures: ['Der Release-Status konnte nicht ermittelt werden.'] };
});
report(result);
