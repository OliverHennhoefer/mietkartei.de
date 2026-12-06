import { letterTextEndpoints } from '#lib/server/letter-endpoints.ts';
import { rentLetter, updateRentLetterText } from '#lib/server/rent-adjustments.ts';

// The letter of an index change or a § 558 demand for its sheet in the preview dialog.

export const { GET, PUT } = letterTextEndpoints<{ id: string; changeId: string }>(
	'Zu dieser Mietänderung gibt es kein Schreiben.',
	(db, accountId, params) => rentLetter(db, accountId, params.id, params.changeId),
	(db, context, params, paragraphs) =>
		updateRentLetterText(db, context, params.id, params.changeId, paragraphs)
);
