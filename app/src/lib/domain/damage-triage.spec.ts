import { describe, expect, it } from 'vitest';
import {
	damageCategoryById,
	damageCategoryDefinitions,
	damageUrgencies,
	damageUrgencyLabels,
	filterCategoryChecks,
	formatDamageTriage
} from './damage-triage';

describe('damage triage domain rules', () => {
	it('defines the expected German categories and urgencies', () => {
		expect(damageCategoryDefinitions.map((category) => category.label)).toEqual([
			'Heizung & Warmwasser',
			'Wasser & Abfluss',
			'Strom & Sicherung',
			'Fenster, Türen & Schloss',
			'Feuchtigkeit & Schimmel',
			'Geräte & Sonstiges'
		]);
		expect(damageUrgencies.map((urgency) => damageUrgencyLabels[urgency])).toEqual([
			'Notfall / sofort',
			'Dringend',
			'Normal'
		]);
		for (const definition of damageCategoryDefinitions) {
			expect(damageCategoryById[definition.id]).toBe(definition);
			expect(definition.checks.length).toBeGreaterThanOrEqual(2);
		}
	});

	it('filters and deduplicates check IDs for the selected category only', () => {
		expect(filterCategoryChecks(null, ['thermostat'])).toEqual([]);
		expect(
			filterCategoryChecks('heating', ['thermostat', 'bled', 'thermostat', 'rcd_checked', 'bogus'])
		).toEqual(['thermostat', 'bled']);
	});

	it('formats category, urgency, and checked self-triage results cleanly', () => {
		expect(formatDamageTriage({})).toEqual([]);
		expect(
			formatDamageTriage({
				category: 'electricity',
				urgency: 'emergency',
				checks: ['rcd_checked', 'invalid']
			})
		).toEqual([
			'Kategorie: Strom & Sicherung',
			'Dringlichkeit: Notfall / sofort',
			'Vorab-Check:',
			'- [x] FI-Schutzschalter und Sicherung im Sicherungskasten geprüft?',
			'- [ ] Defekte Geräte probeweise ausgesteckt?',
			'- [ ] Sind auch andere Räume oder Nachbarn betroffen?'
		]);
		expect(formatDamageTriage({ category: 'water', checks: [] })).toEqual([
			'Kategorie: Wasser & Abfluss'
		]);
	});
});
