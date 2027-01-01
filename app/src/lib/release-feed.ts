/** GitHub publishes this file with the release and its source archive. */
const releases = 'https://github.com/OliverHennhoefer/mietkartei.de/releases';
export const RELEASE_FEED_URL = `${releases}/latest/download/releases.json`;

/** Follow only GitHub's version and signed asset redirects. A custom feed must answer directly. */
export async function requestReleaseFeed(url: string, fetcher: typeof fetch, signal: AbortSignal) {
	// Both Node and workerd support manual redirects. The caller rejects any remaining non-2xx status.
	const options: RequestInit = {
		method: 'GET',
		headers: { accept: 'application/json' },
		signal,
		redirect: 'manual'
	};
	let response = await fetcher(url, options);
	if (url !== RELEASE_FEED_URL) return response;

	for (let hop = 0; hop < 2 && response.status === 302; hop++) {
		await response.body?.cancel();
		const target = new URL(response.headers.get('location') ?? '', url);
		const versioned =
			hop === 0 &&
			target.origin === 'https://github.com' &&
			/^\/OliverHennhoefer\/mietkartei\.de\/releases\/download\/v\d+\.\d+\.\d+\/releases\.json$/.test(
				target.pathname
			);
		const asset = target.origin === 'https://release-assets.githubusercontent.com';
		if ((!versioned && !asset) || target.username || target.password) {
			throw new Error('Unexpected release asset redirect');
		}
		url = target.href;
		response = await fetcher(url, options);
		if (asset) break;
	}
	return response;
}
