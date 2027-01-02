const IMAGE_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type ImageMimeType = (typeof IMAGE_MIME_TYPES)[number];

export function isImageMimeType(value: unknown): value is ImageMimeType {
	return typeof value === 'string' && (IMAGE_MIME_TYPES as readonly string[]).includes(value);
}

/** Attachment limits for the chat. The document extraction endpoint has its own limits. */
export const MAX_IMAGE_ATTACHMENTS = 2;
export const MAX_IMAGE_BASE64_TOTAL = 3 * 1024 * 1024;
export const MAX_PDF_ATTACHMENTS = 2;
export const MAX_PDF_TEXT_CHARS = 12_000;
export const MAX_RAW_INPUT_BYTES = 15 * 1024 * 1024;

export type ImageAttachment = {
	kind: 'image';
	name: string;
	mimeType: ImageMimeType;
	/** Raw base64 payload without a data URL prefix. */
	data: string;
};

type TextAttachment = {
	kind: 'pdf';
	name: string;
	text: string;
};

export type ChatAttachment = ImageAttachment | TextAttachment;
