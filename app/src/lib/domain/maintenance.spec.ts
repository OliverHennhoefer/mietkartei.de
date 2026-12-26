import { describe, expect, it } from 'vitest';
import { stateLabels } from '../labels';
import { equipmentKinds } from '../server/db/schema';
import { germanStates } from '../working-days';
import { equipmentLabels, inspectionHint, maintenanceTemplate } from './maintenance';

describe('maintenance guidance', () => {
	it('uses the property state and never guesses a state or a statutory date', () => {
		for (const state of germanStates) {
			const hint = inspectionHint('smoke_alarm', state);
			expect(hint).toContain(stateLabels[state]);
			expect(hint).not.toContain('jährlich');
		}
		expect(inspectionHint('smoke_alarm', null)).toContain('Ergänze das Bundesland');
		expect(inspectionHint('smoke_alarm', 'BE')).toContain('Wohnzimmer');
		expect(inspectionHint('smoke_alarm', 'BY')).toContain('Schlafräume');
		expect(inspectionHint('smoke_alarm', 'BW')).toContain('geschlafen');
	});
	it('offers an interval only where a template exists', () => {
		for (const kind of equipmentKinds) {
			expect(inspectionHint(kind, 'HH')).toBeTruthy();
			expect(equipmentLabels[kind]).toBeTruthy();
		}
		expect(maintenanceTemplate('smoke_alarm')?.repeatMonths).toBe(12);
		expect(maintenanceTemplate('lift')).toBeUndefined();
		expect(maintenanceTemplate('other')).toBeUndefined();
	});
});
