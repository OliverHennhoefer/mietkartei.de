import { describe, expect, it } from 'vitest';
import { needsCalibrationReview, repeatLabel, taskTemplates } from './task-templates';

describe('repeatLabel', () => {
	it('names the offered intervals and counts the months of any other', () => {
		expect(repeatLabel(12)).toBe('jährlich');
		expect(repeatLabel(24)).toBe('alle 2 Jahre');
		expect(repeatLabel(7)).toBe('alle 7 Monate');
	});
});

describe('meter calibration reminders', () => {
	it('suggests the current six-year interval for ordinary water and heat meters', () => {
		const template = taskTemplates.find((entry) => entry.key === 'eichfrist');
		expect(template).toMatchObject({ category: 'maintenance', repeatMonths: 72 });
		expect(repeatLabel(72)).toBe('alle 6 Jahre');
		expect(template?.note).toContain('Kaltwasser-, Warmwasser- und Wärmezähler');
		expect(template?.note).toContain('6 Jahre');
		expect(template?.note).toContain('Jahresende');
		expect(template?.note).toContain('nicht für Heizkostenverteiler');
		expect(template?.note).not.toContain('5 Jahre');
	});

	it('only suggests review for the unchanged open five-year reminder', () => {
		const old = {
			done: false,
			title: 'Wasser- und Wärmezähler tauschen (Eichfrist)',
			category: 'maintenance',
			repeatMonths: 60,
			note: 'Eichfrist nach MessEV: Warmwasser- und Wärmezähler 5 Jahre, Kaltwasserzähler 6 Jahre. Die Frist endet mit dem Kalenderjahr.'
		} as const;
		expect(repeatLabel(60)).toBe('alle 5 Jahre');
		expect(needsCalibrationReview(old)).toBe(true);
		expect(needsCalibrationReview({ ...old, done: true })).toBe(false);
		expect(needsCalibrationReview({ ...old, title: 'Wasserzähler prüfen' })).toBe(false);
		expect(needsCalibrationReview({ ...old, category: 'inspection' })).toBe(false);
		expect(needsCalibrationReview({ ...old, repeatMonths: 72 })).toBe(false);
		expect(needsCalibrationReview({ ...old, note: 'Termin laut Vertrag' })).toBe(false);
		expect(needsCalibrationReview({ ...old, note: null })).toBe(false);
	});
});
