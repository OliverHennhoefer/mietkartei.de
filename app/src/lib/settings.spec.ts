import { describe, expect, it } from 'vitest';
import { settingsSectionOf, settingsSections } from './settings.ts';

describe('settingsSections', () => {
	const hrefs = (role: string, billing: boolean, selfHosted = false) =>
		settingsSections(role, billing, selfHosted).map((section) => section.href);

	it('leaves owner-only sections out for managers', () => {
		expect(hrefs('owner', false, true)).toContain('/einstellungen/zugaenge');
		expect(hrefs('owner', false, true)).toContain('/einstellungen/updates');
		expect(hrefs('manager', false, true)).not.toContain('/einstellungen/zugaenge');
		expect(hrefs('manager', false, true)).not.toContain('/einstellungen/export');
		expect(hrefs('manager', false, true)).not.toContain('/einstellungen/updates');
		expect(hrefs('manager', false, true)).toContain('/einstellungen/ki-assistenten');
	});

	it('leaves the import out for viewers', () => {
		expect(hrefs('manager', false)).toContain('/einstellungen/datenuebernahme');
		expect(hrefs('viewer', false)).not.toContain('/einstellungen/datenuebernahme');
		expect(hrefs('viewer', false)).toContain('/einstellungen/profil');
	});

	it('shows the subscription only where the instance bills', () => {
		expect(hrefs('owner', true)).toContain('/abo');
		expect(hrefs('owner', false)).not.toContain('/abo');
	});

	it('offers Paperless only to self-hosted owners', () => {
		expect(hrefs('owner', false, true)).toContain('/einstellungen/paperless');
		expect(hrefs('manager', false, true)).not.toContain('/einstellungen/paperless');
		expect(hrefs('owner', false, false)).not.toContain('/einstellungen/paperless');
	});

	it('shows updates only on self-hosted instances', () => {
		expect(hrefs('owner', false, true)).toContain('/einstellungen/updates');
		expect(hrefs('owner', false, false)).not.toContain('/einstellungen/updates');
	});
});

describe('settingsSectionOf', () => {
	it('finds the section of a page and of the pages below it', () => {
		expect(settingsSectionOf('/abo')?.label).toBe('Abo');
		expect(settingsSectionOf('/einstellungen/protokoll')?.label).toBe('Protokoll');
		expect(settingsSectionOf('/einstellungen/export/herunterladen')?.label).toBe('Export');
		expect(settingsSectionOf('/einstellungen/datenuebernahme')?.label).toBe('Datenübernahme');
		expect(settingsSectionOf('/einstellungen/updates')?.label).toBe('Updates');
		expect(settingsSectionOf('/abonnement')).toBeUndefined();
		expect(settingsSectionOf('/objekte')).toBeUndefined();
	});
});
