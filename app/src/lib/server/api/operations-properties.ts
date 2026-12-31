import {
	MAX_BODY,
	MAX_LETTERS,
	MAX_SUBJECT,
	mergeLetter,
	placeholders
} from '../../domain/correspondence';
import { parseLoan } from '../../forms/loans';
import {
	deleteTemplate,
	fileLetters,
	letterAudience,
	letterHistory,
	letterZip,
	listTemplates,
	saveTemplate
} from '../correspondence';
import { changeLoan, createLoan, listLoans, loanOverview, type LoanMutationResult } from '../loans';
import { getProperty } from '../properties';
import { ApiError } from './errors';
import { date, flag, id, integer, MAX_CENTS, number, text } from './fields';
import { schema, type InputObject } from './input';
import type { ApiContext, Operation } from './operations';
import { centsText } from './page-operation';

function missing(what: string): never {
	throw new ApiError(404, 'not_found', what + ' not found.');
}
function invalid(message: string): never {
	throw new ApiError(400, 'invalid_input', message);
}
async function property({ db, caller: { user } }: ApiContext, input: InputObject) {
	const propertyId = String(input.id);
	if (!(await getProperty(db, user.accountId, propertyId))) missing('Property');
	return {
		db,
		propertyId,
		accountId: user.accountId,
		audit: { accountId: user.accountId, userId: user.id }
	};
}

const propertyFields = { id: id('property') };
const loanKey = { ...propertyFields, loanId: id('loan at this property') };
const plan = {
	bank: text('Bank or lender.', 120),
	principal: integer('Principal in euro cents.', 1, MAX_CENTS),
	payment: integer('Monthly instalment in euro cents, including interest.', 1, MAX_CENTS),
	annualRate: number('Annual rate in percent, e.g. 3.5 for 3.5%.', 0, 100),
	disbursementDate: date('Date of disbursement.'),
	fixedUntilDate: date('Last day of the fixed rate period.'),
	leadMonths: integer('Months of notice for the refinancing reminder.', 1, 36)
};
const optional = {
	replacesLoanId: id('previous loan of this property for refinancing'),
	settledDate: date('Early settlement date.')
};

function accepted(result: LoanMutationResult) {
	if (result.ok) return result;
	if (result.reason === 'missing') missing('Loan');
	invalid(result.field + ': ' + result.message);
}

async function saveLoan(context: ApiContext, input: InputObject) {
	const { db, propertyId, accountId, audit } = await property(context, input);
	const existing = input.loanId
		? (await listLoans(db, accountId, propertyId)).find((row) => row.id === input.loanId)
		: undefined;
	if (input.loanId && !existing) missing('Loan');
	if (
		(input.clearPredecessor && input.replacesLoanId) ||
		(input.clearSettlement && input.settledDate)
	)
		invalid('Cannot clear and set a loan link or settlement date together.');
	const form = new FormData();
	const values: Record<string, unknown> = { ...existing, ...input };
	if (input.clearPredecessor) delete values.replacesLoanId;
	if (input.clearSettlement) delete values.settledDate;
	for (const name of Object.keys({ ...plan, ...optional })) {
		const value = values[name];
		if (value != null)
			form.set(
				name,
				name === 'principal' || name === 'payment' ? centsText(Number(value)) : String(value)
			);
	}
	const parsed = parseLoan(form);
	if (!parsed.ok) invalid(Object.values(parsed.errors).join(' '));
	const result = existing
		? await changeLoan(db, audit, propertyId, existing.id, parsed.data)
		: await createLoan(db, audit, propertyId, parsed.data);
	return accepted(result);
}

const draftFields = {
	subject: text(
		'One-line subject. Placeholders: ' +
			placeholders.map((field) => '{{' + field + '}}').join(', ') +
			'.',
		MAX_SUBJECT
	),
	body: text(
		'Plain text with the same placeholders. Separate paragraphs with blank lines. Closing is automatic.',
		MAX_BODY
	)
};
const draft = (input: InputObject) => ({
	subject: String(input.subject),
	body: String(input.body).replaceAll('\r', '')
});
const previewInput = schema(
	{ ...propertyFields, ...draftFields, leaseId: id('lease from get_letter_audience') },
	['id', 'leaseId', 'subject', 'body']
);
async function preview(context: ApiContext, input: InputObject) {
	const { db, propertyId, accountId } = await property(context, input);
	const audience = await letterAudience(db, accountId, propertyId);
	const recipient = audience.recipients.find((row) => row.leaseId === input.leaseId);
	if (!recipient) missing('Recipient');
	const result = mergeLetter(draft(input), audience.sender, recipient);
	if (!result.ok) invalid(result.message);
	return {
		letter: result.letter,
		leaseId: recipient.leaseId,
		version: recipient.version,
		complete: audience.complete
	};
}

export const propertyOperations: Operation[] = [
	{
		name: 'list_loans',
		description:
			'Financing (Finanzierung, Darlehen) for one property. Lists loan plans with current balances, totals, refinancing chains (Anschlussfinanzierung) and balances at the end of the fixed rate. Amounts in euro cents, annualRate in percent.',
		method: 'GET',
		path: '/properties/{id}/loans',
		scope: 'read',
		readOnly: true,
		input: schema(propertyFields, ['id']),
		async run(context, input) {
			const { db, propertyId, accountId } = await property(context, input);
			return loanOverview(db, accountId, propertyId);
		}
	},
	{
		name: 'get_loan',
		description:
			'Returns one loan plan (Darlehen) with the current balance, refinancing links and status. Amounts in euro cents, annualRate in percent.',
		method: 'GET',
		path: '/properties/{id}/loans/{loanId}',
		scope: 'read',
		readOnly: true,
		input: schema(loanKey, ['id', 'loanId']),
		async run(context, input) {
			const { db, propertyId, accountId } = await property(context, input);
			const overview = await loanOverview(db, accountId, propertyId);
			return overview.loans.find((row) => row.id === input.loanId) ?? missing('Loan');
		}
	},
	{
		name: 'create_loan',
		description:
			'Creates a fixed-rate loan plan (Darlehen) or refinancing via replacesLoanId. Does not book payments or tax interest. Returns the new loan id.',
		method: 'POST',
		path: '/properties/{id}/loans',
		scope: 'write',
		readOnly: false,
		input: schema({ ...propertyFields, ...plan, ...optional }, ['id', ...Object.keys(plan)]),
		run: saveLoan
	},
	{
		name: 'update_loan',
		description:
			'Changes a loan plan. Omitted fields keep their values. Clear a previous loan link or early settlement date explicitly.',
		method: 'POST',
		path: '/properties/{id}/loans/{loanId}',
		scope: 'write',
		readOnly: false,
		destructive: true,
		input: schema(
			{
				...loanKey,
				...plan,
				...optional,
				clearPredecessor: flag('Remove the link to the earlier loan.'),
				clearSettlement: flag('Remove the early settlement date.')
			},
			['id', 'loanId']
		),
		run: saveLoan
	},
	{
		name: 'delete_loan',
		description:
			'Deletes a loan plan and reconnects its refinancing chain. Booked payments and tax interest remain.',
		method: 'POST',
		path: '/properties/{id}/loans/{loanId}/delete',
		scope: 'write',
		readOnly: false,
		destructive: true,
		input: schema(loanKey, ['id', 'loanId']),
		async run(context, input) {
			const { db, propertyId, audit } = await property(context, input);
			return accepted(await changeLoan(db, audit, propertyId, String(input.loanId), null));
		}
	},
	{
		name: 'list_letter_templates',
		description:
			'Lists saved letter templates (Briefvorlagen) available to all properties of this account and the supported merge fields.',
		method: 'GET',
		path: '/properties/{id}/letter-templates',
		scope: 'read',
		readOnly: true,
		input: schema(propertyFields, ['id']),
		async run(context, input) {
			const { db, accountId } = await property(context, input);
			return { templates: await listTemplates(db, accountId), placeholders };
		}
	},
	{
		name: 'save_letter_template',
		description:
			'Creates or replaces an account-wide letter template (Briefvorlage) with name, subject and body. Pass templateId only to replace. Does not file or send any letters.',
		method: 'POST',
		path: '/properties/{id}/letter-templates',
		scope: 'write',
		readOnly: false,
		destructive: true,
		input: schema(
			{
				...propertyFields,
				...draftFields,
				templateId: id('existing template'),
				name: text('Template name.', 80)
			},
			['id', 'name', 'subject', 'body']
		),
		async run(context, input) {
			const { db, audit } = await property(context, input);
			const result = await saveTemplate(
				db,
				audit,
				String(input.templateId ?? ''),
				String(input.name),
				draft(input)
			);
			if (!result.ok) invalid(result.message);
			return result;
		}
	},
	{
		name: 'delete_letter_template',
		description:
			'Deletes an account-wide letter template (Briefvorlage). Previously filed PDFs remain.',
		method: 'POST',
		path: '/properties/{id}/letter-templates/{templateId}/delete',
		scope: 'write',
		readOnly: false,
		destructive: true,
		input: schema({ ...propertyFields, templateId: id('template') }, ['id', 'templateId']),
		async run(context, input) {
			const { db, audit } = await property(context, input);
			if (!(await deleteTemplate(db, audit, String(input.templateId)))) missing('Template');
			return { ok: true };
		}
	},
	{
		name: 'get_letter_audience',
		description:
			'Lists eligible current lease recipients (Empfänger eines Serienbriefs), sender address and placeholder values of this property. Review with preview_property_letter before filing.',
		method: 'GET',
		path: '/properties/{id}/letter-recipients',
		scope: 'read',
		readOnly: true,
		input: schema(propertyFields, ['id']),
		async run(context, input) {
			const { db, propertyId, accountId } = await property(context, input);
			return letterAudience(db, accountId, propertyId);
		}
	},
	{
		name: 'preview_property_letter',
		description:
			'Shows a personalised letter (Serienbrief) for one eligible lease. Complete indicates a complete sender address. Review each recipient before filing. No document saved or sent.',
		method: 'POST',
		path: '/properties/{id}/letters/preview',
		scope: 'read',
		readOnly: true,
		input: previewInput,
		run: preview
	},
	{
		name: 'render_property_letter_pdf',
		description:
			'Renders a PDF preview with a complete sender address (REST only). Does not save, send or share.',
		method: 'POST',
		path: '/properties/{id}/letters/preview/pdf',
		scope: 'read',
		readOnly: true,
		restOnly: true,
		input: previewInput,
		async run(context, input) {
			const { letter, complete } = await preview(context, input);
			if (!complete) invalid('Complete the sender address in the profile before rendering a PDF.');
			const { renderLetter, pdfResponse } = await import('../pdf');
			return pdfResponse(await renderLetter(letter), 'Brief.pdf');
		}
	},
	{
		name: 'file_property_letters',
		description:
			'Files one PDF per selected lease (Serienbriefe) in documents. Does not send or share them with tenants. Review preview_property_letter and use its leaseId and version. Returns the batch id. Repeating creates another batch.',
		method: 'POST',
		path: '/properties/{id}/letters',
		scope: 'write',
		readOnly: false,
		input: schema(
			{
				...propertyFields,
				...draftFields,
				recipients: {
					type: 'array',
					minItems: 1,
					maxItems: MAX_LETTERS,
					description: 'Selected recipients from preview_property_letter.',
					items: schema({ leaseId: id('lease'), version: text('Recipient version.', 64) }, [
						'leaseId',
						'version'
					])
				}
			},
			['id', 'subject', 'body', 'recipients']
		),
		async run(context, input) {
			const { db, propertyId, audit } = await property(context, input);
			const result = await fileLetters(
				db,
				audit,
				propertyId,
				draft(input),
				(input.recipients as InputObject[]).map((row) => ({
					leaseId: String(row.leaseId),
					version: String(row.version)
				}))
			);
			if (!result.ok) invalid(result.message);
			return result;
		}
	},
	{
		name: 'list_letter_batches',
		description:
			'Lists filed letter batches (Briefserien) at one property, newest first. Download an individual document with GET /api/v1/documents/{id}/file, a batch with GET /api/v1/properties/{id}/letters/{batchId}/zip.',
		method: 'GET',
		path: '/properties/{id}/letters',
		scope: 'read',
		readOnly: true,
		input: schema(propertyFields, ['id']),
		async run(context, input) {
			const { db, propertyId, accountId } = await property(context, input);
			return letterHistory(db, accountId, propertyId);
		}
	},
	{
		name: 'download_letter_batch',
		description: 'Downloads all the filed letters of a batch as a ZIP file (REST only).',
		method: 'GET',
		path: '/properties/{id}/letters/{batchId}/zip',
		scope: 'read',
		readOnly: true,
		restOnly: true,
		input: schema({ ...propertyFields, batchId: id('batch from list_letter_batches') }, [
			'id',
			'batchId'
		]),
		async run(context, input) {
			const { db, propertyId, accountId } = await property(context, input);
			const body = await letterZip(db, accountId, propertyId, String(input.batchId));
			if (!body) missing('Letter batch');
			return new Response(body, {
				headers: {
					'Content-Type': 'application/zip',
					'Content-Disposition': 'attachment; filename="Serienbrief.zip"',
					'Cache-Control': 'private, no-store',
					'X-Content-Type-Options': 'nosniff'
				}
			});
		}
	}
];
