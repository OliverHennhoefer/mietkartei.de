import {
	certificateKinds,
	wohnungsgeberModes,
	type CertificateKind,
	type WohnungsgeberMode
} from '../../domain/certificates';
import { buildLeaseCertificate } from '../certificates';
import { pdfResponse, renderLetter } from '../pdf';
import { ApiError } from './errors';
import { date, flag, id, oneOf } from './fields';
import { schema, type InputObject } from './input';
import type { Operation } from './operations';

const route = '/leases/{id}/certificates/{kind}';
const fields = {
	id: id('lease from list_leases'),
	kind: oneOf(
		certificateKinds,
		'Certificate kind: wohnungsgeber (§ 19 BMG), mietschuldenfreiheit (computed from rent ledger), or kuendigung (requires endDate).'
	),
	mode: oneOf(wohnungsgeberModes, 'For wohnungsgeber only: einzug (default) or auszug.'),
	owner: flag('For wohnungsgeber only: whether Wohnungsgeber is the owner (default true).'),
	asOf: date('For mietschuldenfreiheit only: cut-off date for ledger check (default today).')
};
const required = ['id', 'kind'];

function optionsOf(input: InputObject) {
	return {
		mode: input.mode as WohnungsgeberMode | undefined,
		owner: input.owner === undefined ? undefined : Boolean(input.owner),
		asOf: input.asOf as string | undefined
	};
}

export const certificateOperations: Operation[] = [
	{
		name: 'get_lease_certificate',
		description:
			'Returns a pre-filled German landlord certificate preview for a lease: Wohnungsgeberbestätigung (§ 19 BMG), Mietschuldenfreiheitsbescheinigung (auto-computed from the rent ledger, warning and refusing to certify debt-freedom when arrears or provisional instalment reviews exist), or Kündigungsbestätigung (requires an endDate). Includes pdfPath for downloading the DIN 5008 PDF via REST.',
		method: 'GET',
		path: route,
		scope: 'read',
		readOnly: true,
		input: schema(fields, required),
		async run({ db, caller }, input) {
			const certificate = await buildLeaseCertificate(
				db,
				caller.user.accountId,
				String(input.id),
				input.kind as CertificateKind,
				optionsOf(input)
			);
			if (!certificate) {
				throw new ApiError(
					404,
					'not_found',
					input.kind === 'kuendigung'
						? 'Mietvertrag nicht gefunden oder ohne eingetragenes Vertragsende.'
						: 'Diesen Mietvertrag gibt es nicht.'
				);
			}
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
			const certificate = await buildLeaseCertificate(
				db,
				caller.user.accountId,
				String(input.id),
				input.kind as CertificateKind,
				optionsOf(input)
			);
			if (!certificate) {
				throw new ApiError(
					404,
					'not_found',
					input.kind === 'kuendigung'
						? 'Mietvertrag nicht gefunden oder ohne eingetragenes Vertragsende.'
						: 'Diesen Mietvertrag gibt es nicht.'
				);
			}
			return pdfResponse(await renderLetter(certificate.letter), certificate.filename);
		}
	}
];
