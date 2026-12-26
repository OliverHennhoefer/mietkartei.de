import { letterText, type Letter } from './letters';

// The same plain-text merge for the live preview and the filed PDF. Replacement values are data,
// never interpreted as placeholders themselves.
export const placeholders = [
	'Anrede',
	'Mieter',
	'Einheit',
	'Objekt',
	'Adresse',
	'Mietbeginn',
	'Datum',
	'Vermieter'
] as const;
export type LetterFields = Record<(typeof placeholders)[number], string>;
export type Recipient = {
	leaseId: string;
	/** Missing when a partial postal address needs correction before filing. */
	address: string[] | null;
	fields: LetterFields;
};
export type LetterDraft = { subject: string; body: string };
export const MAX_LETTERS = 50;
export const MAX_BODY = 12000;
export const MAX_SUBJECT = 180;

export const examples = [
	{
		name: 'Zählerstände anfordern',
		subject: 'Zählerstände für {{Einheit}}',
		body: '{{Anrede}}\n\nbitte teilen Sie mir die aktuellen Zählerstände für {{Einheit}} ({{Adresse}}) mit. Geben Sie zu jedem Stand die Zählernummer und das Ablesedatum an.\n\nVielen Dank für Ihre Unterstützung.'
	},
	{
		name: 'Kontaktdaten prüfen',
		subject: 'Ihre Kontaktdaten für {{Objekt}}',
		body: '{{Anrede}}\n\ndamit ich Sie bei einem Schaden am Objekt {{Adresse}} schnell erreichen kann, teilen Sie mir bitte mit, falls sich Ihre Telefonnummer oder E-Mail-Adresse geändert hat.'
	}
];

const token = /\{\{([^{}\n]*)\}\}/g;

export function draftError({ subject, body }: LetterDraft): string | undefined {
	if (!subject.trim() || !body.trim() || body.trim() === '{{Anrede}}')
		return 'Bitte gib Betreff und Brieftext ein.';
	if (subject.length > MAX_SUBJECT || /[\r\n]/.test(subject))
		return `Der Betreff darf eine Zeile mit höchstens ${MAX_SUBJECT} Zeichen umfassen.`;
	if (body.length > MAX_BODY) return `Der Brieftext darf höchstens ${MAX_BODY} Zeichen umfassen.`;
	const text = subject + '\n' + body;
	for (const [match, field] of text.matchAll(token)) {
		if (!placeholders.some((name) => name === field)) return `Unbekannter Platzhalter: ${match}`;
	}
	if (/[{}]/.test(text.replace(token, '')))
		return 'Prüfe die geschweiften Klammern der Platzhalter.';
	return undefined;
}

type MergeResult = { ok: true; letter: Letter } | { ok: false; message: string };

export function mergeLetter(
	draft: LetterDraft,
	sender: string[],
	recipient: Recipient
): MergeResult {
	const error = draftError(draft);
	if (error) return { ok: false, message: error };
	const { fields, address } = recipient;
	if (!address)
		return {
			ok: false,
			message: `Bitte ergänze die Postanschrift für ${fields.Mieter} (${fields.Einheit}).`
		};
	const fill = (text: string) =>
		text.replace(token, (_, name: keyof LetterFields) => fields[name]).trim();
	const subject = fill(draft.subject);
	const body = fill(draft.body.replaceAll('\r', ''));
	if (subject.length > MAX_SUBJECT || body.length > MAX_BODY)
		return {
			ok: false,
			message: 'Der Betreff oder Brieftext ist nach dem Einsetzen der Platzhalter zu lang.'
		};
	const result = letterText(body.split(/\n(?:[ \t]*\n)+/), 1);
	if (!result.ok) return result;
	return {
		ok: true,
		letter: {
			sender,
			recipient: address,
			date: fields.Datum,
			subject,
			paragraphs: result.text.split('\n\n'),
			closing: ['Mit freundlichen Grüßen', '', fields.Vermieter]
		}
	};
}
