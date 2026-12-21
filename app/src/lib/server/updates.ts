import { eq } from 'drizzle-orm';
import { DEMO, HOSTED, UPDATE_CHECK_URL } from '$app/env/private';
import bundledChangelog from '../../../../CHANGELOG.md?raw';
import {
	compareVersions,
	isValidVersion,
	mergeReleases,
	newerReleases,
	parseChangelog,
	parseReleasesPayload,
	type ReleaseEntry
} from '../changelog';
import type { Database } from './db';
import { updateChecks } from './db/schema';
import { currentInstallation, type Installation } from './feedback';

// Checks for newer stable releases of mietkartei on self-hosted instances (Docker and Cloudflare
// self-hosting). Fetches the static JSON feed generated from CHANGELOG.md (UPDATE_CHECK_URL, by
// default https://mietkartei.de/releases.json) once a day via /api/jobs and on demand under
// Einstellungen → Updates. Sends no account or user data. Never runs on app.mietkartei.de
// (HOSTED=true), the demo (DEMO=true) or with UPDATE_CHECK_URL=off.

const CHECK_ID = 'releases';
/** Checks once a day during the hourly jobs; newer releases appear without hammering the feed. */
export const REFRESH_AFTER_MS = 24 * 60 * 60 * 1000;
/** After an error, waits an hour before trying again automatically. */
export const RETRY_AFTER_MS = 60 * 60 * 1000;
const TIMEOUT_MS = 10_000;
/** Caps the release feed size so a broken or hostile proxy cannot exhaust Worker memory. */
export const MAX_BODY_BYTES = 512 * 1024;
const OVERSIZED_ERROR = 'Die Versionsliste ist unerwartet groß.';

let cachedLocalReleases: ReleaseEntry[] | undefined;
let cachedPendingCount: { key: string; count: number } | undefined;

/** The releases bundled with this build from CHANGELOG.md, newest first. */
export function localReleases(): ReleaseEntry[] {
	cachedLocalReleases ??= parseChangelog(bundledChangelog);
	return cachedLocalReleases;
}

/** Whether this instance is self-hosted and allowed to check for updates. */
export function updateCheckEnabled(url = UPDATE_CHECK_URL): boolean {
	return !HOSTED && !DEMO && url.trim().toLowerCase() !== 'off';
}

export type StoredUpdateCheck = {
	attemptedAt: Date;
	succeededAt: Date | null;
	latestVersion: string | null;
	releases: ReleaseEntry[];
	error: string | null;
};

/** Reads the cached result of the last update check, handling corrupt JSON safely. */
export async function lastUpdateCheck(db: Database): Promise<StoredUpdateCheck | undefined> {
	const [row] = await db.select().from(updateChecks).where(eq(updateChecks.id, CHECK_ID));
	if (!row) return undefined;
	let releases: ReleaseEntry[] = [];
	if (row.releasesJson) {
		try {
			releases = parseReleasesPayload(JSON.parse(row.releasesJson));
		} catch {
			releases = [];
		}
	}
	return {
		attemptedAt: row.attemptedAt,
		succeededAt: row.succeededAt,
		latestVersion: releases[0]?.version ?? null,
		releases,
		error: row.error
	};
}

/**
 * How many stable releases newer than `currentVersion` are cached for this self-hosted instance.
 * Reads only metadata first so up-to-date instances never transfer or parse `releases_json`, and
 * memoizes the count per check timestamp + version for repeated layout loads.
 */
export async function pendingUpdateCount(
	db: Database,
	currentVersion = __APP_VERSION__
): Promise<number> {
	if (!updateCheckEnabled() || !isValidVersion(currentVersion)) return 0;
	const [meta] = await db
		.select({
			latestVersion: updateChecks.latestVersion,
			succeededAt: updateChecks.succeededAt
		})
		.from(updateChecks)
		.where(eq(updateChecks.id, CHECK_ID));
	if (
		!meta?.latestVersion ||
		!isValidVersion(meta.latestVersion) ||
		compareVersions(meta.latestVersion, currentVersion) <= 0
	) {
		return 0;
	}
	const cacheKey = `${meta.succeededAt?.getTime() ?? 'none'}:${meta.latestVersion}:${currentVersion}`;
	if (cachedPendingCount?.key === cacheKey) return cachedPendingCount.count;
	const stored = await lastUpdateCheck(db);
	const count = stored ? newerReleases(stored.releases, currentVersion).length : 0;
	cachedPendingCount = { key: cacheKey, count };
	return count;
}

async function readTextLimited(response: Response, maxBytes: number): Promise<string> {
	const declared = Number(response.headers.get('content-length'));
	if (Number.isFinite(declared) && declared > maxBytes) {
		await response.body?.cancel().catch(() => {});
		throw new Error(OVERSIZED_ERROR);
	}
	if (!response.body) return '';
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			total += value.byteLength;
			if (total > maxBytes) {
				await reader.cancel().catch(() => {});
				throw new Error(OVERSIZED_ERROR);
			}
			chunks.push(value);
		}
	} catch (cause) {
		if (cause instanceof Error && cause.message === OVERSIZED_ERROR) throw cause;
		throw new Error('Die Versionsliste konnte nicht vollständig geladen werden.', { cause });
	}
	const bytes = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return new TextDecoder().decode(bytes);
}

/** Downloads and validates the release feed from `url` without following redirects. */
export async function fetchReleases(
	url = UPDATE_CHECK_URL,
	fetcher: typeof fetch = fetch
): Promise<ReleaseEntry[]> {
	let parsedUrl: URL;
	try {
		parsedUrl = new URL(url.trim());
	} catch {
		throw new Error('Die Adresse für die Update-Prüfung (UPDATE_CHECK_URL) ist ungültig.');
	}
	if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
		throw new Error('Die Adresse für die Update-Prüfung muss mit http:// oder https:// beginnen.');
	}

	let response: Response;
	try {
		response = await fetcher(parsedUrl.toString(), {
			method: 'GET',
			headers: { accept: 'application/json' },
			redirect: 'error',
			signal: AbortSignal.timeout(TIMEOUT_MS)
		});
	} catch (cause) {
		throw new Error('Die Versionsliste konnte nicht geladen werden.', { cause });
	}
	if (!response.ok) {
		await response.body?.cancel().catch(() => {});
		throw new Error(`Die Versionsliste antwortete mit Status ${response.status}.`);
	}

	const text = await readTextLimited(response, MAX_BODY_BYTES);
	let json: unknown;
	try {
		json = JSON.parse(text);
	} catch (cause) {
		throw new Error('Die Versionsliste enthält kein gültiges JSON.', { cause });
	}
	const releases = parseReleasesPayload(json);
	if (releases.length === 0) {
		throw new Error('Die Versionsliste enthält keine veröffentlichten Versionen.');
	}
	return releases;
}

export type CheckForUpdatesOptions = {
	/** Run immediately regardless of the 24-hour cache interval (manual button). */
	force?: boolean;
	now?: Date;
	url?: string;
	fetcher?: typeof fetch;
};

/**
 * Checks for newer releases when enabled and due (or forced). Stores the outcome in `update_checks`
 * while keeping previously cached releases on network errors. Returns 1 if a check was attempted,
 * 0 if skipped.
 */
export async function checkForUpdates(
	db: Database,
	options: CheckForUpdatesOptions = {}
): Promise<number> {
	const url = options.url ?? UPDATE_CHECK_URL;
	if (!updateCheckEnabled(url)) return 0;

	const now = options.now ?? new Date();
	const previous = await lastUpdateCheck(db);
	if (!options.force && previous) {
		const wait = previous.error ? RETRY_AFTER_MS : REFRESH_AFTER_MS;
		if (now.getTime() - previous.attemptedAt.getTime() < wait) return 0;
	}

	try {
		const releases = await fetchReleases(url, options.fetcher);
		const latestVersion = releases[0]?.version ?? null;
		const releasesJson = JSON.stringify(releases);
		await db
			.insert(updateChecks)
			.values({
				id: CHECK_ID,
				attemptedAt: now,
				succeededAt: now,
				latestVersion,
				releasesJson,
				error: null
			})
			.onConflictDoUpdate({
				target: updateChecks.id,
				set: {
					attemptedAt: now,
					succeededAt: now,
					latestVersion,
					releasesJson,
					error: null
				}
			});
		cachedPendingCount = undefined;
	} catch (cause) {
		const message = cause instanceof Error ? cause.message : String(cause);
		console.error('[updates] Release check failed:', cause);
		await db
			.insert(updateChecks)
			.values({
				id: CHECK_ID,
				attemptedAt: now,
				succeededAt: previous?.succeededAt ?? null,
				latestVersion: previous?.latestVersion ?? null,
				releasesJson: previous ? JSON.stringify(previous.releases) : null,
				error: message
			})
			.onConflictDoUpdate({
				target: updateChecks.id,
				set: {
					attemptedAt: now,
					error: message
				}
			});
	}
	return 1;
}

export type UpdateOverview = {
	installedVersion: string;
	installation: Installation;
	checkEnabled: boolean;
	latestVersion: string | null;
	pendingCount: number;
	pendingReleases: ReleaseEntry[];
	installedReleases: ReleaseEntry[];
	attemptedAt: Date | null;
	succeededAt: Date | null;
	error: string | null;
};

/** Everything the Einstellungen → Updates page needs: status, pending updates and changelog. */
export async function updateOverview(
	db: Database,
	currentVersion = __APP_VERSION__
): Promise<UpdateOverview> {
	const checkEnabled = updateCheckEnabled();
	const stored = checkEnabled ? await lastUpdateCheck(db) : undefined;
	const validCurrent = isValidVersion(currentVersion);
	const pending =
		checkEnabled && validCurrent ? newerReleases(stored?.releases ?? [], currentVersion) : [];
	const installed = validCurrent
		? mergeReleases(stored?.releases ?? [], localReleases()).filter(
				(release) => compareVersions(release.version, currentVersion) <= 0
			)
		: localReleases();
	const latestVersion = stored?.latestVersion ?? null;

	return {
		installedVersion: currentVersion,
		installation: currentInstallation(),
		checkEnabled,
		latestVersion,
		pendingCount: pending.length,
		pendingReleases: pending,
		installedReleases: installed,
		attemptedAt: stored?.attemptedAt ?? null,
		succeededAt: stored?.succeededAt ?? null,
		error: stored?.error ?? null
	};
}
