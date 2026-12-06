import { settlementLetter, updateSettlementText } from '#lib/server/deposit-settlements.ts';
import { letterTextEndpoints } from '#lib/server/letter-endpoints.ts';

// The Kautionsabrechnung for its sheet in the preview dialog.

export const { GET, PUT } = letterTextEndpoints<{ id: string }>(
	'Zu diesem Mietvertrag gibt es keine Kautionsabrechnung.',
	(db, accountId, params) => settlementLetter(db, accountId, params.id),
	(db, context, params, paragraphs) => updateSettlementText(db, context, params.id, paragraphs)
);
