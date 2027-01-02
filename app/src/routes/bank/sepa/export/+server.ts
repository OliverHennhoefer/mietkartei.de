import { error } from '@sveltejs/kit';
import { isIsoDate } from '#lib/dates.ts';
import { sepaSequenceTypes, type SepaSequenceType } from '#lib/domain/sepa-xml.ts';
import { parseCents } from '#lib/money.ts';
import {
	exportCreditTransferXml,
	exportDirectDebitXml,
	sepaXmlResponse
} from '#lib/server/bank/sepa.ts';
import { requireOwner } from '#lib/server/session.ts';
import type { RequestHandler } from './$types';

function amountCents(raw: FormDataEntryValue | null): number | null {
	const parsed = parseCents(String(raw ?? ''));
	return parsed !== undefined && Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

export const POST: RequestHandler = async ({ locals, request }) => {
	const user = requireOwner(locals);
	const form = await request.formData();
	const kind = String(form.get('kind') ?? '');
	const bankAccountId = String(form.get('bankAccountId') ?? '').trim();
	const executionDate = String(form.get('executionDate') ?? '').trim();
	const batchBooking = form.get('batchBooking') !== 'false';

	if (!bankAccountId) error(400, 'Bitte wähle eine Bankverbindung aus.');
	if (!isIsoDate(executionDate)) error(400, 'Bitte gib ein gültiges Ausführungsdatum an.');

	const selected = form.getAll('selected').map(String);
	if (selected.length === 0) error(400, 'Bitte wähle mindestens einen Eintrag aus.');

	if (kind === 'credit') {
		const items = selected.map((key) => {
			const creditorName = String(form.get(`name:${key}`) ?? '').trim();
			const creditorIban = String(form.get(`iban:${key}`) ?? '').trim();
			const creditorBic = String(form.get(`bic:${key}`) ?? '').trim() || null;
			const amount = amountCents(form.get(`amount:${key}`));
			const purpose = String(form.get(`purpose:${key}`) ?? '').trim();
			if (!creditorName) error(400, 'Bitte gib für jede ausgewählte Zeile einen Empfänger an.');
			if (!amount) error(400, `Ungültiger Betrag für „${creditorName}“.`);
			return {
				endToEndId: key.replace(/[^A-Za-z0-9-]/g, '-').slice(0, 35),
				creditorName,
				creditorIban,
				creditorBic,
				amountCents: amount,
				purpose
			};
		});
		const result = await exportCreditTransferXml(locals.db, user.accountId, {
			bankAccountId,
			executionDate,
			batchBooking,
			items
		});
		if (!result.ok) error(400, result.message);
		return sepaXmlResponse(result.xml, result.filename);
	}

	if (kind === 'debit') {
		const creditorId = String(form.get('creditorId') ?? '').trim();
		const rawSeq = String(form.get('sequenceType') ?? 'RCUR').toUpperCase();
		if (!sepaSequenceTypes.includes(rawSeq as SepaSequenceType)) {
			error(400, 'Bitte wähle eine gültige Sequenzart (RCUR, FRST, OOFF, FNAL).');
		}
		const sequenceType = rawSeq as SepaSequenceType;
		const items = selected.map((key) => {
			const debtorName = String(form.get(`name:${key}`) ?? '').trim();
			const debtorIban = String(form.get(`iban:${key}`) ?? '').trim();
			const debtorBic = String(form.get(`bic:${key}`) ?? '').trim() || null;
			const amount = amountCents(form.get(`amount:${key}`));
			const mandateId = String(form.get(`mandateId:${key}`) ?? '').trim();
			const mandateSignedDate = String(form.get(`mandateDate:${key}`) ?? '').trim();
			const purpose = String(form.get(`purpose:${key}`) ?? '').trim();
			if (!debtorName) error(400, 'Bitte gib für jeden Mietvertrag einen Zahlungspflichtigen an.');
			if (!amount) error(400, `Ungültiger Betrag für „${debtorName}“.`);
			if (!isIsoDate(mandateSignedDate)) {
				error(400, `Ungültiges Mandatsdatum für „${debtorName}“.`);
			}
			return {
				endToEndId: `MIETE-${key}`.replace(/[^A-Za-z0-9-]/g, '-').slice(0, 35),
				debtorName,
				debtorIban,
				debtorBic,
				amountCents: amount,
				mandateId,
				mandateSignedDate,
				purpose
			};
		});
		const result = await exportDirectDebitXml(locals.db, user.accountId, {
			bankAccountId,
			collectionDate: executionDate,
			creditorId,
			sequenceType,
			batchBooking,
			items
		});
		if (!result.ok) error(400, result.message);
		return sepaXmlResponse(result.xml, result.filename);
	}

	error(400, 'Unbekannte SEPA-Exportart.');
};
