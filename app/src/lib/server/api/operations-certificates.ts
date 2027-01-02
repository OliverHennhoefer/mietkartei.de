import { today } from '../../dates';
import {
	certificateKinds,
	wohnungsgeberModes,
	type CertificateKind,
	type WohnungsgeberMode
} from '../../domain/certificates';
import { buildLeaseCertificate } from '../certificates';
import { pdfResponse, renderLetter } from '../pdf';
import { ApiError } from './errors';
import { date, flag, id, oneOf, text } from './fields';
import { schema, type InputObject } from './input';
import type { Operation } from './operations';

const route = '/leases/{id}/certificates/{kind}';
const fields = {
	id: id('lease from list_leases'),
	kind: oneOf(
		certificateKinds,
		'Certificate kind: wohnungsgeber (residential only; § 19 BMG on Einzug or voluntary Auszugsbestätigung), mietschuldenfreiheit (computed strictly up to asOf from rent ledger), or kuendigung (requires endDate).'
	),
	mode: oneOf(
		wohnungsgeberModes,
		'For wohnungsgeber only: einzug (default, § 19 BMG) or auszug (voluntary Auszugsbestätigung).'
	),
	moveDate: date(
		'For wohnungsgeber only: optional override for the actual move-in or move-out date.'
	),
	owner: flag('For wohnungsgeber only: whether Wohnungsgeber is the owner (default true).'),
	ownerInfo: text('For wohnungsgeber only: owner name and address when owner is false.', 300),
	occupants: text(
		'For wohnungsgeber only: additional moving-in or moving-out household members (comma or newline separated).',
		500
	),
	asOf: date(
		'For mietschuldenfreiheit only: cut-off date for ledger check (default today; must not be in the future).'
	)
};
const required = ['id', 'kind'];

function optionsOf(input: InputObject) {
	const asOf = input.asOf as string | undefined;
	if (input.kind === 'mietschuldenfreiheit' && asOf && asOf > today()) {
		throw new ApiError(400, 'invalid_input', 'Der Stichtag darf nicht in der Zukunft liegen.');
	}
	return {
		mode: input.mode as WohnungsgeberMode | undefined,
		moveDate: input.moveDate as string | undefined,
		owner: input.owner === undefined ? undefined : Boolean(input.owner),
		ownerInfo: input.ownerInfo as string | undefined,
		occupants: input.occupants as string | undefined,
		asOf
	};
}

function certificateNotFound(kind: CertificateKind): never {
	const message =
		kind === 'kuendigung'
			? 'Mietvertrag nicht gefunden oder ohne eingetragenes Vertragsende.'
			: kind === 'wohnungsgeber'
				? 'Mietvertrag nicht gefunden oder kein Wohnraummietverhältnis.'
				: 'Diesen Mietvertrag gibt es nicht.';
	throw new ApiError(404, 'not_found', message);
}

export const certificateOperations: Operation[] = [
	{
		name: 'get_lease_certificate',
		description:
			'Returns a pre-filled German landlord certificate preview for a lease: Wohnungsgeberbestätigung (§ 19 BMG, Einzug) or voluntary Auszugsbestätigung for residential leases, Mietschuldenfreiheitsbescheinigung (computed strictly up to asOf from the rent ledger, warning and refusing to certify debt-freedom for upcoming leases, arrears, or instalment reviews), or Kündigungsbestätigung / Vertragsende (requires an endDate). Includes pdfPath for downloading the DIN 5008 PDF via REST.',
		method: 'GET',
		path: route,
		scope: 'read',
		readOnly: true,
		input: schema(fields, required),
		async run({ db, caller }, input) {
			const kind = input.kind as CertificateKind;
			const certificate = await buildLeaseCertificate(
				db,
				caller.user.accountId,
				String(input.id),
				kind,
				optionsOf(input)
			);
			if (!certificate) certificateNotFound(kind);
			return {
				leaseId: certificate.leaseId,
				kind: certificate.kind,
				title: certificate.title,
				...(certificate.mode ? { mode: certificate.mode } : {}),
				issueDate: certificate.issueDate,
				asOf: certificate.asOf,
				...(certificate.debtFree !== undefined ? { debtFree: certificate.debtFree } : {}),
				...(certificate.blocked !== undefined ? { blocked: certificate.blocked } : {}),
				...(certificate.ledger ? { ledger: certificate.ledger } : {}),
				warnings: certificate.warnings,
				subject: certificate.letter.subject,
				text: certificate.text,
				filename: certificate.filename,
				pdfPath: certificate.pdfPath
			};
		}
	},
	{
		name: 'download_lease_certificate_pdf',
		description: 'Downloads a German landlord certificate as a DIN 5008 PDF. REST only.',
		method: 'GET',
		path: `${route}/pdf`,
		scope: 'read',
		readOnly: true,
		restOnly: true,
		input: schema(fields, required),
		async run({ db, caller }, input) {
			const kind = input.kind as CertificateKind;
			const certificate = await buildLeaseCertificate(
				db,
				caller.user.accountId,
				String(input.id),
				kind,
				optionsOf(input)
			);
			if (!certificate) certificateNotFound(kind);
			return pdfResponse(await renderLetter(certificate.letter), certificate.filename);
		}
	}
];
