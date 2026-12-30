import type { LetterLanguage } from '../server/db/schema';
import type { HeatingSystem } from './heating';

// The calculations run once. Freeze their wording while the inputs are still available,
// without interpreting translated numbers or modifying names entered by the landlord.
export type Wording = Record<LetterLanguage, string>;
export const wording = (de: string, en: string): Wording => ({ de, en });

const number = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 2 });
const energy = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 3 });
const money = new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'EUR' });
export const enNumber = number.format;
export const enEnergy = energy.format;
export const enCents = (cents: number) => money.format(cents / 100);
export const enDate = (iso: string) => iso.split('-').reverse().join('/');

export const enHeatSources: Record<HeatingSystem['source'], string> = {
	boiler: 'Boiler billed in kWh',
	gas: 'Natural gas billed by gross calorific value',
	oil: 'Heating oil from a tank',
	pellets: 'Stored wood pellets',
	district: 'Commercial heat supply',
	pump: 'Heat pump as sole heat source'
};

const keyNames = new Map([
	['Wohnfläche', 'Floor area'],
	['Personen', 'Occupants'],
	['Einheiten', 'Units'],
	['Heizung 70/30', 'Heating 70/30'],
	['Warmwasser 70/30', 'Hot water 70/30'],
	['Beträge je Einheit', 'Amounts per unit'],
	['MEA', 'Co-ownership shares (MEA)']
]);

export function enKeyName(name: string): string {
	return keyNames.get(name) ?? name;
}
