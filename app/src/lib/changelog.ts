// Shared release and changelog parsing for self-hosted update reminders and the in-app changelog.
// Pure TypeScript with no Node APIs, so it runs on Node, Cloudflare Workers and in the browser.

export const RELEASES_BASE_URL = 'https://github.com/OliverHennhoefer/mietkartei.de/releases/tag';

/** The headings Keep a Changelog uses in CHANGELOG.md, in the order they appear. */
export const changelogHeadings = [
	'Neu',
	'Geändert',
	'Behoben',
	'Sicherheit',
	'Entfernt',
	'Inkompatibel'
] as const;

export type ChangelogHeading = (typeof changelogHeadings)[number];

const headingSet = new Set<string>(changelogHeadings);

export type ChangelogSection = {
	title: ChangelogHeading;
	items: string[];
};

export type ReleaseEntry = {
	version: string;
	date: string;
	url: string;
	sections: ChangelogSection[];
};

export type InlineSegment =
	| { kind: 'text'; text: string }
	| { kind: 'bold'; text: string }
	| { kind: 'code'; text: string }
	| { kind: 'link'; text: string; href: string };

export type ParsedBullet = {
	text: string;
	subitems: string[];
};

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const VERSION_HEADING = /^## \[(\d+\.\d+\.\d+)\] - (\d{4}-\d{2}-\d{2})\s*$/;
const SECTION_HEADING = /^### (.+?)\s*$/;

/** Whether `version` is a plain semantic version (`major.minor.patch`, no pre-release suffix). */
export function isValidVersion(version: string): boolean {
	return SEMVER.test(version);
}

/** Whether `value` is a real calendar date in `YYYY-MM-DD` format (rejects e.g. `2026-02-30`). */
export function isValidIsoDate(value: string): boolean {
	const match = ISO_DATE.exec(value);
	if (!match) return false;
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	const date = new Date(Date.UTC(year, month - 1, day));
	return (
		date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
	);
}

/**
 * Compares two `major.minor.patch` versions: negative if `a < b`, 0 if equal, positive if `a > b`.
 * Returns 0 if either string is not a plain semantic version.
 */
export function compareVersions(a: string, b: string): number {
	const left = SEMVER.exec(a);
	const right = SEMVER.exec(b);
	if (!left || !right) return 0;
	for (let index = 1; index <= 3; index += 1) {
		const diff = Number(left[index]) - Number(right[index]);
		if (diff !== 0) return diff;
	}
	return 0;
}

/**
 * Parses CHANGELOG.md into structured releases, skipping `Unveröffentlicht` and deduplicating
 * version headings. Wrapped lines join with a space; indented `- ` sub-bullets are preserved on
 * separate `\n- ` lines for nested rendering via `splitBulletItem()`.
 */
export function parseChangelog(markdown: string): ReleaseEntry[] {
	const releases: ReleaseEntry[] = [];
	const seen = new Set<string>();
	let currentRelease: ReleaseEntry | undefined;
	let currentSection: ChangelogSection | undefined;

	for (const rawLine of markdown.replace(/\r\n?/g, '\n').split('\n')) {
		const line = rawLine.trimEnd();
		if (line.startsWith('## ')) {
			currentSection = undefined;
			const match = VERSION_HEADING.exec(line);
			if (match && isValidIsoDate(match[2]) && !seen.has(match[1])) {
				const [, version, date] = match;
				seen.add(version);
				currentRelease = {
					version,
					date,
					url: `${RELEASES_BASE_URL}/v${version}`,
					sections: []
				};
				releases.push(currentRelease);
			} else {
				currentRelease = undefined;
			}
			continue;
		}
		if (!currentRelease) continue;

		const sectionMatch = SECTION_HEADING.exec(line);
		if (sectionMatch) {
			const heading = sectionMatch[1];
			if (headingSet.has(heading)) {
				currentSection = { title: heading as ChangelogHeading, items: [] };
				currentRelease.sections.push(currentSection);
			} else {
				currentSection = undefined;
			}
			continue;
		}

		if (!currentSection) continue;
		const bullet = /^-\s+(.+)$/.exec(line);
		if (bullet) {
			currentSection.items.push(bullet[1].trim());
			continue;
		}
		if (currentSection.items.length === 0) continue;
		const subBullet = /^\s{2,}-\s+(.+)$/.exec(line);
		if (subBullet) {
			const last = currentSection.items.length - 1;
			currentSection.items[last] = `${currentSection.items[last]}\n- ${subBullet[1].trim()}`;
		} else if (/^\s{2,}\S/.test(line)) {
			const last = currentSection.items.length - 1;
			currentSection.items[last] = `${currentSection.items[last]} ${line.trim()}`;
		}
	}

	return releases
		.map((release) => ({
			...release,
			sections: release.sections.filter((section) => section.items.length > 0)
		}))
		.sort((a, b) => compareVersions(b.version, a.version));
}

/** Splits an item string into its main bullet text and any nested `\n- ` sub-bullets. */
export function splitBulletItem(item: string): ParsedBullet {
	const [text, ...rest] = item.split('\n- ');
	return {
		text: text.trim(),
		subitems: rest.map((entry) => entry.trim()).filter(Boolean)
	};
}

function isSafeHttpsUrl(value: unknown): value is string {
	if (typeof value !== 'string') return false;
	try {
		return new URL(value).protocol === 'https:';
	} catch {
		return false;
	}
}

/**
 * Validates and normalizes the JSON payload of releases.json (or the cached JSON array in the
 * database). Malformed entries are ignored; valid entries are deduplicated and sorted newest first.
 */
export function parseReleasesPayload(payload: unknown): ReleaseEntry[] {
	const raw = Array.isArray(payload)
		? payload
		: payload &&
			  typeof payload === 'object' &&
			  Array.isArray((payload as { releases?: unknown }).releases)
			? (payload as { releases: unknown[] }).releases
			: [];

	const seen = new Set<string>();
	const parsed: ReleaseEntry[] = [];

	for (const entry of raw) {
		if (!entry || typeof entry !== 'object') continue;
		const { version, date, url, sections } = entry as Record<string, unknown>;
		if (typeof version !== 'string' || !isValidVersion(version) || seen.has(version)) continue;
		if (typeof date !== 'string' || !isValidIsoDate(date)) continue;
		const safeUrl = isSafeHttpsUrl(url) ? url : `${RELEASES_BASE_URL}/v${version}`;
		const validSections: ChangelogSection[] = [];
		if (Array.isArray(sections)) {
			for (const section of sections) {
				if (!section || typeof section !== 'object') continue;
				const { title, items } = section as Record<string, unknown>;
				if (typeof title !== 'string' || !headingSet.has(title) || !Array.isArray(items)) continue;
				const cleanItems = items
					.filter((item): item is string => typeof item === 'string')
					.map((item) => item.trim())
					.filter(Boolean);
				if (cleanItems.length > 0) {
					validSections.push({ title: title as ChangelogHeading, items: cleanItems });
				}
			}
		}
		seen.add(version);
		parsed.push({ version, date, url: safeUrl, sections: validSections });
	}

	return parsed.sort((a, b) => compareVersions(b.version, a.version));
}

/** All stable releases strictly newer than `currentVersion`, newest first. */
export function newerReleases(
	releases: readonly ReleaseEntry[],
	currentVersion: string
): ReleaseEntry[] {
	if (!isValidVersion(currentVersion)) return [];
	return releases
		.filter((release) => compareVersions(release.version, currentVersion) > 0)
		.sort((a, b) => compareVersions(b.version, a.version));
}

/** Merges remote releases with locally bundled ones, keeping remote entries on version collisions. */
export function mergeReleases(
	remote: readonly ReleaseEntry[],
	local: readonly ReleaseEntry[]
): ReleaseEntry[] {
	const byVersion = new Map<string, ReleaseEntry>();
	for (const release of local) byVersion.set(release.version, release);
	for (const release of remote) byVersion.set(release.version, release);
	return [...byVersion.values()].sort((a, b) => compareVersions(b.version, a.version));
}

const INLINE_TOKEN = /\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\((https:\/\/[^)\s]+)\)/g;

/**
 * Splits a changelog bullet into safe inline segments (`**bold**`, `` `code` ``, `[label](https://…)`),
 * so the UI renders formatted text without `{@html}`.
 */
export function parseInlineMarkdown(text: string): InlineSegment[] {
	const segments: InlineSegment[] = [];
	let offset = 0;
	for (const match of text.matchAll(INLINE_TOKEN)) {
		const start = match.index ?? 0;
		if (start > offset) {
			segments.push({ kind: 'text', text: text.slice(offset, start) });
		}
		if (match[1] !== undefined) {
			segments.push({ kind: 'bold', text: match[1] });
		} else if (match[2] !== undefined) {
			segments.push({ kind: 'code', text: match[2] });
		} else if (match[3] !== undefined && match[4] !== undefined && isSafeHttpsUrl(match[4])) {
			segments.push({ kind: 'link', text: match[3], href: match[4] });
		} else {
			segments.push({ kind: 'text', text: match[0] });
		}
		offset = start + match[0].length;
	}
	if (offset < text.length) {
		segments.push({ kind: 'text', text: text.slice(offset) });
	}
	return segments;
}
