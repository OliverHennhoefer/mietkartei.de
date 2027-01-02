// What the help assistant knows: the user documentation (docs/) and the guides of the homepage
// (website/ratgeber/), bundled into the build as text. Every question gets the few sections that
// match it best, so a request carries a few thousand words instead of the whole documentation.
// Nothing of the account goes along; see #lib/server/assistant/index.ts.

const docs = import.meta.glob<string>(
	[
		'../../../../../docs/index.md',
		'../../../../../docs/selbst-hosten.md',
		'../../../../../docs/anleitungen/*.md'
	],
	{
		query: '?raw',
		import: 'default',
		eager: true
	}
);
const guides = import.meta.glob<string>('../../../../../website/ratgeber/*.md', {
	query: '?raw',
	import: 'default',
	eager: true
});

/** One section of a page: its heading, the page it belongs to and where to read it. */
export type KnowledgeChunk = {
	page: string;
	heading: string;
	url: string;
	text: string;
};

/** Characters of the sections one question may bring along, about 3,000 tokens. */
export const KNOWLEDGE_BUDGET = 12_000;
/** Maximum length of one independently searchable passage. */
const CHUNK_MAX = 4_000;

function stripFrontMatter(source: string): { title: string; body: string } {
	const match = /^---\n([\s\S]*?)\n---\n?/.exec(source);
	if (!match) return { title: '', body: source };
	const title = /^title:\s*"?(.*?)"?\s*$/m.exec(match[1])?.[1] ?? '';
	return { title, body: source.slice(match[0].length) };
}

/** Markdown reduced to what reads well as plain text: no images, no admonition markers, no link targets. */
export function plainMarkdown(text: string): string {
	return text
		.replace(/!\[[^\]]*\]\([^)]*\)(\{[^}]*\})?/g, '')
		.replace(/^!!!\s*\w+\s*"([^"]*)"\s*$/gm, '$1:')
		.replace(/^!!!\s*\w+\s*$/gm, '')
		.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
		.replace(/\{[#.][^}]*\}/g, '')
		.replace(/\n{3,}/g, '\n\n')
		.trim();
}

/** Prefer complete paragraphs, then lines and words. Keep even a short final passage. */
function passages(text: string): string[] {
	const result: string[] = [];
	while (text.length > CHUNK_MAX) {
		const prefix = text.slice(0, CHUNK_MAX + 1);
		let end = prefix.lastIndexOf('\n\n');
		if (end < 1) end = prefix.lastIndexOf('\n');
		if (end < 1) end = prefix.lastIndexOf(' ');
		if (end < 1) {
			// A single long token can span the whole window. Keep surrogate pairs together.
			end = text.codePointAt(CHUNK_MAX - 1)! > 0xffff ? CHUNK_MAX - 1 : CHUNK_MAX;
		}
		result.push(text.slice(0, end).trimEnd());
		text = text.slice(end).trimStart();
	}
	if (text) result.push(text);
	return result;
}

/** Split at second-level headings and use subheadings to give long sections more precise titles. */
export function chunkPage(source: string, url: string): KnowledgeChunk[] {
	const { title, body } = stripFrontMatter(source);
	const heading1 = /^#\s+(.+)$/m.exec(body)?.[1]?.trim();
	const page = heading1 ?? title;
	const chunks: KnowledgeChunk[] = [];
	const parts = body.split(/^##\s+/m);
	parts.forEach((part, index) => {
		const lines = part.split('\n');
		const heading = index === 0 ? page : (lines.shift() ?? '').replace(/\{[^}]*\}/g, '').trim();
		const text = plainMarkdown(
			(index === 0 ? part.replace(/^#\s+.+$/m, '') : lines.join('\n')).trim()
		);
		if (text.length < 40) return;
		const blocks = text.length > CHUNK_MAX ? text.split(/\n(?=### )/) : [text];
		for (const block of blocks) {
			const subheading = /^### (.+)\n/.exec(block);
			const label = subheading ? `${heading} › ${subheading[1]}` : heading;
			const content = block.slice(subheading?.[0].length ?? 0).trim();
			for (const passage of passages(content)) {
				chunks.push({ page, heading: label, url, text: passage });
			}
		}
	});
	return chunks;
}

function slug(path: string): string {
	return path.split('/').pop()?.replace(/\.md$/, '') ?? '';
}

function docsUrl(path: string): string {
	const name = slug(path);
	if (name === 'index') return 'https://docs.mietkartei.de/';
	if (path.includes('/anleitungen/')) return `https://docs.mietkartei.de/anleitungen/${name}/`;
	return `https://docs.mietkartei.de/${name}/`;
}

let all: KnowledgeChunk[] | undefined;

/** Every section of the documentation and the guides, read once per instance. */
export function knowledge(): KnowledgeChunk[] {
	all ??= [
		...Object.entries(docs).flatMap(([path, source]) => chunkPage(source, docsUrl(path))),
		...Object.entries(guides)
			.filter(([path]) => !slug(path).startsWith('_'))
			.flatMap(([path, source]) =>
				chunkPage(source, `https://mietkartei.de/ratgeber/${slug(path)}/`)
			)
	];
	return all;
}

export const STOPWORDS = new Set(
	(
		'aber alle als also auch auf aus bei bin bis bitte dann das dass dem den der des die dies diese ' +
		'dieser doch dort durch ein eine einem einen einer eines etwa fur gibt hab habe haben hat hier ' +
		'ich ihr ihre ist jetzt kann kein keine man mehr mein meine mich mir mit muss nach nicht noch nur ' +
		'oder ohne sich sie sind soll uber und uns unter vom von vor war was weil welche wenn wer wie ' +
		'wieso will wir wird wo zum zur zu'
	).split(' ')
);

/** ASCII-folded form for German umlauts/ß before NFKD strips diacritics, so "Zaehler" matches "Zähler". */
export function foldGerman(text: string): string {
	return text
		.normalize('NFC')
		.toLowerCase()
		.replaceAll('ä', 'ae')
		.replaceAll('ö', 'oe')
		.replaceAll('ü', 'ue')
		.replaceAll('ß', 'ss');
}

/** Lower-case word stems of a text: umlauts folded, short and common words dropped, endings cut. */
export function terms(text: string): string[] {
	return (
		text
			.toLowerCase()
			.normalize('NFKD')
			.replace(/[\u0300-\u036f]/g, '')
			.match(/[a-z0-9ß]{3,}/g) ?? []
	)
		.filter((word) => !STOPWORDS.has(word))
		.map((word) => word.replace(/(ern|en|er|es|e|n|s)$/, '') || word);
}

type Indexed = { chunk: KnowledgeChunk; counts: Map<string, number>; title: Set<string> };
let index: { entries: Indexed[]; idf: Map<string, number> } | undefined;

function buildIndex() {
	const entries = knowledge().map((chunk) => {
		const counts = new Map<string, number>();
		for (const term of terms(chunk.text)) counts.set(term, (counts.get(term) ?? 0) + 1);
		return { chunk, counts, title: new Set(terms(`${chunk.page} ${chunk.heading}`)) };
	});
	const frequency = new Map<string, number>();
	for (const entry of entries)
		for (const term of new Set([...entry.counts.keys(), ...entry.title]))
			frequency.set(term, (frequency.get(term) ?? 0) + 1);
	const idf = new Map(
		[...frequency].map(([term, count]) => [term, Math.log(1 + entries.length / count)])
	);
	return { entries, idf };
}

/**
 * The sections that fit a question best, best first, together at most `budget` characters. A
 * word in a heading counts more than one in the text; words that stand in many sections count little.
 */
export function relevantKnowledge(question: string, budget = KNOWLEDGE_BUDGET): KnowledgeChunk[] {
	index ??= buildIndex();
	const wanted = [...new Set(terms(question))];
	if (wanted.length === 0) return [];
	const scored = index.entries
		.map((entry) => {
			let score = 0;
			for (const term of wanted) {
				const weight = index!.idf.get(term) ?? 0;
				const count = entry.counts.get(term) ?? 0;
				score += weight * ((count * 2.2) / (count + 1.2));
				if (entry.title.has(term)) score += weight * 1.5;
			}
			return { chunk: entry.chunk, score };
		})
		.filter((entry) => entry.score > 0)
		.sort((a, b) => b.score - a.score);
	const picked: KnowledgeChunk[] = [];
	let used = 0;
	for (const { chunk } of scored) {
		if (used + chunk.text.length > budget) continue;
		picked.push(chunk);
		used += chunk.text.length;
		if (picked.length >= 6) break;
	}
	return picked;
}
