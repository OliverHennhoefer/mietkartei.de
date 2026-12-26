// WinAnsi covers ASCII, Latin-1 and these 27 characters in its 0x80–0x9F block.
const WIN_ANSI_EXTRA = 'ŒœŠšŸŽžƒˆ˜–—‘’‚“”„†‡•…‰‹›€™';

// Close ASCII forms for characters a letter is likely to contain but WinAnsi has no glyph for
// (subscript digits as in CO₂, the figure dash, the minus sign), plus the em dash and the ellipsis,
// which are replaced as the design asks even though WinAnsi could encode them. Tabs become a
// space; a carriage return disappears so CRLF text wraps like LF text.
const REPLACEMENTS: Record<string, string> = {
	'₀': '0',
	'₁': '1',
	'₂': '2',
	'₃': '3',
	'₄': '4',
	'₅': '5',
	'₆': '6',
	'₇': '7',
	'₈': '8',
	'₉': '9',
	'⁰': '0',
	'⁴': '4',
	'⁵': '5',
	'⁶': '6',
	'⁷': '7',
	'⁸': '8',
	'⁹': '9',
	'‒': '-',
	'—': '-',
	'−': '-',
	'…': '...',
	'\t': ' ',
	'\r': '',
	// Letters of tenants' names without a decomposed form, e.g. Turkish and Polish.
	ı: 'i',
	İ: 'I',
	ł: 'l',
	Ł: 'L',
	đ: 'd',
	Đ: 'D',
	ħ: 'h'
};

function canEncode(char: string): boolean {
	const code = char.codePointAt(0) ?? 0;
	return (
		(code >= 0x20 && code <= 0x7e) ||
		(code >= 0xa0 && code <= 0xff) ||
		WIN_ANSI_EXTRA.includes(char)
	);
}

/** The letter without its accents (`ğ` → `g`, `ș` → `s`), if WinAnsi can encode what is left. */
function withoutAccents(char: string): string | undefined {
	const base = char.normalize('NFD').replace(/\p{M}/gu, '');
	return base && base !== char && [...base].every(canEncode) ? base : undefined;
}

/**
 * Makes `text` drawable with a standard font: characters WinAnsi cannot encode become a close
 * ASCII form (`CO₂` → `CO2`, `Yılmaz` → `Yilmaz`, `Kowalczyk-Wójcik` stays) or `?`. Line breaks
 * are kept; the caller wraps on them. A preview can flag missing glyphs before filing.
 */
export function toWinAnsi(text: string, onMissing?: (char: string) => void): string {
	let out = '';
	for (const char of text) {
		const glyph =
			REPLACEMENTS[char] ?? (char === '\n' || canEncode(char) ? char : withoutAccents(char));
		if (glyph === undefined) onMissing?.(char);
		out += glyph ?? '?';
	}
	return out;
}
