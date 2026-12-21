import { appointmentNoticeLetter, updateAppointmentNoticeText } from '#lib/server/appointments.ts';
import { letterTextEndpoints } from '#lib/server/letter-endpoints.ts';

// The editable Aushang / Brief of a Terminvergabe for its sheet in the PreviewLink dialog.

export const { GET, PUT } = letterTextEndpoints<{ id: string }>(
	'Diese Terminvergabe gibt es nicht.',
	(db, accountId, params, url) => appointmentNoticeLetter(db, accountId, params.id, url.origin),
	(db, context, params, paragraphs) =>
		updateAppointmentNoticeText(db, context, params.id, paragraphs)
);
