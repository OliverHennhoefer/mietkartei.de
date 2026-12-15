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

/** One line of escaped text with its inline marks. */
function inline(text: string): string {
	return escape(text)
		.replace(/`([^`]+)`/g, '<code>$1</code>')
		.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
		.replace(
			/\[([^\]]+)\]\((https:\/\/[^\s)]+)\)/g,
			'<a href="$2" target="_blank" rel="noreferrer">$1</a>'
		)
		.replace(
			/\[([^\]]+)\]\((\/(?!\/)[a-z0-9\-/]*)\)/g,
			'<a href="$2" class="app-link" data-app-link>$1</a>'
		)
		.replace(
			/(^|[\s(])(https:\/\/[^\s<)]+[^\s<).,;:!?])/g,
			'$1<a href="$2" target="_blank" rel="noreferrer">$2</a>'
		);
}

export function chatMarkdown(text: string): string {
	const blocks: string[] = [];
	let list: { tag: 'ul' | 'ol'; items: string[] } | undefined;
	let paragraph: string[] = [];
	const flushParagraph = () => {
		if (paragraph.length) blocks.push(`<p>${paragraph.map(inline).join('<br>')}</p>`);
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
			// A heading is set as a bold line of its own.
			const heading = /^#{1,6}\s+(.*)$/.exec(line);
			paragraph.push(heading ? `**${heading[1]}**` : line);
		}
	}
	flushParagraph();
	flushList();
	return blocks.join('');
}
