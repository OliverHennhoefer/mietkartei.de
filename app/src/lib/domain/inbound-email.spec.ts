import { describe, expect, it } from 'vitest';
import { toBase64 } from '../encoding';
import {
	decodeRfc2047,
	extractInboundToken,
	formatInboundAddress,
	MAX_INBOUND_ATTACHMENT_BYTES,
	MAX_INBOUND_ATTACHMENTS,
	MIN_INLINE_IMAGE_BYTES,
	parseInboundJsonPayload,
	parseInboundMime,
	sanitizeInboundFilename
} from './inbound-email';

const PDF_BYTES = new TextEncoder().encode('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n');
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

describe('formatInboundAddress and extractInboundToken', () => {
	it('formats inbound addresses with normalized domain', () => {
		expect(formatInboundAddress(TOKEN, ' @Eingang.Mietkartei.DE ')).toBe(
			`belege+${TOKEN}@eingang.mietkartei.de`
		);
		expect(formatInboundAddress(TOKEN, '')).toBeNull();
		expect(formatInboundAddress('', 'eingang.mietkartei.de')).toBeNull();
	});

	it('extracts tokens from plus-addressed, bare, display-named, and multi-recipient headers', () => {
		expect(extractInboundToken(`belege+${TOKEN}@eingang.mietkartei.de`)).toBe(TOKEN);
		expect(extractInboundToken(`${TOKEN.toUpperCase()}@eingang.mietkartei.de`)).toBe(TOKEN);
		expect(
			extractInboundToken(`"Mietkartei, Belege" <belege+${TOKEN}@eingang.mietkartei.de>`)
		).toBe(TOKEN);
		expect(
			extractInboundToken(['other@example.org', `Belege <belege+${TOKEN}@eingang.mietkartei.de>`])
		).toBe(TOKEN);
		expect(extractInboundToken('short+abc@example.org')).toBeUndefined();
		expect(extractInboundToken('invalid-no-at')).toBeUndefined();
		expect(extractInboundToken(null)).toBeUndefined();
	});
});

describe('sanitizeInboundFilename', () => {
	it('strips paths, control chars, adds missing extension, and bounds length', () => {
		expect(sanitizeInboundFilename('../../evil/\x00Rechnung März.pdf', 'application/pdf')).toBe(
			'Rechnung März.pdf'
		);
		expect(sanitizeInboundFilename('  ...  ', 'application/pdf')).toBe('Beleg.pdf');
		expect(sanitizeInboundFilename('Heizung', 'image/jpeg')).toBe('Heizung.jpg');
		const longName = `${'a'.repeat(250)}.pdf`;
		const sanitized = sanitizeInboundFilename(longName, 'application/pdf');
		expect(sanitized.length).toBeLessThanOrEqual(200);
		expect(sanitized.endsWith('.pdf')).toBe(true);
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
	it('extracts PDF, XML, and image attachments from nested multipart MIME and discards body text', () => {
		const pdfB64 = toBase64(PDF_BYTES);
		const iconB64 = toBase64(pngBytes(512));
		const scanB64 = toBase64(jpegBytes(MIN_INLINE_IMAGE_BYTES + 10));
		const webpB64 = toBase64(webpBytes(64));
		const email = [
			`To: "Belege" <belege+${TOKEN}@eingang.mietkartei.de>`,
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
			iconB64,
			'--rel',
			'Content-Type: image/jpg; name="scan.jpg"',
			'Content-Disposition: inline; filename="scan.jpg"',
			'Content-Transfer-Encoding: base64',
			'',
			scanB64,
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
		expect(extractInboundToken(parsed.to)).toBe(TOKEN);
		expect(parsed.attachments.map((a) => [a.filename, a.contentType])).toEqual([
			['scan.jpg', 'image/jpeg'],
			['Rechnung März.pdf', 'application/pdf'],
			['XRechnung 2026.xml', 'application/xml'],
			['photo.webp', 'image/webp']
		]);
		// 1 tiny inline signature image + 1 disallowed html attachment.
		expect(parsed.skipped).toBe(2);
		expect(parsed.attachments[1].bytes).toEqual(PDF_BYTES);
		expect(new TextDecoder().decode(parsed.attachments[2].bytes)).toBe(
			'<?xml version="1.0" encoding="UTF-8"?><Invoice/>'
		);
		expect(JSON.stringify(parsed)).not.toContain('streng geheimer');
	});

	it('handles LF line endings, spoofed magic bytes, invalid XML, binary 8bit parts, and attachment cap', () => {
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
			'Content-Type: text/xml; name="bad.xml"',
			'Content-Disposition: attachment; filename="bad.xml"',
			'',
			'not xml at all',
			'--b--'
		);
		const parsed = parseInboundMime(new TextEncoder().encode(parts.join('\n')));
		expect(parsed.attachments).toHaveLength(MAX_INBOUND_ATTACHMENTS);
		expect(parsed.skipped).toBe(4);
	});
});

describe('parseInboundJsonPayload', () => {
	it('parses valid structured webhook payloads and skips invalid entries', () => {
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
	});

	it('rejects malformed top-level JSON payloads and honors the attachment cap', () => {
		expect(parseInboundJsonPayload(null)).toBeNull();
		expect(parseInboundJsonPayload([])).toBeNull();
		expect(parseInboundJsonPayload({ to: [] })).toBeNull();
		expect(parseInboundJsonPayload({ to: 123 })).toBeNull();
		expect(parseInboundJsonPayload({ to: 'a@b.de', attachments: 'nope' })).toBeNull();

		const many = Array.from({ length: MAX_INBOUND_ATTACHMENTS + 3 }, (_, i) => ({
			filename: `f${i}.pdf`,
			contentType: 'application/pdf',
			contentBase64: toBase64(PDF_BYTES)
		}));
		const parsed = parseInboundJsonPayload({ to: [`belege+${TOKEN}@x.de`], attachments: many });
		expect(parsed!.attachments).toHaveLength(MAX_INBOUND_ATTACHMENTS);
		expect(parsed!.skipped).toBe(3);

		expect(parseInboundJsonPayload({ to: ['ok@x.de', 42] })).toBeNull();
		expect(parseInboundJsonPayload({ to: `belege+${TOKEN}@x.de` })).toEqual({
			to: [`belege+${TOKEN}@x.de`],
			attachments: [],
			skipped: 0
		});

		const variants = parseInboundJsonPayload({
			to: `belege+${TOKEN}@x.de`,
			attachments: [
				{
					filename: 'inline-disp.png',
					contentType: 'image/png',
					contentBase64: toBase64(pngBytes(64)),
					disposition: 'inline'
				},
				{
					filename: 'inline-cid.png',
					contentType: 'image/png',
					contentBase64: toBase64(pngBytes(64)),
					contentId: 'cid-1'
				},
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
		expect(variants!.skipped).toBe(8);
	});
});

describe('MIME and header edge cases', () => {
	it('handles escaped quotes, empty list segments, RFC 2231 variants, QP non-hex, and header quirks', () => {
		expect(
			extractInboundToken(`"A \\"B\\", C" <first@example.org>, , belege+${TOKEN}@eingang.de`)
		).toBe(TOKEN);
		expect(sanitizeInboundFilename(undefined, 'application/unknown')).toBe('Beleg');
		expect(sanitizeInboundFilename('.pdf', 'application/pdf')).toBe('pdf.pdf');
		expect(sanitizeInboundFilename('a'.repeat(500), 'application/pdf')).toHaveLength(200);

		// Header-only email (no blank line separator) and no recipient headers.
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
			'<?xml version=3D"1.0"?><Note>a=ZZb</Note>',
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
