// The little Markdown the chat assistant writes, turned into HTML for its panel: paragraphs, lists
// with "-" or "1.", **bold**, `code`, links to https addresses and links to pages of the app
// ("/betriebskosten/belege"), which the panel opens itself and points out. Everything else stays text.
// The text is escaped first, so an answer can never bring its own HTML into the page.

function escape(text: string): string {
	return text
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}

const TOKEN =
	/`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]]+)\]\((https:\/\/[^\s)]+)\)|\[([^\]]+)\]\((\/(?!\/)[a-z0-9\-/]*)\)|(https:\/\/[^\s<)]+[^\s<).,;:!?])/g;

/** One line of text turned into escaped HTML with its inline marks, without nesting links or parsing inside code. */
function inline(text: string, allowLinks = true): string {
	let out = '';
	let lastIndex = 0;
	for (const match of text.matchAll(TOKEN)) {
		const index = match.index;
		if (index > lastIndex) out += escape(text.slice(lastIndex, index));
		const [full, code, bold, extLabel, extUrl, appLabel, appPath, bareUrl] = match;
		if (code !== undefined) {
			out += `<code>${escape(code)}</code>`;
		} else if (bold !== undefined) {
			out += `<strong>${inline(bold, allowLinks)}</strong>`;
		} else if (allowLinks && extLabel !== undefined && extUrl !== undefined) {
			out += `<a href="${escape(extUrl)}" target="_blank" rel="noreferrer">${inline(extLabel, false)}</a>`;
		} else if (allowLinks && appLabel !== undefined && appPath !== undefined) {
			out += `<a href="${appPath}" class="app-link" data-app-link>${inline(appLabel, false)}</a>`;
		} else if (allowLinks && bareUrl !== undefined) {
			const before = index > 0 ? text[index - 1] : '';
			if (!before || /[\s(]/.test(before)) {
				const safe = escape(bareUrl);
				out += `<a href="${safe}" target="_blank" rel="noreferrer">${safe}</a>`;
			} else {
				out += escape(bareUrl);
			}
		} else {
			out += escape(full);
		}
		lastIndex = index + full.length;
	}
	if (lastIndex < text.length) out += escape(text.slice(lastIndex));
	return out;
}

export function chatMarkdown(text: string): string {
	const blocks: string[] = [];
	let list: { tag: 'ul' | 'ol'; items: string[] } | undefined;
	let paragraph: string[] = [];
	const flushParagraph = () => {
		if (paragraph.length) blocks.push(`<p>${paragraph.join('<br>')}</p>`);
		paragraph = [];
	};
	const flushList = () => {
		if (list)
			blocks.push(
				`<${list.tag}>${list.items.map((item) => `<li>${item}</li>`).join('')}</${list.tag}>`
			);
		list = undefined;
	};
	for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
		const line = raw.trimEnd();
		const bullet = /^\s*[-*•]\s+(.*)$/.exec(line);
		const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
		if (bullet || numbered) {
			flushParagraph();
			const tag = bullet ? 'ul' : 'ol';
			if (list?.tag !== tag) flushList();
			list ??= { tag, items: [] };
			list.items.push(inline((bullet ?? numbered)![1]));
		} else if (!line.trim()) {
			flushParagraph();
			flushList();
		} else {
			flushList();
			// A heading is set as a bold line of its own; strip surrounding ** if already bold.
			const heading = /^#{1,6}\s+(.*)$/.exec(line);
			if (heading) {
				const title = heading[1].replace(/^\*\*([^*]+)\*\*$/, '$1');
				paragraph.push(`<strong>${inline(title)}</strong>`);
			} else {
				paragraph.push(inline(line));
			}
		}
	}
	flushParagraph();
	flushList();
	return blocks.join('');
}
