import { describe, expect, it } from 'vitest';
import {
	hideableNavSections,
	navGroups,
	optionalNavSections,
	visibleNavGroups
} from './navigation.ts';

const hrefs = (hidden: string[]) =>
	visibleNavGroups(hidden).flatMap((group) => group.sections.map((section) => section.href));

describe('visibleNavGroups', () => {
	it('shows every section by default', () => {
		expect(visibleNavGroups([])).toEqual(navGroups);
	});

	it('leaves out hidden optional sections but never the essential ones', () => {
		const shown = hrefs(['/bank', '/auswertung', '/objekte']);
		expect(shown).not.toContain('/bank');
		expect(shown).not.toContain('/auswertung');
		expect(shown).toContain('/objekte');
	});

	it('keeps the essential sections in every group, so no group goes empty', () => {
		const all = optionalNavSections.map((section) => section.href);
		expect(hrefs(all)).toEqual(['/aufgaben', '/objekte', '/mieter', '/vertraege', '/mietkonto']);
		expect(visibleNavGroups(all).map((group) => group.label)).toEqual([
			'Alltag',
			'Bestand',
			'Verwaltung'
		]);
	});
});

describe('hideableNavSections', () => {
	it('keeps optional paths once and in sidebar order and drops the rest', () => {
		expect(hideableNavSections(['/dokumente', '/bank', '/bank', '/aufgaben', 3, null])).toEqual([
			'/bank',
			'/dokumente'
		]);
	});
});
