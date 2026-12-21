import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
	changelogHeadings,
	compareVersions,
	isValidIsoDate,
	isValidVersion,
	mergeReleases,
	newerReleases,
	parseChangelog,
	parseInlineMarkdown,
	parseReleasesPayload,
	splitBulletItem
} from './changelog';

describe('semver and date helpers', () => {
	it('accepts plain major.minor.patch versions only', () => {
		expect(isValidVersion('0.13.1')).toBe(true);
		expect(isValidVersion('1.0.0')).toBe(true);
		expect(isValidVersion('v0.13.1')).toBe(false);
		expect(isValidVersion('0.13.1-rc1')).toBe(false);
		expect(isValidVersion('0.13')).toBe(false);
	});

	it('validates real calendar dates in YYYY-MM-DD format', () => {
		expect(isValidIsoDate('2026-12-21')).toBe(true);
		expect(isValidIsoDate('2028-02-29')).toBe(true);
		expect(isValidIsoDate('2026-02-29')).toBe(false);
		expect(isValidIsoDate('2026-02-30')).toBe(false);
		expect(isValidIsoDate('2026-99-99')).toBe(false);
		expect(isValidIsoDate('not-a-date')).toBe(false);
	});

	it('orders versions numerically rather than lexicographically', () => {
		expect(compareVersions('0.10.0', '0.9.0')).toBeGreaterThan(0);
		expect(compareVersions('0.13.1', '0.13.0')).toBeGreaterThan(0);
		expect(compareVersions('1.0.0', '0.99.9')).toBeGreaterThan(0);
		expect(compareVersions('0.13.1', '0.13.1')).toBe(0);
		expect(compareVersions('0.12.0', '0.13.0')).toBeLessThan(0);
		expect(compareVersions('invalid', '0.13.0')).toBe(0);
	});
});

describe('parseChangelog', () => {
	it('parses Keep a Changelog entries, skips Unveröffentlicht, deduplicates versions and preserves nested sub-bullets', () => {
		const markdown = `# Änderungen

## [Unveröffentlicht]

### Neu

- Noch nicht freigegeben.

## [0.14.0] - 2026-12-22

### Neu

- Erste Funktion mit
  zweiter Zeile.
- Klarere Seiten:
  - **Bank:** Erster Unterpunkt.
  - **Mietvertrag:** Zweiter Unterpunkt.

### Sicherheit

- Sicherheitskorrektur.

### Unbekannt

- Ignoriert.

## [0.14.0] - 2026-12-20

### Behoben

- Doppelte Version wird verworfen.

## [0.13.2] - 2026-02-30

### Behoben

- Ungültiges Datum wird verworfen.

## [0.13.1] - 2026-12-21

### Behoben

- Ein Fehler behoben.
`;
		const releases = parseChangelog(markdown);
		expect(releases).toEqual([
			{
				version: '0.14.0',
				date: '2026-12-22',
				url: 'https://github.com/OliverHennhoefer/mietkartei.de/releases/tag/v0.14.0',
				sections: [
					{
						title: 'Neu',
						items: [
							'Erste Funktion mit zweiter Zeile.',
							'Klarere Seiten:\n- **Bank:** Erster Unterpunkt.\n- **Mietvertrag:** Zweiter Unterpunkt.'
						]
					},
					{ title: 'Sicherheit', items: ['Sicherheitskorrektur.'] }
				]
			},
			{
				version: '0.13.1',
				date: '2026-12-21',
				url: 'https://github.com/OliverHennhoefer/mietkartei.de/releases/tag/v0.13.1',
				sections: [{ title: 'Behoben', items: ['Ein Fehler behoben.'] }]
			}
		]);
		expect(splitBulletItem(releases[0].sections[0].items[1])).toEqual({
			text: 'Klarere Seiten:',
			subitems: ['**Bank:** Erster Unterpunkt.', '**Mietvertrag:** Zweiter Unterpunkt.']
		});
	});

	it('parses the repository CHANGELOG.md cleanly including nested sub-bullets in 0.2.0', () => {
		const source = readFileSync('../CHANGELOG.md', 'utf8');
		const releases = parseChangelog(source);
		expect(releases.length).toBeGreaterThan(10);
		const allowed = new Set<string>(changelogHeadings);
		// Every version heading in CHANGELOG.md other than Unveröffentlicht must be parsed.
		const rawVersionHeadings = [...source.matchAll(/^## \[([^\]]+)\]/gm)]
			.map((match) => match[1])
			.filter((label) => label !== 'Unveröffentlicht');
		expect(releases.map((release) => release.version)).toEqual(rawVersionHeadings);
		for (const release of releases) {
			expect(isValidIsoDate(release.date)).toBe(true);
			expect(release.sections.length).toBeGreaterThan(0);
			for (const section of release.sections) {
				expect(allowed.has(section.title)).toBe(true);
				expect(section.items.length).toBeGreaterThan(0);
			}
		}
		const v020 = releases.find((release) => release.version === '0.2.0');
		const changed = v020?.sections.find((section) => section.title === 'Geändert');
		const nestedItem = changed?.items.find((item) => item.startsWith('Klarere Seiten'));
		expect(nestedItem).toBeDefined();
		expect(splitBulletItem(nestedItem!).subitems.length).toBeGreaterThanOrEqual(5);
	});
});

describe('parseReleasesPayload, newerReleases and mergeReleases', () => {
	it('validates payloads, deduplicates versions, drops bad dates/URLs and sorts newest first', () => {
		const releases = parseReleasesPayload({
			releases: [
				{
					version: '0.13.0',
					date: '2026-12-18',
					url: 'javascript:alert(1)',
					sections: [{ title: 'Neu', items: ['  Belege  ', ''] }]
				},
				{
					version: '0.14.0',
					date: '2026-12-22',
					url: 'https://github.com/OliverHennhoefer/mietkartei.de/releases/tag/v0.14.0',
					sections: [
						{ title: 'Behoben', items: ['Fehler behoben'] },
						{ title: 'Bogus', items: ['ignored'] }
					]
				},
				{ version: '0.14.0', date: '2026-12-22', sections: [] },
				{ version: 'bad', date: '2026-12-22', sections: [] },
				{ version: '0.15.0', date: '2026-99-99', sections: [] }
			]
		});
		expect(releases).toEqual([
			{
				version: '0.14.0',
				date: '2026-12-22',
				url: 'https://github.com/OliverHennhoefer/mietkartei.de/releases/tag/v0.14.0',
				sections: [{ title: 'Behoben', items: ['Fehler behoben'] }]
			},
			{
				version: '0.13.0',
				date: '2026-12-18',
				url: 'https://github.com/OliverHennhoefer/mietkartei.de/releases/tag/v0.13.0',
				sections: [{ title: 'Neu', items: ['Belege'] }]
			}
		]);
		expect(newerReleases(releases, '0.13.0').map((r) => r.version)).toEqual(['0.14.0']);
		expect(newerReleases(releases, '0.14.0')).toEqual([]);
		expect(newerReleases(releases, 'not-semver')).toEqual([]);
	});

	it('merges remote entries over local entries and keeps local history', () => {
		const local = parseChangelog(
			'## [0.13.0] - 2026-12-18\n### Neu\n- Alt\n## [0.12.0] - 2026-12-16\n### Neu\n- Lokal\n'
		);
		const remote = parseChangelog(
			'## [0.14.0] - 2026-12-22\n### Neu\n- Remote neu\n## [0.13.0] - 2026-12-18\n### Neu\n- Remote korrigiert\n'
		);
		const merged = mergeReleases(remote, local);
		expect(merged.map((r) => r.version)).toEqual(['0.14.0', '0.13.0', '0.12.0']);
		expect(merged[1].sections[0].items).toEqual(['Remote korrigiert']);
	});
});

describe('parseInlineMarkdown', () => {
	it('splits bold, code and https links safely and leaves non-https links as plain text', () => {
		expect(
			parseInlineMarkdown(
				'Unter **Aufgaben** mit `UPDATE_CHECK_URL` siehe [Doku](https://docs.mietkartei.de/) und [unsicher](javascript:alert(1)).'
			)
		).toEqual([
			{ kind: 'text', text: 'Unter ' },
			{ kind: 'bold', text: 'Aufgaben' },
			{ kind: 'text', text: ' mit ' },
			{ kind: 'code', text: 'UPDATE_CHECK_URL' },
			{ kind: 'text', text: ' siehe ' },
			{ kind: 'link', text: 'Doku', href: 'https://docs.mietkartei.de/' },
			{ kind: 'text', text: ' und [unsicher](javascript:alert(1)).' }
		]);
	});
});
