import { normalizeFloor, normalizePostalCode, normalizeStreet, singleLine } from './domain/address';
import { cappingPercents, type CappingPercent } from './domain/comparative-rent';
import { FormParser, type FieldErrors, type ParseResult } from './forms/fields';
import { buildingUseLabels, propertyKindLabels, stateLabels } from './labels';
import type { BuildingUse, PropertyKind } from './server/db/schema';
import { unitKinds, type UnitKind } from './units';
import type { GermanState } from './working-days';

export type { FieldErrors, ParseResult };

export type PropertyInput = {
	name: string;
	street: string;
	postalCode: string;
	city: string;
	kind: PropertyKind;
	/** For a condominium: the WEG-Verwalter; null otherwise. */
	associationManager: string | null;
	/** For a condominium: its MEA and the MEA of the WEG, both or neither; null otherwise. */
	ownershipShare: number | null;
	ownershipShareTotal: number | null;
	buildingUse: BuildingUse;
	/** Bundesland for the public holidays; null when not given. */
	state: GermanState | null;
	cappingPercent: CappingPercent;
	/** Persons a vacant unit counts with in the persons key, 0–10. */
	vacancyPersons: number;
	/**
	 * Kaufdatum (Übergang von Nutzen und Lasten); null when not given. Vacancy in the Auswertung
	 * counts from it, and it is the start of the AfA.
	 */
	acquisitionDate: string | null;
	notes: string | null;
};

export type UnitInput = {
	name: string;
	kind: UnitKind;
	floorArea: number | null;
	/** The floor area of the heated rooms (§ 7 Abs. 1 HeizKV); null: the floor area. */
	heatedArea: number | null;
	floor: string | null;
	rooms: number | null;
	notes: string | null;
};

// validation.ts is also loaded in the browser, so the enum comes from the labels, not the schema.
const buildingUses = Object.keys(buildingUseLabels) as BuildingUse[];
const propertyKinds = Object.keys(propertyKindLabels) as PropertyKind[];
const states = Object.keys(stateLabels) as GermanState[];

function text(form: FormData, name: string): string {
	const value = form.get(name);
	return typeof value === 'string' ? value.trim() : '';
}

/** The property form. Missing settings take the defaults of a new property. */
export function parseProperty(form: FormData): ParseResult<PropertyInput> {
	const parser = new FormParser<PropertyInput>(form);

	const name = parser.raw('name');
	if (!name) parser.fail('name', 'Bitte gib eine Bezeichnung an.');
	else if (name.length > 100) parser.fail('name', 'Die Bezeichnung ist zu lang.');
	const street = normalizeStreet(parser.raw('street'));
	if (!street) parser.fail('street', 'Bitte gib Straße und Hausnummer an.');
	else if (street.length > 200) parser.fail('street', 'Höchstens 200 Zeichen.');
	const postalCode = normalizePostalCode(parser.raw('postalCode'));
	if (!/^\d{5}$/.test(postalCode)) {
		parser.fail('postalCode', 'Die Postleitzahl hat fünf Ziffern.');
	}
	const city = singleLine(parser.raw('city'));
	if (!city) parser.fail('city', 'Bitte gib den Ort an.');
	else if (city.length > 100) parser.fail('city', 'Höchstens 100 Zeichen.');

	const kind = parser.oneOf('kind', propertyKinds, { required: false }) ?? 'building';
	const condominium = kind === 'condominium';
	const associationManager = parser.optionalText('associationManager', 200);
	const ownershipShare = parser.number('ownershipShare', { required: false, max: 1_000_000 });
	const ownershipShareTotal = parser.number('ownershipShareTotal', {
		required: false,
		max: 1_000_000
	});
	if (condominium) {
		if (ownershipShare !== null && ownershipShareTotal === null) {
			parser.fail('ownershipShareTotal', 'Bitte gib auch den MEA der ganzen WEG an.');
		} else if (ownershipShare === null && ownershipShareTotal !== null) {
			parser.fail('ownershipShare', 'Bitte gib auch den MEA dieser Wohnung an.');
		} else if (ownershipShare !== null && ownershipShareTotal !== null) {
			if (ownershipShare <= 0) parser.fail('ownershipShare', 'Der Anteil muss über 0 liegen.');
			else if (ownershipShare > ownershipShareTotal) {
				parser.fail(
					'ownershipShare',
					'Der Anteil der Wohnung kann nicht größer sein als die Anteile der WEG.'
				);
			}
		}
	}
	const buildingUse = parser.oneOf('buildingUse', buildingUses, { required: false });
	const state = parser.oneOf('state', states, { required: false });
	const capping = parser.oneOf('cappingPercent', cappingPercents.map(String), { required: false });
	const vacancyPersons = parser.number('vacancyPersons', {
		required: false,
		integer: true,
		min: 0,
		max: 10
	});
	const acquisitionDate = parser.date('acquisitionDate', { required: false });
	const notes = parser.optionalText('notes', 2000);

	return parser.result(() => ({
		name,
		street,
		postalCode,
		city,
		kind,
		associationManager: condominium ? associationManager : null,
		ownershipShare: condominium ? ownershipShare : null,
		ownershipShareTotal: condominium ? ownershipShareTotal : null,
		buildingUse: buildingUse ?? 'residential',
		state,
		cappingPercent: Number(capping ?? 20) as CappingPercent,
		vacancyPersons: vacancyPersons ?? 1,
		acquisitionDate,
		notes
	}));
}

/** A positive decimal (German comma accepted), null when empty; `message` replaces the generic error. */
function positiveNumber<T>(
	parser: FormParser<T>,
	name: keyof T & string,
	max: number,
	message: string
): number | null {
	const value = parser.number(name, { required: false, min: 0, max });
	if (value === 0 || parser.errors[name]) {
		delete parser.errors[name];
		parser.fail(name, message);
		return null;
	}
	return value;
}

/** The unit form. Floor area and rooms accept the German decimal comma ("72,5"). */
export function parseUnit(form: FormData): ParseResult<UnitInput> {
	const parser = new FormParser<UnitInput>(form);

	const name = parser.raw('name');
	if (!name) parser.fail('name', 'Bitte gib eine Bezeichnung an.');
	else if (name.length > 100) parser.fail('name', 'Die Bezeichnung ist zu lang.');

	const kindValue = parser.raw('kind');
	const kind = unitKinds.find((candidate) => candidate === kindValue);
	if (!kind) parser.fail('kind', 'Bitte wähle eine Art aus.');

	const floorArea = positiveNumber(
		parser,
		'floorArea',
		100_000,
		'Bitte gib die Fläche als positive Zahl in m² an.'
	);
	const heatedArea = positiveNumber(
		parser,
		'heatedArea',
		100_000,
		'Bitte gib die beheizte Fläche als positive Zahl in m² an.'
	);
	const typedFloor = parser.optionalText('floor', 50);
	const floor = typedFloor && normalizeFloor(typedFloor);
	const rooms = positiveNumber(
		parser,
		'rooms',
		100,
		'Bitte gib die Zimmer als positive Zahl an, z. B. 2,5.'
	);
	const notes = parser.optionalText('notes', 2000);

	return parser.result(() => ({
		name,
		kind: kind as UnitKind,
		floorArea,
		heatedArea,
		floor,
		rooms,
		notes
	}));
}

export type CredentialsInput = {
	email: string;
	password: string;
};

export const MIN_PASSWORD_LENGTH = 10;

/** For registration. The sign-in form only checks that both fields are filled in. */
export function parseCredentials(form: FormData): ParseResult<CredentialsInput> {
	const email = text(form, 'email');
	const password = form.get('password');
	const errors: FieldErrors<CredentialsInput> = {};

	if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
		errors.email = 'Bitte gib eine gültige E-Mail-Adresse an.';
	}
	if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
		errors.password = `Das Passwort braucht mindestens ${MIN_PASSWORD_LENGTH} Zeichen.`;
	} else if (password.length > 200) {
		errors.password = 'Das Passwort ist zu lang.';
	}

	// The password is never sent back to the form.
	if (Object.keys(errors).length > 0 || typeof password !== 'string') {
		return { ok: false, errors, values: { email } };
	}
	return { ok: true, data: { email, password } };
}
