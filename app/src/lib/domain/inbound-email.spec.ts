import { describe, expect, it } from 'vitest';
import { toBase64 } from '../encoding';
import {
	decodeRfc2047,
	extractInboundToken,
	extractInboundTokens,
	formatInboundAddress,
	MAX_INBOUND_ATTACHMENT_BYTES,
	MAX_INBOUND_ATTACHMENTS,
	MAX_INBOUND_XML_BYTES,
	MIN_INLINE_IMAGE_BYTES,
	parseInboundJsonPayload,
	parseInboundMime,
	sanitizeInboundFilename
} from './inbound-email';

const PDF_BYTES = new TextEncoder().encode('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n');
const PDF_BYTES_2 = new TextEncoder().encode('%PDF-1.4\n2 0 obj\n<<>>\nendobj\n%%EOF\n');
const XML_BYTES = new TextEncoder().encode('<?xml version="1.0" encoding="UTF-8"?><Invoice/>');

function pngBytes(size = 32): Uint8Array {
	const bytes = new Uint8Array(size);
	bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
	return bytes;
}

function jpegBytes(size = 32): Uint8Array {
	const bytes = new Uint8Array(size);
	bytes.set([0xff, 0xd8, 0xff, 0xe0]);
	return bytes;
}

function webpBytes(size = 32): Uint8Array {
	const bytes = new Uint8Array(size);
	bytes.set([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);
	return bytes;
}

const TOKEN = '0123456789abcdef0123456789abcdef01234567';
const TOKEN_2 = 'abcdef0123456789abcdef0123456789abcdef01';

describe('formatInboundAddress and extractInboundTokens', () => {
	it('formats inbound addresses with normalized domain', () => {
		expect(formatInboundAddress(TOKEN, ' @Eingang.Mietkartei.DE ')).toBe(
			`belege+${TOKEN}@eingang.mietkartei.de`
		);
		expect(formatInboundAddress(TOKEN, '')).toBeNull();
		expect(formatInboundAddress('', 'eingang.mietkartei.de')).toBeNull();
	});

	it('extracts all unique 40-hex tokens and ignores non-hex or short addresses', () => {
		expect(extractInboundToken(`belege+${TOKEN}@eingang.mietkartei.de`)).toBe(TOKEN);
		expect(extractInboundToken(`${TOKEN.toUpperCase()}@eingang.mietkartei.de`)).toBe(TOKEN);
		expect(
			extractInboundToken(`"Mietkartei, Belege" <belege+${TOKEN}@eingang.mietkartei.de>`)
		).toBe(TOKEN);
		expect(
			extractInboundTokens([
				'very.long.corporate.address@example.org',
				`Belege <belege+${TOKEN}@eingang.mietkartei.de>`,
				`Dup <belege+${TOKEN.toUpperCase()}@eingang.mietkartei.de>`,
				`"A \\"B\\", C" <${TOKEN_2}@eingang.mietkartei.de>, , zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz@example.org`
			])
		).toEqual([TOKEN, TOKEN_2]);
		expect(extractInboundToken('short+abc@example.org')).toBeUndefined();
		expect(extractInboundToken('invalid-no-at')).toBeUndefined();
		expect(extractInboundToken(null)).toBeUndefined();
	});
});

describe('sanitizeInboundFilename', () => {
	it('strips paths, preserves numeric suffixes, forces matching extension, and bounds length', () => {
		expect(sanitizeInboundFilename('../../evil/\x00Rechnung März.pdf', 'application/pdf')).toBe(
			'Rechnung März.pdf'
		);
		expect(sanitizeInboundFilename('Rechnung 15.03', 'application/pdf')).toBe('Rechnung 15.03.pdf');
		expect(sanitizeInboundFilename('evil.exe', 'application/pdf')).toBe('evil.pdf');
		expect(sanitizeInboundFilename('scan.jpeg', 'image/jpeg')).toBe('scan.jpeg');
		expect(sanitizeInboundFilename('scan.png', 'image/jpeg')).toBe('scan.jpg');
		expect(sanitizeInboundFilename('  ...  ', 'application/pdf')).toBe('Beleg.pdf');
		expect(sanitizeInboundFilename('.pdf', 'application/pdf')).toBe('pdf.pdf');
		expect(sanitizeInboundFilename('Heizung', 'image/jpeg')).toBe('Heizung.jpg');
		expect(sanitizeInboundFilename(undefined, 'application/unknown')).toBe('Beleg');
		expect(sanitizeInboundFilename('datei.bin', 'application/unknown')).toBe('datei.bin');
		const longName = `${'a'.repeat(250)}.pdf`;
		const sanitized = sanitizeInboundFilename(longName, 'application/pdf');
		expect(sanitized.length).toBeLessThanOrEqual(200);
		expect(sanitized.endsWith('.pdf')).toBe(true);
		expect(sanitizeInboundFilename('a'.repeat(500), 'application/pdf')).toHaveLength(200);
	});
});

describe('decodeRfc2047', () => {
	it('decodes base64 and quoted-printable encoded words and collapses whitespace between them', () => {
		const b64 = toBase64(new TextEncoder().encode('Nebenkosten_März'));
		expect(decodeRfc2047(`=?UTF-8?B?${b64}?= =?UTF-8?Q?_2026=2Epdf?=`)).toBe(
			'Nebenkosten_März 2026.pdf'
		);
		expect(decodeRfc2047('=?ISO-8859-1?Q?Gr=FC=DFe.pdf?=')).toBe('Grüße.pdf');
		expect(decodeRfc2047('=?UNKNOWN-CHARSET?B?VGVzdA==?=')).toBe('Test');
		expect(decodeRfc2047('=?UTF-8?B?***?=')).toBe('=?UTF-8?B?***?=');
	});
});

describe('parseInboundMime', () => {
	it('prioritizes explicit/PDF/XML attachments over inline logos and discards body text', () => {
		const pdfB64 = toBase64(PDF_BYTES);
		const bigLogoB64 = toBase64(jpegBytes(MIN_INLINE_IMAGE_BYTES + 100));
		const smallIconB64 = toBase64(pngBytes(512));
		const webpB64 = toBase64(webpBytes(64));
		const email = [
			`To: "Belege" <belege+${TOKEN}@eingang.mietkartei.de>`,
			`Cc: ${TOKEN_2}@eingang.mietkartei.de`,
			`Delivered-To: belege+${TOKEN}@eingang.mietkartei.de`,
			'Subject: Geheimer Betreff',
			'MIME-Version: 1.0',
			'Content-Type: multipart/mixed; boundary="outer"',
			'',
			'--outer',
			'Content-Type: multipart/related; boundary="rel"',
			'',
			'--rel',
			'Content-Type: multipart/alternative; boundary="alt"',
			'',
			'--alt',
			'Content-Type: text/plain; charset="utf-8"',
			'',
			'Sehr geehrte Damen und Herren, streng geheimer E-Mail-Text.',
			'--alt',
			'Content-Type: text/html; charset="utf-8"',
			'',
			'<p>HTML Body</p>',
			'--alt--',
			'--rel',
			'Content-Type: image/png; name="sig.png"',
			'Content-Disposition: inline; filename="sig.png"',
			'Content-ID: <sig1@example.org>',
			'Content-Transfer-Encoding: base64',
			'',
			smallIconB64,
			'--rel',
			'Content-Type: image/jpg; name="logo-large.jpg"',
			'Content-Transfer-Encoding: base64',
			'',
			bigLogoB64,
			'--rel--',
			'--outer',
			'Content-Type: application/pdf',
			'Content-Disposition: attachment;',
			" filename*=UTF-8''Rechnung%20M%C3%A4rz.pdf",
			'Content-Transfer-Encoding: base64',
			'',
			pdfB64,
			'--outer',
			'Content-Type: application/xml',
			'Content-Disposition: attachment;',
			" filename*0*=utf-8''XRechnung%20;",
			' filename*1*=2026.xml',
			'Content-Transfer-Encoding: quoted-printable',
			'',
			'<?xml version=3D"1.0" encoding=3D"UTF-8"?>=\r\n<Invoice/>',
			'--outer',
			'Content-Type: application/octet-stream; name="photo.webp"',
			'Content-Disposition: attachment; filename="photo.webp"',
			'Content-Transfer-Encoding: base64',
			'',
			webpB64,
			'--outer',
			'Content-Type: text/html; name="bad.html"',
			'Content-Disposition: attachment; filename="bad.html"',
			'',
			'<script>alert(1)</script>',
			'--outer--'
		].join('\r\n');

		const parsed = parseInboundMime(email);
		expect(extractInboundTokens(parsed.to)).toEqual([TOKEN, TOKEN_2]);
		expect(parsed.attachments.map((a) => [a.filename, a.contentType])).toEqual([
			['Rechnung März.pdf', 'application/pdf'],
			['XRechnung 2026.xml', 'application/xml'],
			['photo.webp', 'image/webp']
		]);
		// 2 inline images (dropped because explicit attachments exist) + 1 disallowed html attachment.
		expect(parsed.skipped).toBe(3);
		expect(parsed.attachments[0].bytes).toEqual(PDF_BYTES);
		expect(new TextDecoder().decode(parsed.attachments[1].bytes)).toBe(
			'<?xml version="1.0" encoding="UTF-8"?><Invoice/>'
		);
		expect(JSON.stringify(parsed)).not.toContain('streng geheimer');
	});

	it('keeps only inline images >= 25 KB when an email has no explicit/PDF/XML attachments', () => {
		const email = [
			`To: belege+${TOKEN}@eingang.mietkartei.de`,
			'Content-Type: multipart/related; boundary="r"',
			'',
			'--r',
			'Content-Type: image/png; name="sig.png"',
			'Content-Disposition: inline; filename="sig.png"',
			'Content-Transfer-Encoding: base64',
			'',
			toBase64(pngBytes(8 * 1024)),
			'--r',
			'Content-Type: image/jpeg; name="beleg-foto.jpg"',
			'Content-Disposition: inline; filename="beleg-foto.jpg"',
			'Content-Transfer-Encoding: base64',
			'',
			toBase64(jpegBytes(MIN_INLINE_IMAGE_BYTES + 1)),
			'--r--'
		].join('\r\n');
		const parsed = parseInboundMime(email);
		expect(parsed.attachments.map((a) => a.filename)).toEqual(['beleg-foto.jpg']);
		expect(parsed.skipped).toBe(1);
	});

	it('recurses into forwarded message/rfc822 (.eml) attachments without trusting inner To headers', () => {
		const inner = [
			`To: belege+${TOKEN_2}@evil.example`,
			'Content-Type: multipart/mixed; boundary="in"',
			'',
			'--in',
			'Content-Type: application/pdf; name="forwarded.pdf"',
			'Content-Disposition: attachment; filename="forwarded.pdf"',
			'Content-Transfer-Encoding: base64',
			'',
			toBase64(PDF_BYTES_2),
			'--in--'
		].join('\r\n');
		const outer = [
			`To: belege+${TOKEN}@eingang.mietkartei.de`,
			'Content-Type: multipart/mixed; boundary="out"',
			'',
			'--out',
			'Content-Type: message/rfc822; name="weitergeleitet.eml"',
			'Content-Disposition: attachment; filename="weitergeleitet.eml"',
			'',
			inner,
			'--out',
			'Content-Type: message/rfc822; name="broken.eml"',
			'Content-Transfer-Encoding: base64',
			'',
			'!!!invalid-base64!!!',
			'--out--'
		].join('\r\n');
		const parsed = parseInboundMime(outer);
		expect(extractInboundTokens(parsed.to)).toEqual([TOKEN]);
		expect(parsed.attachments.map((a) => a.filename)).toEqual(['forwarded.pdf']);
		expect(parsed.skipped).toBe(1);
	});

	it('validates XML via parseXml (rejects DOCTYPE, HTML, SVG, malformed, >2 MB) and caps parts', () => {
		const parts = [
			`To: ${TOKEN}@eingang.mietkartei.de`,
			'Content-Type: multipart/mixed; boundary="b"',
			''
		];
		for (let i = 0; i < MAX_INBOUND_ATTACHMENTS + 2; i += 1) {
			parts.push(
				'--b',
				`Content-Type: application/pdf; name="doc-${i}.pdf"`,
				`Content-Disposition: attachment; filename="doc-${i}.pdf"`,
				'Content-Transfer-Encoding: base64',
				'',
				toBase64(PDF_BYTES)
			);
		}
		parts.push(
			'--b',
			'Content-Type: application/pdf; name="fake.pdf"',
			'Content-Disposition: attachment; filename="fake.pdf"',
			'Content-Transfer-Encoding: 8bit',
			'',
			'NOT A PDF',
			'--b',
			'Content-Type: text/xml; name="doctype.xml"',
			'Content-Disposition: attachment; filename="doctype.xml"',
			'',
			'<!DOCTYPE foo [<!ENTITY x "bar">]><Invoice>&x;</Invoice>',
			'--b',
			'Content-Type: application/xml; name="page.xml"',
			'Content-Disposition: attachment; filename="page.xml"',
			'',
			'<html><body/></html>',
			'--b',
			'Content-Type: application/xml; name="icon.xml"',
			'Content-Disposition: attachment; filename="icon.xml"',
			'',
			'<svg xmlns="http://www.w3.org/2000/svg"/>',
			'--b',
			'Content-Type: application/xml; name="huge.xml"',
			'Content-Disposition: attachment; filename="huge.xml"',
			'',
			`<Invoice>${'x'.repeat(MAX_INBOUND_XML_BYTES)}</Invoice>`,
			'--b',
			'Content-Type: application/pdf; name="huge-7bit.pdf"',
			'Content-Disposition: attachment; filename="huge-7bit.pdf"',
			'Content-Transfer-Encoding: 7bit',
			'',
			'x'.repeat(MAX_INBOUND_ATTACHMENT_BYTES + 10),
			'--b',
			'Content-Type: application/pdf; name="huge-qp.pdf"',
			'Content-Disposition: attachment; filename="huge-qp.pdf"',
			'Content-Transfer-Encoding: quoted-printable',
			'',
			'x'.repeat(MAX_INBOUND_ATTACHMENT_BYTES * 2 + 10),
			'--b--'
		);
		const parsed = parseInboundMime(new TextEncoder().encode(parts.join('\n')));
		expect(parsed.attachments).toHaveLength(MAX_INBOUND_ATTACHMENTS);
		// 2 excess PDFs + 1 fake PDF + 4 invalid XMLs + 2 oversized parts.
		expect(parsed.skipped).toBe(9);
	});

	it('handles escaped quotes, RFC 2231 variants, QP soft LF breaks, caps MIME parts, and header quirks', () => {
		expect(parseInboundMime('Subject: Only header\r\nNotAHeaderLine')).toEqual({
			to: [],
			attachments: [],
			skipped: 0
		});

		const email = [
			'To: first@example.org',
			`To: belege+${TOKEN}@eingang.de`,
			'NotAHeaderLine',
			'Content-Type: multipart/mixed; boundary="b"',
			'',
			'--bX',
			'ignored boundary prefix collision',
			'--b',
			'Content-Disposition: attachment; ; filename="Rechnung \\"A\\"; 1.pdf"; filename="dup.pdf"',
			'Content-Type: application/pdf',
			'Content-Transfer-Encoding: base64',
			'',
			toBase64(PDF_BYTES),
			'--b',
			"Content-Disposition: attachment; filename*=''Leer%20Zeichensatz.pdf",
			'Content-Type: application/pdf',
			'Content-Transfer-Encoding: base64',
			'',
			toBase64(PDF_BYTES),
			'--b',
			'Content-Disposition: attachment; filename*=plain-fallback.pdf',
			'Content-Type: application/pdf',
			'Content-Transfer-Encoding: base64',
			'',
			toBase64(PDF_BYTES),
			'--b',
			'Content-Disposition: attachment; filename*0=part-; filename*1=unencoded.xml',
			'Content-Type: application/xml',
			'Content-Transfer-Encoding: quoted-printable',
			'',
			'<?xml version=3D"1.0"?>=\n<Note>a=ZZb</Note>',
			'--b',
			"Content-Disposition: attachment; filename*0*=''empty-charset.pdf",
			'Content-Type: application/pdf',
			'Content-Transfer-Encoding: base64',
			'',
			toBase64(PDF_BYTES),
			'--b',
			"Content-Disposition: attachment; filename*0*=utf-8''mixed-; filename*1=two.pdf",
			'Content-Type: application/pdf',
			'Content-Transfer-Encoding: base64',
			'',
			toBase64(PDF_BYTES),
			'--b',
			'Content-Type: application/pgp-signature',
			'',
			'signature-without-filename-or-disposition',
			'--b',
			'',
			'part without content-type defaults to text/plain',
			'--b--'
		].join('\r\n');

		const parsed = parseInboundMime(email);
		expect(parsed.to).toEqual(['first@example.org', `belege+${TOKEN}@eingang.de`]);
		expect(parsed.attachments.map((a) => a.filename)).toEqual([
			'Rechnung "A"; 1.pdf',
			'Leer Zeichensatz.pdf',
			'plain-fallback.pdf',
			'part-unencoded.xml',
			'empty-charset.pdf',
			'mixed-two.pdf'
		]);
		expect(new TextDecoder().decode(parsed.attachments[3].bytes)).toContain('a=ZZb');
		expect(parsed.skipped).toBe(0);

		// Stop traversing cleanly past MAX_MIME_PARTS (100).
		const flood = [`To: ${TOKEN}@x.de`, 'Content-Type: multipart/mixed; boundary="f"', ''];
		for (let i = 0; i < 110; i += 1) {
			flood.push('--f', 'Content-Type: text/plain', '', `p${i}`);
		}
		flood.push('--f--');
		expect(parseInboundMime(flood.join('\r\n')).attachments).toEqual([]);

		// Truncated multipart (no closing delimiter) stops safely.
		const truncated = [
			`To: ${TOKEN}@x.de`,
			'Content-Type: multipart/mixed; boundary="t"',
			'',
			'--t',
			'Content-Type: text/plain',
			'',
			'unterminated'
		].join('\r\n');
		expect(parseInboundMime(truncated).attachments).toEqual([]);

		// Deeply nested multipart stops at MAX_MIME_DEPTH without throwing.
		let nested = [
			'Content-Type: application/pdf; name="deep.pdf"',
			'Content-Disposition: attachment; filename="deep.pdf"',
			'Content-Transfer-Encoding: base64',
			'',
			toBase64(PDF_BYTES)
		].join('\r\n');
		for (let depth = 0; depth < 8; depth += 1) {
			const b = `d${depth}`;
			nested = [
				`Content-Type: multipart/mixed; boundary="${b}"`,
				'',
				`--${b}`,
				nested,
				`--${b}--`
			].join('\r\n');
		}
		expect(parseInboundMime(`To: ${TOKEN}@x.de\r\n${nested}`).attachments).toEqual([]);
	});
});

describe('parseInboundJsonPayload', () => {
	it('parses valid structured webhook payloads, prioritizes explicit attachments, and caps at 50 entries', () => {
		const parsed = parseInboundJsonPayload({
			to: `belege+${TOKEN}@eingang.mietkartei.de`,
			subject: 'Ignored subject',
			attachments: [
				{
					filename: 'Rechnung.pdf',
					contentType: 'application/pdf',
					contentBase64: toBase64(PDF_BYTES)
				},
				{
					filename: 'E-Rechnung.xml',
					contentType: 'text/xml',
					contentBase64: toBase64(XML_BYTES)
				},
				{
					filename: 'logo.png',
					contentType: 'image/png',
					contentBase64: toBase64(pngBytes(512)),
					inline: true
				},
				{
					filename: 'bad.pdf',
					contentType: 'application/pdf',
					contentBase64: '!!!not-base64!!!'
				},
				{
					filename: 'empty.pdf',
					contentType: 'application/pdf',
					contentBase64: ''
				},
				'not-an-object',
				{
					filename: 'huge.pdf',
					contentType: 'application/pdf',
					contentBase64: 'A'.repeat(Math.ceil(MAX_INBOUND_ATTACHMENT_BYTES / 3) * 4 + 4)
				}
			]
		});
		expect(parsed).not.toBeNull();
		expect(parsed!.attachments.map((a) => a.filename)).toEqual(['Rechnung.pdf', 'E-Rechnung.xml']);
		expect(parsed!.skipped).toBe(5);

		// Pure inline images keep only >= 25 KB.
		const inlineOnly = parseInboundJsonPayload({
			to: `belege+${TOKEN}@eingang.mietkartei.de`,
			attachments: [
				{
					filename: 'tiny.png',
					contentType: 'image/png',
					contentBase64: toBase64(pngBytes(64)),
					disposition: 'inline'
				},
				{
					filename: 'cid-photo.jpg',
					contentType: 'image/jpeg',
					contentBase64: toBase64(jpegBytes(MIN_INLINE_IMAGE_BYTES + 1)),
					contentId: 'cid-1'
				}
			]
		});
		expect(inlineOnly!.attachments.map((a) => a.filename)).toEqual(['cid-photo.jpg']);
		expect(inlineOnly!.skipped).toBe(1);
	});

	it('rejects malformed payloads, enforces MAX_JSON_ATTACHMENTS, and handles variants', () => {
		expect(parseInboundJsonPayload(null)).toBeNull();
		expect(parseInboundJsonPayload([])).toBeNull();
		expect(parseInboundJsonPayload({ to: [] })).toBeNull();
		expect(parseInboundJsonPayload({ to: 123 })).toBeNull();
		expect(parseInboundJsonPayload({ to: ['ok@x.de', 42] })).toBeNull();
		expect(parseInboundJsonPayload({ to: 'a@b.de', attachments: 'nope' })).toBeNull();
		expect(parseInboundJsonPayload({ to: `belege+${TOKEN}@x.de` })).toEqual({
			to: [`belege+${TOKEN}@x.de`],
			attachments: [],
			skipped: 0
		});

		const many = Array.from({ length: 55 }, (_, i) => ({
			filename: `f${i}.pdf`,
			contentType: 'application/pdf',
			contentBase64: toBase64(PDF_BYTES)
		}));
		const capped = parseInboundJsonPayload({ to: [`belege+${TOKEN}@x.de`], attachments: many });
		expect(capped!.attachments).toHaveLength(MAX_INBOUND_ATTACHMENTS);
		// 55 - 50 dropped upfront + 40 over MAX_INBOUND_ATTACHMENTS.
		expect(capped!.skipped).toBe(45);

		const variants = parseInboundJsonPayload({
			to: `belege+${TOKEN}@x.de`,
			attachments: [
				{
					filename: 123,
					contentType: 456,
					contentBase64: toBase64(PDF_BYTES)
				},
				{
					filename: 'ws.pdf',
					contentType: 'application/pdf',
					contentBase64: toBase64(PDF_BYTES)
						.replace(/=+$/, '')
						.replace(/(.{8})/g, '$1\n')
				},
				{
					filename: 'atob-throw.pdf',
					contentType: 'application/pdf',
					contentBase64: 'AA=A'
				},
				{
					filename: 'whitespace-bomb.pdf',
					contentType: 'application/pdf',
					contentBase64: ' '.repeat(Math.ceil(MAX_INBOUND_ATTACHMENT_BYTES / 3) * 8 + 10)
				},
				{
					filename: 'bom.xml',
					contentType: 'text/xml',
					contentBase64: toBase64(
						Uint8Array.from([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('<Invoice/>')])
					)
				},
				{
					filename: 'bad-utf8.xml',
					contentType: 'application/xml',
					contentBase64: toBase64(Uint8Array.from([0xff, 0xfe, 0x3c]))
				},
				{
					filename: 'no-ext',
					contentType: 'application/octet-stream',
					contentBase64: toBase64(PDF_BYTES)
				},
				{
					filename: 'empty-b64.pdf',
					contentType: 'application/pdf',
					contentBase64: '   '
				}
			]
		});
		expect(variants!.attachments.map((a) => a.filename)).toEqual(['ws.pdf', 'bom.xml']);
		expect(variants!.skipped).toBe(6);
	});
});
