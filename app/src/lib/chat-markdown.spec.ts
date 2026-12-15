import { describe, expect, it } from 'vitest';
import { chatMarkdown } from './chat-markdown';

describe('chatMarkdown', () => {
	it('sets paragraphs, lists, bold and links', () => {
		expect(
			chatMarkdown(
				'Unter **Betriebskosten → Belege**:\n\n- Beleg erfassen\n- Speichern\n\n1. eins\n2. zwei\n\nMehr: [Anleitung](https://docs.mietkartei.de/anleitungen/nebenkostenabrechnung/)'
			)
		).toBe(
			'<p>Unter <strong>Betriebskosten → Belege</strong>:</p>' +
				'<ul><li>Beleg erfassen</li><li>Speichern</li></ul>' +
				'<ol><li>eins</li><li>zwei</li></ol>' +
				'<p>Mehr: <a href="https://docs.mietkartei.de/anleitungen/nebenkostenabrechnung/" target="_blank" rel="noreferrer">Anleitung</a></p>'
		);
	});

	it('marks links to pages of the app, so the panel opens them itself', () => {
		expect(chatMarkdown('Öffne [Belege](/betriebskosten/belege).')).toBe(
			'<p>Öffne <a href="/betriebskosten/belege" class="app-link" data-app-link>Belege</a>.</p>'
		);
		// Two slashes would lead to another host.
		expect(chatMarkdown('[x](//evil.example)')).toBe('<p>[x](//evil.example)</p>');
	});

	it('links bare https addresses without the full stop after them', () => {
		expect(chatMarkdown('Siehe https://docs.mietkartei.de/.')).toBe(
			'<p>Siehe <a href="https://docs.mietkartei.de/" target="_blank" rel="noreferrer">https://docs.mietkartei.de/</a>.</p>'
		);
	});

	it('never lets HTML or other schemes through', () => {
		const html = chatMarkdown(
			'<img src=x onerror=alert(1)> [a](javascript:alert(1)) [b](http://example.org) "q"'
		);
		expect(html).not.toContain('<img');
		expect(html).not.toContain('href="javascript');
		expect(html).not.toContain('href="http:');
		expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
		expect(html).toContain('&quot;q&quot;');
	});

	it('keeps single line breaks and turns headings into bold lines', () => {
		expect(chatMarkdown('## Schritte\nerst das\ndann das')).toBe(
			'<p><strong>Schritte</strong><br>erst das<br>dann das</p>'
		);
	});
});
