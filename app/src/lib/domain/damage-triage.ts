// Guided tenant damage self-triage categories, urgency options, and diagnostic checklists.
// Pure domain definitions shared between the portal form, parser, and task note formatter.

export const damageCategories = [
	'heating',
	'water',
	'electricity',
	'windows_doors',
	'moisture_mold',
	'appliances_other'
] as const;
export type DamageCategory = (typeof damageCategories)[number];

export const damageUrgencies = ['emergency', 'urgent', 'normal'] as const;
export type DamageUrgency = (typeof damageUrgencies)[number];

export type DamageCheck = {
	id: string;
	label: string;
};

export type DamageCategoryDefinition = {
	id: DamageCategory;
	label: string;
	checks: readonly DamageCheck[];
	emergencyHint?: string;
};

export const damageCategoryDefinitions: readonly DamageCategoryDefinition[] = [
	{
		id: 'heating',
		label: 'Heizung & Warmwasser',
		checks: [
			{ id: 'thermostat', label: 'Thermostat voll aufgedreht?' },
			{ id: 'bled', label: 'Heizkörper entlüftet?' },
			{ id: 'all_radiators', label: 'Betrifft es alle Heizkörper?' }
		],
		emergencyHint:
			'Bei vollständigem Heizungsausfall im Winter oder Gasgeruch rufen Sie bitte sofort den Vermieter oder den Notdienst an.'
	},
	{
		id: 'water',
		label: 'Wasser & Abfluss',
		checks: [
			{ id: 'shutoff_reachable', label: 'Eckventil / Absperrhahn erreichbar?' },
			{ id: 'active_leak', label: 'Läuft aktiv Wasser aus?' },
			{ id: 'siphon_checked', label: 'Abfluss / Siphon auf sichtbare Verstopfung geprüft?' }
		],
		emergencyHint:
			'Bei aktiv austretendem Wasser schließen Sie bitte nach Möglichkeit den Absperrhahn und rufen Sie sofort an.'
	},
	{
		id: 'electricity',
		label: 'Strom & Sicherung',
		checks: [
			{
				id: 'rcd_checked',
				label: 'FI-Schutzschalter und Sicherung im Sicherungskasten geprüft?'
			},
			{ id: 'appliance_unplugged', label: 'Defekte Geräte probeweise ausgesteckt?' },
			{ id: 'neighbors_affected', label: 'Sind auch andere Räume oder Nachbarn betroffen?' }
		],
		emergencyHint:
			'Bei Brandgeruch, Funken oder komplettem Stromausfall schalten Sie die Sicherung aus und rufen Sie den Notdienst an.'
	},
	{
		id: 'windows_doors',
		label: 'Fenster, Türen & Schloss',
		checks: [
			{ id: 'lock_obstruction', label: 'Griff, Dichtung oder Schließblech auf Blockade geprüft?' },
			{ id: 'can_close', label: 'Lässt sich das Fenster bzw. die Tür noch sicher schließen?' }
		],
		emergencyHint:
			'Wenn sich die Wohnung nicht mehr abschließen lässt, informieren Sie bitte umgehend den Vermieter.'
	},
	{
		id: 'moisture_mold',
		label: 'Feuchtigkeit & Schimmel',
		checks: [
			{ id: 'ventilation', label: 'Stoßlüften und Heizen im Raum bereits verstärkt?' },
			{
				id: 'source_visible',
				label: 'Feuchte Stelle, Tropfwasser oder Wasserfleck sichtbar?'
			},
			{ id: 'size_noted', label: 'Ungefähre Größe und Lage in der Beschreibung vermerkt?' }
		]
	},
	{
		id: 'appliances_other',
		label: 'Geräte & Sonstiges',
		checks: [
			{ id: 'supply_checked', label: 'Strom- bzw. Wasseranschluss des Geräts geprüft?' },
			{ id: 'error_code', label: 'Fehlercode oder Typenschild in der Beschreibung vermerkt?' }
		]
	}
];

export const damageCategoryById: Record<DamageCategory, DamageCategoryDefinition> =
	Object.fromEntries(damageCategoryDefinitions.map((entry) => [entry.id, entry])) as Record<
		DamageCategory,
		DamageCategoryDefinition
	>;

export const damageUrgencyLabels: Record<DamageUrgency, string> = {
	emergency: 'Notfall / sofort',
	urgent: 'Dringend',
	normal: 'Normal'
};

/** Keeps only valid, deduplicated check IDs that belong to the chosen damage category. */
export function filterCategoryChecks(
	category: DamageCategory | null,
	rawChecks: readonly string[]
): string[] {
	if (!category) return [];
	const allowed = new Set(damageCategoryById[category].checks.map((check) => check.id));
	return [...new Set(rawChecks.filter((id) => allowed.has(id)))];
}

/** Formats category, urgency, and self-triage check results for inclusion in the task note. */
export function formatDamageTriage(triage: {
	category?: DamageCategory | null;
	urgency?: DamageUrgency | null;
	checks?: readonly string[];
}): string[] {
	const lines: string[] = [];
	if (triage.category) {
		lines.push(`Kategorie: ${damageCategoryById[triage.category].label}`);
	}
	if (triage.urgency) {
		lines.push(`Dringlichkeit: ${damageUrgencyLabels[triage.urgency]}`);
	}
	if (triage.category) {
		const definition = damageCategoryById[triage.category];
		const checked = new Set(filterCategoryChecks(triage.category, triage.checks ?? []));
		if (definition.checks.length > 0 && checked.size > 0) {
			lines.push('Vorab-Check:');
			for (const check of definition.checks) {
				lines.push(`- [${checked.has(check.id) ? 'x' : ' '}] ${check.label}`);
			}
		}
	}
	return lines;
}
