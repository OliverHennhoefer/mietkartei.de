import { describe, expect, it } from 'vitest';
import {
	chunkPage,
	knowledge,
	KNOWLEDGE_BUDGET,
	plainMarkdown,
	relevantKnowledge,
	terms
} from './knowledge';

describe('knowledge', () => {
	it('bundles the documentation and the guides', () => {
		const urls = new Set(knowledge().map((chunk) => chunk.url));
		expect(urls).toContain('https://docs.mietkartei.de/anleitungen/nebenkostenabrechnung/');
		expect(urls).toContain('https://docs.mietkartei.de/selbst-hosten/');
		expect(urls).toContain('https://mietkartei.de/ratgeber/umlagefaehige-nebenkosten/');
	});

	it('splits a page at its second-level headings', () => {
		const chunks = chunkPage(
			'---\ntitle: T\n---\n# Seite\n\nEinleitung mit genug Text, damit sie zählt, und noch etwas mehr.\n\n## Teil eins\n\nInhalt des ersten Teils, lang genug für einen eigenen Abschnitt.\n',
			'https://docs.example/'
		);
		expect(chunks.map((chunk) => [chunk.page, chunk.heading])).toEqual([
			['Seite', 'Seite'],
			['Seite', 'Teil eins']
		]);
	});

	it('drops images, link targets and admonition markers', () => {
		expect(
			plainMarkdown('![Bild](a.png)\n!!! tip "Ohne Konto"\n    Siehe [Rechner](https://x/).')
		).toBe('Ohne Konto:\n    Siehe Rechner.');
	});

	it('keeps the subsections at the end of long pages with their source and parent heading', () => {
		const paragraph = 'Eine vollständige Beschreibung der Ausgabe. '.repeat(60).trim();
		const chunks = chunkPage(
			`# Steuer\n## Werbungskosten\n${paragraph}\n\n${paragraph}\n\n### Darlehen\nRestschuld prüfen.`,
			'https://docs.example/steuer/'
		);
		expect(chunks.map((chunk) => chunk.text)).toEqual([paragraph, paragraph, 'Restschuld prüfen.']);
		expect(chunks[2]).toMatchObject({
			page: 'Steuer',
			heading: 'Werbungskosten › Darlehen',
			url: 'https://docs.example/steuer/'
		});
	});

	it('splits long lines at words and keeps even the short tail of an unbroken string', () => {
		const words = 'Abrechnung '.repeat(450).trim();
		const parts = chunkPage(words, 'u').map((chunk) => chunk.text);
		expect(parts.join(' ')).toBe(words);
		expect(parts).toHaveLength(2);
		const token = 'x'.repeat(3999) + '🏠' + 'y'.repeat(4000);
		const pieces = chunkPage(token, 'u').map((chunk) => chunk.text);
		expect(pieces.join('')).toBe(token);
		expect(pieces.map((piece) => piece.length)).toEqual([3999, 4000, 2]);
	});

	it('retrieves the loan instructions beyond the old cut-off within the same budget', () => {
		const found = relevantKnowledge('Restschuld Zinsbindung Anschlussfinanzierung');
		expect(found.some((chunk) => chunk.text.includes('Restschuld'))).toBe(true);
		expect(found.length).toBeLessThanOrEqual(6);
		expect(found.reduce((sum, chunk) => sum + chunk.text.length, 0)).toBeLessThanOrEqual(
			KNOWLEDGE_BUDGET
		);
		expect(knowledge().every((chunk) => chunk.text.length <= 4000)).toBe(true);
	});

	it('keeps autolinks, placeholders and comparisons intact', () => {
		expect(plainMarkdown('Öffne <http://localhost:3000>, prüfe `t=<Zeitpunkt>` und x < 300.')).toBe(
			'Öffne <http://localhost:3000>, prüfe `t=<Zeitpunkt>` und x < 300.'
		);
	});

	it('folds words to rough stems without common words', () => {
		expect(terms('Wie erstelle ich die Nebenkostenabrechnung?')).toEqual([
			'erstell',
			'nebenkostenabrechnung'
		]);
		expect(terms('Frage für Mieter über Kosten')).toEqual(['frag', 'miet', 'kost']);
	});

	it('finds the sections that fit a question, within the budget', () => {
		const found = relevantKnowledge('Welche Kosten darf ich auf die Mieter umlegen?');
		expect(found.length).toBeGreaterThan(0);
		expect(found.map((chunk) => chunk.url)).toContain(
			'https://mietkartei.de/ratgeber/umlagefaehige-nebenkosten/'
		);
		expect(found.reduce((sum, chunk) => sum + chunk.text.length, 0)).toBeLessThanOrEqual(
			KNOWLEDGE_BUDGET
		);
		const bank = relevantKnowledge('Wie importiere ich Kontoauszüge als camt.053?');
		expect(bank[0].url).toBe('https://docs.mietkartei.de/anleitungen/kontoauszuege-importieren/');
		expect(relevantKnowledge('und')).toEqual([]);
	});

	it('takes the title from the front matter, and pages without any', () => {
		const long = 'Ein Abschnitt mit genug Text, damit er als eigener Teil zählt.';
		expect(chunkPage(`---\ntitle: "Vom Titel"\n---\n${long}`, 'u')[0].page).toBe('Vom Titel');
		expect(chunkPage(`${long}\n\n## Kurz\n\nzu kurz`, 'u')).toMatchObject([{ page: '' }]);
	});

	it('keeps to the budget and finds nothing for words it does not know', () => {
		expect(relevantKnowledge('Nebenkostenabrechnung Umlageschlüssel', 10)).toEqual([]);
		expect(relevantKnowledge('xyzzy quux')).toEqual([]);
	});
});
