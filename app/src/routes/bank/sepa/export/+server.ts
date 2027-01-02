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

function formText(form: FormData, key: string, fallback = ''): string {
	return String(form.get(key) ?? fallback).trim();
}

function amountCents(raw: string): number | null {
	const parsed = parseCents(raw);
	return parsed !== undefined && Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

export const POST: RequestHandler = async ({ locals, request }) => {
	const user = requireOwner(locals);
	const form = await request.formData();
	const kind = formText(form, 'kind');
	const bankAccountId = formText(form, 'bankAccountId');
	const executionDate = formText(form, 'executionDate');
	const batchBooking = form.get('batchBooking') !== 'false';

	if (!bankAccountId) error(400, 'Bitte wähle eine Bankverbindung aus.');
	if (!isIsoDate(executionDate)) error(400, 'Bitte gib ein gültiges Ausführungsdatum an.');

	const selected = form.getAll('selected').map(String);
	if (selected.length === 0) error(400, 'Bitte wähle mindestens einen Eintrag aus.');

	if (kind === 'credit') {
		const items = selected.map((key) => {
			const creditorName = formText(form, `name:${key}`);
			const creditorIban = formText(form, `iban:${key}`);
			const creditorBic = formText(form, `bic:${key}`) || null;
			const amount = amountCents(formText(form, `amount:${key}`));
			const purpose = formText(form, `purpose:${key}`);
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
		const creditorId = formText(form, 'creditorId');
		const rawSeq = formText(form, 'sequenceType', 'RCUR').toUpperCase();
		if (!sepaSequenceTypes.includes(rawSeq as SepaSequenceType)) {
			error(400, 'Bitte wähle eine gültige Sequenzart (RCUR, FRST, OOFF, FNAL).');
		}
		const sequenceType = rawSeq as SepaSequenceType;
		const items = selected.map((key) => {
			const debtorName = formText(form, `name:${key}`);
			const debtorIban = formText(form, `iban:${key}`);
			const debtorBic = formText(form, `bic:${key}`) || null;
			const amount = amountCents(formText(form, `amount:${key}`));
			const mandateId = formText(form, `mandateId:${key}`);
			const mandateSignedDate = formText(form, `mandateDate:${key}`);
			const purpose = formText(form, `purpose:${key}`);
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
