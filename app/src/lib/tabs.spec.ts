import { describe, expect, it } from 'vitest';
import { groupTabs, isCurrentTab, titleTab, type Tab } from './tabs';

const tabs: Tab[] = [
	{ href: '/objekte/1', label: 'Einheiten', also: ['/objekte/1/einheiten'] },
	{ href: '/objekte/1/zaehler', label: 'Zähler' },
	{ href: '/objekte/1/steuer', label: 'Steuer' }
];

describe('isCurrentTab', () => {
	it('matches the first tab only on its own path and on the paths it also owns', () => {
		expect(isCurrentTab(tabs[0], 0, '/objekte/1')).toBe(true);
		expect(isCurrentTab(tabs[0], 0, '/objekte/1/zaehler')).toBe(false);
		expect(isCurrentTab(tabs[0], 0, '/objekte/1/einheiten/7')).toBe(true);
	});

	it('matches a later tab on its path and the pages below it', () => {
		expect(isCurrentTab(tabs[1], 1, '/objekte/1/zaehler')).toBe(true);
		expect(isCurrentTab(tabs[1], 1, '/objekte/1/zaehler/7')).toBe(true);
		expect(isCurrentTab(tabs[1], 1, '/objekte/1/zaehlerstand')).toBe(false);
	});
});

describe('titleTab', () => {
	it('names the current tab, but not the first one or a path off the tabs', () => {
		expect(titleTab(tabs, '/objekte/1/steuer')).toBe('Steuer');
		expect(titleTab(tabs, '/objekte/1')).toBeUndefined();
		expect(titleTab(tabs, '/objekte/1/einheiten/7')).toBeUndefined();
		expect(titleTab(tabs, '/mieter')).toBeUndefined();
	});
});

describe('groupTabs', () => {
	const optional = { ...tabs[1], more: 'Ablesungen erfassen' };
	const all = [tabs[0], optional, tabs[2]];

	it('leaves secondary tabs reachable without disturbing the primary order', () => {
		expect(groupTabs(all, '/objekte/1/einheiten/7')).toEqual({
			primary: [tabs[0], tabs[2]],
			more: [optional]
		});
		expect(groupTabs(tabs, '/objekte/1')).toEqual({ primary: tabs, more: [] });
	});

	it('restores a secondary tab when following a direct link including a subpage', () => {
		expect(groupTabs(all, '/objekte/1/zaehler/7')).toEqual({ primary: all, more: [] });
	});
});
