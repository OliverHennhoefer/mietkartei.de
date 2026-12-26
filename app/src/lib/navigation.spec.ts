import { describe, expect, it } from 'vitest';
import {
	currentSection,
	sidebar,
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

describe('sidebar', () => {
	const empty = {
		analysis: false,
		letting: false,
		providers: false,
		bank: false,
		costs: false,
		documents: false
	};
	const primary = (menu: ReturnType<typeof sidebar>) =>
		menu.groups.flatMap((group) => group.sections.map((item) => item.href));

	it('keeps daily tasks, deadlines and the core workflow, and lists each other link exactly once', () => {
		const menu = sidebar([], empty, currentSection('/aufgaben'));
		expect(primary(menu)).toEqual([
			'/aufgaben',
			'/fristen',
			'/objekte',
			'/mieter',
			'/vertraege',
			'/mietkonto'
		]);
		expect(menu.more.map((item) => item.href)).toEqual([
			'/auswertung',
			'/vermietung',
			'/dienstleister',
			'/bank',
			'/betriebskosten',
			'/dokumente'
		]);
		expect(sidebar([], null, undefined)).toEqual({ groups: navGroups, more: [] });
	});

	it('honors explicit choices, even on a nested page, and never moves an essential link', () => {
		const current = currentSection('/bank/konten');
		expect(current?.label).toBe('Bank');
		expect(currentSection('/banking')).toBeUndefined();
		const here = sidebar([], empty, current);
		expect(primary(here)).toContain('/bank');
		expect(here.more.map((item) => item.href)).not.toContain('/bank');
		const custom = sidebar(
			['/fristen', '/bank', '/dokumente', '/objekte'],
			{ ...empty, bank: true },
			current
		);
		expect(primary(custom)).toEqual([
			'/aufgaben',
			'/objekte',
			'/mieter',
			'/vertraege',
			'/mietkonto'
		]);
		expect(custom.more.map((item) => item.href)).toEqual([
			'/auswertung',
			'/vermietung',
			'/dienstleister',
			'/betriebskosten'
		]);
	});

	it('restores the original groups and their order when all tools are relevant', () => {
		const menu = sidebar(
			[],
			{ analysis: true, letting: true, providers: true, bank: true, costs: true, documents: true },
			currentSection('/mieter')
		);
		expect(menu).toEqual({ groups: navGroups, more: [] });
	});
});
