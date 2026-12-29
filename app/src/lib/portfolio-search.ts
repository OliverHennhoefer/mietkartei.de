export const minSearchLength = 2;
export const maxSearchLength = 80;
export const maxSearchWords = 6;
export const hitsPerKind = 4;

export type SearchHit = {
	destination: string;
	title: string;
	detail: string;
	href: string;
};

export type SearchResult = {
	query: string;
	hits: SearchHit[];
	more: boolean;
};
