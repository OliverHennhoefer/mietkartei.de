import { letterTextEndpoints } from '#lib/server/letter-endpoints.ts';
import { reminderLetter, updateReminderText } from '#lib/server/reminders.ts';

// A Zahlungserinnerung or Mahnung for its sheet in the preview dialog.

export const { GET, PUT } = letterTextEndpoints<{ id: string; reminderId: string }>(
	'Dieses Schreiben gibt es nicht.',
	(db, accountId, params) => reminderLetter(db, accountId, params.id, params.reminderId),
	(db, context, params, paragraphs) =>
		updateReminderText(db, context, params.id, params.reminderId, paragraphs)
);
