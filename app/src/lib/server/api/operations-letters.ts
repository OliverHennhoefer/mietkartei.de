import {
	blocksOf,
	letterParagraphs,
	MAX_LETTER_PARAGRAPHS,
	MAX_PARAGRAPH_LENGTH,
	type Letter
} from '../../domain/letters';
import { sha256Hex } from '../../encoding';
import { getSettlement, settlementLetter, updateSettlementText } from '../deposit-settlements';
import { staleLetter } from '../lease-letter-text';
import { getLease } from '../leases';
import { listReminders, reminderLetter, updateReminderText } from '../reminders';
import { rentLetter, updateRentLetterText } from '../rent-adjustments';
import { listRentChanges } from '../rents';
import { ApiError } from './errors';
import { id, integer, oneOf, text } from './fields';
import { schema, type InputObject } from './input';
import type { ApiContext, Operation } from './operations';

/** Room for 30 × 4,000-character UTF-8 paragraphs plus JSON escaping and framing. */
const MAX_LETTER_BODY_BYTES = 512 * 1024;

// Only the stored letters of a lease. An unapproved index proposal, for example, has no letter.
const kinds = ['reminder', 'rent_change', 'deposit_settlement'] as const;
const path = '/leases/{id}/letters/{kind}/{letterId}';
const fields = {
	id: id('lease'),
	kind: oneOf(kinds, 'Kind from list_lease_letters.'),
	letterId: id('reminder, rent change or deposit settlement from list_lease_letters')
};
const key = (input: InputObject) => ({
	id: String(input.id),
	kind: input.kind as (typeof kinds)[number],
	letterId: String(input.letterId)
});

function missing(): never {
	throw new ApiError(404, 'not_found', 'Lease letter not found.');
}

function changed(): never {
	throw new ApiError(
		409,
		'letter_changed',
		'Read the current letter with get_lease_letter and review it before editing.'
	);
}

async function current({ db, caller }: ApiContext, input: InputObject) {
	const { accountId } = caller.user;
	const { id, kind, letterId } = key(input);
	const result =
		kind === 'reminder'
			? await reminderLetter(db, accountId, id, letterId)
			: kind === 'rent_change'
				? await rentLetter(db, accountId, id, letterId)
				: await settlementLetter(db, accountId, id, letterId);
	if (!result) missing();
	return result;
}

// The same text can occur on different letters. Also bind the preview to the addressee and
// the financial figures the user saw, including the payment destination on the PDF.
function version(input: InputObject, letter: Letter) {
	return sha256Hex(JSON.stringify([key(input), letter]));
}

export const letterOperations: Operation[] = [
	{
		name: 'list_lease_letters',
		description:
			'Lists saved letters of a lease (Mieterschreiben), newest first: Zahlungserinnerung or Mahnung, Mieterhöhung (Indexmiete, Vergleichsmiete) and Kautionsabrechnung. Use kind and letterId with get_lease_letter. Stored letters are not proof of delivery.',
		method: 'GET',
		path: '/leases/{id}/letters',
		scope: 'read',
		readOnly: true,
		input: schema({ id: fields.id }, ['id']),
		async run({ db, caller }, input) {
			const { accountId } = caller.user;
			const id = String(input.id);
			if (!(await getLease(db, accountId, id)))
				throw new ApiError(404, 'not_found', 'Lease not found.');
			const [reminders, changes, settlement] = await Promise.all([
				listReminders(db, accountId, id),
				listRentChanges(db, accountId, id),
				getSettlement(db, accountId, id)
			]);
			return [
				...reminders.map((row) => ({
					id,
					kind: 'reminder',
					letterId: row.id,
					createdAt: row.createdAt,
					date: row.date,
					level: row.level
				})),
				...changes
					.filter((row) => row.letterText && row.letterTable)
					.map((row) => ({
						id,
						kind: 'rent_change',
						letterId: row.id,
						createdAt: row.createdAt,
						deliveredOn: row.deliveredOn,
						validFrom: row.validFrom,
						reason: row.reason
					})),
				...(settlement
					? [
							{
								id,
								kind: 'deposit_settlement',
								letterId: settlement.id,
								createdAt: settlement.createdAt,
								date: settlement.date
							}
						]
					: [])
			].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
		}
	},
	{
		name: 'get_lease_letter',
		description:
			'Shows the current text, address, subject, fixed table and closing of a saved letter (Mahnung, Mieterhöhung, Kautionsabrechnung). The table follows tableAfterParagraph paragraphs. For very long letters, pass fromParagraph and maxParagraphs to read in pages; version is returned on the complete or final page for use with update_lease_letter. Save text before editing. The PDF is at pdfPath (REST only).',
		method: 'GET',
		path,
		scope: 'read',
		readOnly: true,
		input: schema(
			{
				...fields,
				fromParagraph: integer(
					'Optional 1-based first paragraph to return when paging a very long letter.',
					1,
					MAX_LETTER_PARAGRAPHS
				),
				maxParagraphs: integer(
					'Optional maximum number of paragraphs to return starting at fromParagraph.',
					1,
					MAX_LETTER_PARAGRAPHS
				)
			},
			Object.keys(fields)
		),
		async run(context, input) {
			const { letter } = await current(context, input);
			const { id, kind, letterId } = key(input);
			const blocks = blocksOf(letter);
			const paragraphs = letterParagraphs(letter);
			const sliced = input.fromParagraph !== undefined || input.maxParagraphs !== undefined;
			const start = Number(input.fromParagraph ?? 1) - 1;
			if (start >= paragraphs.length) {
				throw new ApiError(
					400,
					'invalid_input',
					`"fromParagraph" must be at most ${paragraphs.length}.`
				);
			}
			const end =
				input.maxParagraphs !== undefined
					? Math.min(paragraphs.length, start + Number(input.maxParagraphs))
					: paragraphs.length;
			const hasMore = end < paragraphs.length;
			return {
				id,
				kind,
				letterId,
				sender: letter.sender,
				recipient: letter.recipient,
				date: letter.date,
				subject: letter.subject,
				text: paragraphs.slice(start, end).join('\n\n'),
				...(sliced
					? {
							fromParagraph: start + 1,
							toParagraph: end,
							totalParagraphs: paragraphs.length,
							hasMore
						}
					: {}),
				table: blocks.find((block) => 'table' in block)?.table,
				tableAfterParagraph: blocks.findIndex((block) => 'table' in block),
				closing: letter.closing,
				pdfPath: `/api/v1/leases/${encodeURIComponent(id)}/letters/${kind}/${encodeURIComponent(letterId)}/pdf`,
				// Placed after text so chat truncation cannot expose version for an incomplete preview,
				// and omitted on intermediate sliced pages until the final page is reached.
				...(hasMore ? {} : { version: await version(input, letter) })
			};
		}
	},
	{
		name: 'update_lease_letter',
		description:
			'Replaces the full body of an existing lease letter (Mahnung, Mieterhöhung oder Kautionsabrechnung ändern). Read get_lease_letter first. The table, amounts, dates and addresses stay unchanged. Does not send or approve a letter. To restore earlier wording resubmit saved text with the latest version.',
		method: 'POST',
		path,
		scope: 'write',
		readOnly: false,
		destructive: true,
		maxBodyBytes: MAX_LETTER_BODY_BYTES,
		input: schema(
			{
				...fields,
				version: text(
					'Version from get_lease_letter. Read again and review any changes on a conflict.',
					64
				),
				text: text(
					'All paragraphs, separated by a blank line. At least two for a reminder or settlement, one for a rent change. Exclude the table and closing.',
					MAX_LETTER_PARAGRAPHS * (MAX_PARAGRAPH_LENGTH + 2)
				)
			},
			[...Object.keys(fields), 'version', 'text']
		),
		async run(context, input) {
			const { letter } = await current(context, input);
			if (input.version !== (await version(input, letter))) changed();
			const expectedText = letterParagraphs(letter).join('\n\n');
			const {
				db,
				caller: { user }
			} = context;
			const audit = { accountId: user.accountId, userId: user.id };
			const { id, kind, letterId } = key(input);
			const paragraphs = String(input.text)
				.replaceAll('\r', '')
				.split(/\n[ \t]*\n/);
			const result =
				kind === 'reminder'
					? await updateReminderText(db, audit, id, letterId, paragraphs, expectedText)
					: kind === 'rent_change'
						? await updateRentLetterText(db, audit, id, letterId, paragraphs, expectedText)
						: await updateSettlementText(db, audit, id, paragraphs, letterId, expectedText);
			if (!result) missing();
			if (result === staleLetter) changed();
			if (!result.ok) throw new ApiError(400, 'invalid_input', result.message);
			return { ok: true, id, kind, letterId };
		}
	},
	{
		name: 'download_lease_letter_pdf',
		description:
			'Downloads the current PDF of the saved letter identified by list_lease_letters (REST only).',
		method: 'GET',
		path: `${path}/pdf`,
		scope: 'read',
		readOnly: true,
		restOnly: true,
		input: schema(fields, Object.keys(fields)),
		async run(context, input) {
			const { letter, filename } = await current(context, input);
			const { pdfResponse, renderLetter } = await import('../pdf');
			return pdfResponse(await renderLetter(letter), filename);
		}
	}
];
