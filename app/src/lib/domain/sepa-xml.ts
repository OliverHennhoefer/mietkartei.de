import { addDays, isIsoDate, weekday, type IsoDate } from '../dates';
import { normalizeIban } from './bank-matching';

// Pure ISO 20022 SEPA XML generators (dual-runtime safe, no Node APIs):
// - pain.001.001.09 (SEPA Credit Transfer / Überweisung)
// - pain.008.001.08 (SEPA Direct Debit CORE / Basis-Lastschrift)
// Amounts are strictly integer euro cents to prevent floating-point rounding errors.

export const PAIN_001_NAMESPACE = 'urn:iso:std:iso:20022:tech:xsd:pain.001.001.09';
export const PAIN_008_NAMESPACE = 'urn:iso:std:iso:20022:tech:xsd:pain.008.001.08';

export type SepaSequenceType = 'FRST' | 'RCUR' | 'OOFF' | 'FNAL';
export const sepaSequenceTypes = ['RCUR', 'FRST', 'OOFF', 'FNAL'] as const;

const FIXED_TARGET2_HOLIDAYS = new Set(['01-01', '05-01', '12-25', '12-26']);

/** True on Monday–Friday excluding fixed TARGET2 closing days (01-01, 05-01, 12-25, 12-26). */
export function isTarget2BusinessDay(date: IsoDate): boolean {
	const day = weekday(date);
	if (day === 0 || day === 6) return false;
	return !FIXED_TARGET2_HOLIDAYS.has(date.slice(5));
}

/** Advances `start` by `days` TARGET2 business days (at least 1). */
export function addTarget2BusinessDays(start: IsoDate, days: number): IsoDate {
	let current = start;
	let remaining = Math.max(1, days);
	while (remaining > 0) {
		current = addDays(current, 1);
		if (isTarget2BusinessDay(current)) remaining--;
	}
	return current;
}

export type SepaPartyAccount = {
	name: string;
	iban: string;
	bic?: string | null;
};

export type SepaCreditTransferItem = {
	/** Unique end-to-end identifier (max 35 SEPA-safe chars). */
	endToEndId?: string;
	creditorName: string;
	creditorIban: string;
	creditorBic?: string | null;
	/** Positive amount in integer euro cents. */
	amountCents: number;
	/** Remittance information / Verwendungszweck (max 140 chars). */
	purpose: string;
};

export type SepaCreditTransferInput = {
	messageId: string;
	/** ISO timestamp `YYYY-MM-DDTHH:mm:ss` (or Date). */
	createdAt?: string | Date;
	requestedExecutionDate: IsoDate;
	debtor: SepaPartyAccount;
	batchBooking?: boolean;
	transfers: readonly SepaCreditTransferItem[];
};

export type SepaDirectDebitItem = {
	endToEndId?: string;
	debtorName: string;
	debtorIban: string;
	debtorBic?: string | null;
	/** Positive amount in integer euro cents. */
	amountCents: number;
	mandateId: string;
	mandateSignedDate: IsoDate;
	purpose: string;
};

export type SepaDirectDebitInput = {
	messageId: string;
	createdAt?: string | Date;
	requestedCollectionDate: IsoDate;
	creditor: SepaPartyAccount;
	/** SEPA Gläubiger-Identifikationsnummer (e.g. DE98ZZZ09999999999). */
	creditorId: string;
	sequenceType: SepaSequenceType;
	batchBooking?: boolean;
	debits: readonly SepaDirectDebitItem[];
};

const IBAN_PATTERN = /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/;
const BIC_PATTERN = /^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/;
/** ISO 20022 SEPA Creditor Identifier (e.g. DE98ZZZ09999999999): country, check digits, 3-char business code, 1–28 national chars. */
const CREDITOR_ID_PATTERN = /^[A-Z]{2}\d{2}[A-Z0-9]{3}[A-Z0-9]{1,28}$/;

/** Maximum single SEPA transaction amount accepted by EPC rulebooks: 999,999,999.99 EUR. */
const MAX_SEPA_AMOUNT_CENTS = 99_999_999_999;

const TRANSLITERATIONS: Record<string, string> = {
	ä: 'ae',
	ö: 'oe',
	ü: 'ue',
	Ä: 'Ae',
	Ö: 'Oe',
	Ü: 'Ue',
	ß: 'ss',
	ẞ: 'SS',
	é: 'e',
	è: 'e',
	ê: 'e',
	ë: 'e',
	É: 'E',
	È: 'E',
	Ê: 'E',
	Ë: 'E',
	á: 'a',
	à: 'a',
	â: 'a',
	ã: 'a',
	å: 'a',
	Á: 'A',
	À: 'A',
	Â: 'A',
	Ã: 'A',
	Å: 'A',
	ó: 'o',
	ò: 'o',
	ô: 'o',
	õ: 'o',
	ø: 'o',
	Ó: 'O',
	Ò: 'O',
	Ô: 'O',
	Õ: 'O',
	Ø: 'O',
	ú: 'u',
	ù: 'u',
	û: 'u',
	Ú: 'U',
	Ù: 'U',
	Û: 'U',
	í: 'i',
	ì: 'i',
	î: 'i',
	ï: 'i',
	Í: 'I',
	Ì: 'I',
	Î: 'I',
	Ï: 'I',
	ç: 'c',
	Ç: 'C',
	ñ: 'n',
	Ñ: 'N',
	ý: 'y',
	ÿ: 'y',
	Ý: 'Y',
	æ: 'ae',
	Æ: 'AE',
	œ: 'oe',
	Œ: 'OE',
	'€': 'EUR',
	'–': '-',
	'—': '-',
	'·': '.'
};

function mod97(rearranged: string): number {
	let remainder = 0;
	for (const char of rearranged) {
		const code = char.charCodeAt(0);
		const digits = code >= 65 && code <= 90 ? String(code - 55) : char;
		for (const digit of digits) {
			remainder = (remainder * 10 + Number(digit)) % 97;
		}
	}
	return remainder;
}

/** Validates an IBAN with ISO 13616 / mod-97 checksum. */
export function isValidSepaIban(raw: string | null | undefined): boolean {
	const iban = normalizeIban(raw);
	if (!iban || !IBAN_PATTERN.test(iban)) return false;
	return mod97(iban.slice(4) + iban.slice(0, 4)) === 1;
}

/** Validates an optional 8- or 11-character BIC/SWIFT code. */
export function isValidSepaBic(raw: string | null | undefined): boolean {
	const bic = (raw ?? '').replace(/\s+/g, '').toUpperCase();
	if (!bic) return true;
	return BIC_PATTERN.test(bic);
}

/** Validates a SEPA Creditor Identifier (Gläubiger-ID) including 18-char DE length and ISO 7064 mod-97 checksum. */
export function isValidCreditorId(raw: string | null | undefined): boolean {
	const value = (raw ?? '').replace(/\s+/g, '').toUpperCase();
	if (!CREDITOR_ID_PATTERN.test(value)) return false;
	if (value.startsWith('DE') && value.length !== 18) return false;
	const withoutBusinessCode = value.slice(0, 4) + value.slice(7);
	return mod97(withoutBusinessCode.slice(4) + withoutBusinessCode.slice(0, 4)) === 1;
}

/**
 * Transliterates German umlauts and common accented characters and restricts text to the
 * ISO 20022 SEPA-safe character set `[A-Za-z0-9/?:().,'+ -]`, collapsed and truncated to `maxLen`.
 */
export function sepaText(input: string, maxLen: number): string {
	const mapped = Array.from(input, (char) => TRANSLITERATIONS[char] ?? char).join('');
	const safe = mapped
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.replace(/[^A-Za-z0-9/?:().,'+ -]/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	return safe.slice(0, maxLen).trim();
}

/** Sanitizes an XML identifier (MsgId, PmtInfId, EndToEndId, MndtId) to max 35 SEPA-safe chars. */
export function sepaId(input: string, fallback: string, maxLen = 35): string {
	const cleaned = sepaText(input, maxLen).replace(/\s+/g, '-');
	return (cleaned || fallback).slice(0, maxLen);
}

/** Escapes XML special characters in element text content. */
export function escapeXml(value: string): string {
	return value
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;')
		.replaceAll("'", '&apos;');
}

/** Formats integer euro cents as exact ISO 20022 decimal (`12345` -> `"123.45"`). */
export function formatSepaAmount(cents: number): string {
	if (!Number.isInteger(cents) || cents <= 0 || cents > MAX_SEPA_AMOUNT_CENTS) {
		throw new Error(`Invalid SEPA amount in cents: ${cents}`);
	}
	return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
}

/** Formats total integer euro cents as ISO 20022 CtrlSum (sumCents already validates every item). */
function formatControlSum(cents: number): string {
	return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
}

function formatCreationDateTime(value: string | Date | undefined): string {
	if (typeof value === 'string') {
		if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(value)) return value.slice(0, 19);
		throw new Error(`Invalid SEPA creation timestamp: ${value}`);
	}
	const date = value ?? new Date();
	return date.toISOString().slice(0, 19);
}

function requiredIban(raw: string, label: string): string {
	const iban = normalizeIban(raw);
	if (!iban || !isValidSepaIban(iban)) {
		throw new Error(`Invalid IBAN for ${label}.`);
	}
	return iban;
}

function optionalBic(raw: string | null | undefined, label: string): string | null {
	const bic = (raw ?? '').replace(/\s+/g, '').toUpperCase();
	if (!bic) return null;
	if (!BIC_PATTERN.test(bic)) {
		throw new Error(`Invalid BIC for ${label}.`);
	}
	return bic;
}

function requiredName(raw: string, label: string): string {
	const name = sepaText(raw, 70);
	if (!name) throw new Error(`Missing name for ${label}.`);
	return name;
}

function requiredDate(raw: IsoDate, label: string): IsoDate {
	if (!isIsoDate(raw)) throw new Error(`Invalid ISO date for ${label}: ${raw}`);
	return raw;
}

function agentXml(indent: string, tag: 'DbtrAgt' | 'CdtrAgt', bic: string | null): string[] {
	if (bic) {
		return [
			`${indent}<${tag}>`,
			`${indent}\t<FinInstnId>`,
			`${indent}\t\t<BICFI>${escapeXml(bic)}</BICFI>`,
			`${indent}\t</FinInstnId>`,
			`${indent}</${tag}>`
		];
	}
	return [
		`${indent}<${tag}>`,
		`${indent}\t<FinInstnId>`,
		`${indent}\t\t<Othr>`,
		`${indent}\t\t\t<Id>NOTPROVIDED</Id>`,
		`${indent}\t\t</Othr>`,
		`${indent}\t</FinInstnId>`,
		`${indent}</${tag}>`
	];
}

function sumCents(items: readonly { amountCents: number }[]): number {
	let total = 0;
	for (const item of items) {
		formatSepaAmount(item.amountCents);
		total += item.amountCents;
	}
	return total;
}

/**
 * Generates a strictly validated ISO 20022 `pain.001.001.09` SEPA Credit Transfer (Überweisung) XML.
 */
export function buildSepaCreditTransferXml(input: SepaCreditTransferInput): string {
	if (input.transfers.length === 0) {
		throw new Error('At least one credit transfer is required.');
	}
	const messageId = sepaId(input.messageId, 'MIETKARTEI-CT');
	const createdAt = formatCreationDateTime(input.createdAt);
	const executionDate = requiredDate(input.requestedExecutionDate, 'requestedExecutionDate');
	const debtorName = requiredName(input.debtor.name, 'debtor');
	const debtorIban = requiredIban(input.debtor.iban, 'debtor');
	const debtorBic = optionalBic(input.debtor.bic, 'debtor');
	const totalCents = sumCents(input.transfers);
	const ctrlSum = formatControlSum(totalCents);
	const count = String(input.transfers.length);
	const batchBooking = input.batchBooking === false ? 'false' : 'true';
	const pmtInfId = sepaId(`${messageId}-P1`, 'PMTINF-1');

	const lines: string[] = [
		'<?xml version="1.0" encoding="UTF-8"?>',
		`<Document xmlns="${PAIN_001_NAMESPACE}" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">`,
		'\t<CstmrCdtTrfInitn>',
		'\t\t<GrpHdr>',
		`\t\t\t<MsgId>${escapeXml(messageId)}</MsgId>`,
		`\t\t\t<CreDtTm>${createdAt}</CreDtTm>`,
		`\t\t\t<NbOfTxs>${count}</NbOfTxs>`,
		`\t\t\t<CtrlSum>${ctrlSum}</CtrlSum>`,
		'\t\t\t<InitgPty>',
		`\t\t\t\t<Nm>${escapeXml(debtorName)}</Nm>`,
		'\t\t\t</InitgPty>',
		'\t\t</GrpHdr>',
		'\t\t<PmtInf>',
		`\t\t\t<PmtInfId>${escapeXml(pmtInfId)}</PmtInfId>`,
		'\t\t\t<PmtMtd>TRF</PmtMtd>',
		`\t\t\t<BtchBookg>${batchBooking}</BtchBookg>`,
		`\t\t\t<NbOfTxs>${count}</NbOfTxs>`,
		`\t\t\t<CtrlSum>${ctrlSum}</CtrlSum>`,
		'\t\t\t<PmtTpInf>',
		'\t\t\t\t<SvcLvl>',
		'\t\t\t\t\t<Cd>SEPA</Cd>',
		'\t\t\t\t</SvcLvl>',
		'\t\t\t</PmtTpInf>',
		`\t\t\t<ReqdExctnDt>`,
		`\t\t\t\t<Dt>${executionDate}</Dt>`,
		`\t\t\t</ReqdExctnDt>`,
		'\t\t\t<Dbtr>',
		`\t\t\t\t<Nm>${escapeXml(debtorName)}</Nm>`,
		'\t\t\t</Dbtr>',
		'\t\t\t<DbtrAcct>',
		'\t\t\t\t<Id>',
		`\t\t\t\t\t<IBAN>${debtorIban}</IBAN>`,
		'\t\t\t\t</Id>',
		'\t\t\t</DbtrAcct>',
		...agentXml('\t\t\t', 'DbtrAgt', debtorBic),
		'\t\t\t<ChrgBr>SLEV</ChrgBr>'
	];

	input.transfers.forEach((item, index) => {
		const endToEndId = sepaId(item.endToEndId ?? `CT-${index + 1}`, `CT-${index + 1}`);
		const creditorName = requiredName(item.creditorName, `transfer ${index + 1}`);
		const creditorIban = requiredIban(item.creditorIban, `transfer ${index + 1}`);
		const creditorBic = optionalBic(item.creditorBic, `transfer ${index + 1}`);
		const amount = formatSepaAmount(item.amountCents);
		const purpose = sepaText(item.purpose, 140) || 'Auszahlung';
		lines.push(
			'\t\t\t<CdtTrfTxInf>',
			'\t\t\t\t<PmtId>',
			`\t\t\t\t\t<EndToEndId>${escapeXml(endToEndId)}</EndToEndId>`,
			'\t\t\t\t</PmtId>',
			'\t\t\t\t<Amt>',
			`\t\t\t\t\t<InstdAmt Ccy="EUR">${amount}</InstdAmt>`,
			'\t\t\t\t</Amt>',
			...agentXml('\t\t\t\t', 'CdtrAgt', creditorBic),
			'\t\t\t\t<Cdtr>',
			`\t\t\t\t\t<Nm>${escapeXml(creditorName)}</Nm>`,
			'\t\t\t\t</Cdtr>',
			'\t\t\t\t<CdtrAcct>',
			'\t\t\t\t\t<Id>',
			`\t\t\t\t\t\t<IBAN>${creditorIban}</IBAN>`,
			'\t\t\t\t\t</Id>',
			'\t\t\t\t</CdtrAcct>',
			'\t\t\t\t<RmtInf>',
			`\t\t\t\t\t<Ustrd>${escapeXml(purpose)}</Ustrd>`,
			'\t\t\t\t</RmtInf>',
			'\t\t\t</CdtTrfTxInf>'
		);
	});

	lines.push('\t\t</PmtInf>', '\t</CstmrCdtTrfInitn>', '</Document>');
	return lines.join('\n') + '\n';
}

/**
 * Generates a strictly validated ISO 20022 `pain.008.001.08` SEPA CORE Direct Debit
 * (Basis-Lastschrift) XML.
 */
export function buildSepaDirectDebitXml(input: SepaDirectDebitInput): string {
	if (input.debits.length === 0) {
		throw new Error('At least one direct debit is required.');
	}
	const messageId = sepaId(input.messageId, 'MIETKARTEI-DD');
	const createdAt = formatCreationDateTime(input.createdAt);
	const collectionDate = requiredDate(input.requestedCollectionDate, 'requestedCollectionDate');
	const creditorName = requiredName(input.creditor.name, 'creditor');
	const creditorIban = requiredIban(input.creditor.iban, 'creditor');
	const creditorBic = optionalBic(input.creditor.bic, 'creditor');
	const creditorId = input.creditorId.replace(/\s+/g, '').toUpperCase();
	if (!isValidCreditorId(creditorId)) {
		throw new Error('Invalid SEPA Gläubiger-ID.');
	}
	if (!sepaSequenceTypes.includes(input.sequenceType)) {
		throw new Error(`Invalid SEPA sequence type: ${input.sequenceType}`);
	}
	const totalCents = sumCents(input.debits);
	const ctrlSum = formatControlSum(totalCents);
	const count = String(input.debits.length);
	const batchBooking = input.batchBooking === false ? 'false' : 'true';
	const pmtInfId = sepaId(`${messageId}-P1`, 'DDINF-1');

	const lines: string[] = [
		'<?xml version="1.0" encoding="UTF-8"?>',
		`<Document xmlns="${PAIN_008_NAMESPACE}" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">`,
		'\t<CstmrDrctDbtInitn>',
		'\t\t<GrpHdr>',
		`\t\t\t<MsgId>${escapeXml(messageId)}</MsgId>`,
		`\t\t\t<CreDtTm>${createdAt}</CreDtTm>`,
		`\t\t\t<NbOfTxs>${count}</NbOfTxs>`,
		`\t\t\t<CtrlSum>${ctrlSum}</CtrlSum>`,
		'\t\t\t<InitgPty>',
		`\t\t\t\t<Nm>${escapeXml(creditorName)}</Nm>`,
		'\t\t\t</InitgPty>',
		'\t\t</GrpHdr>',
		'\t\t<PmtInf>',
		`\t\t\t<PmtInfId>${escapeXml(pmtInfId)}</PmtInfId>`,
		'\t\t\t<PmtMtd>DD</PmtMtd>',
		`\t\t\t<BtchBookg>${batchBooking}</BtchBookg>`,
		`\t\t\t<NbOfTxs>${count}</NbOfTxs>`,
		`\t\t\t<CtrlSum>${ctrlSum}</CtrlSum>`,
		'\t\t\t<PmtTpInf>',
		'\t\t\t\t<SvcLvl>',
		'\t\t\t\t\t<Cd>SEPA</Cd>',
		'\t\t\t\t</SvcLvl>',
		'\t\t\t\t<LclInstrm>',
		'\t\t\t\t\t<Cd>CORE</Cd>',
		'\t\t\t\t</LclInstrm>',
		`\t\t\t\t<SeqTp>${input.sequenceType}</SeqTp>`,
		'\t\t\t</PmtTpInf>',
		`\t\t\t<ReqdColltnDt>${collectionDate}</ReqdColltnDt>`,
		'\t\t\t<Cdtr>',
		`\t\t\t\t<Nm>${escapeXml(creditorName)}</Nm>`,
		'\t\t\t</Cdtr>',
		'\t\t\t<CdtrAcct>',
		'\t\t\t\t<Id>',
		`\t\t\t\t\t<IBAN>${creditorIban}</IBAN>`,
		'\t\t\t\t</Id>',
		'\t\t\t</CdtrAcct>',
		...agentXml('\t\t\t', 'CdtrAgt', creditorBic),
		'\t\t\t<ChrgBr>SLEV</ChrgBr>',
		'\t\t\t<CdtrSchmeId>',
		'\t\t\t\t<Id>',
		'\t\t\t\t\t<PrvtId>',
		'\t\t\t\t\t\t<Othr>',
		`\t\t\t\t\t\t\t<Id>${escapeXml(creditorId)}</Id>`,
		'\t\t\t\t\t\t\t<SchmeNm>',
		'\t\t\t\t\t\t\t\t<Prtry>SEPA</Prtry>',
		'\t\t\t\t\t\t\t</SchmeNm>',
		'\t\t\t\t\t\t</Othr>',
		'\t\t\t\t\t</PrvtId>',
		'\t\t\t\t</Id>',
		'\t\t\t</CdtrSchmeId>'
	];

	input.debits.forEach((item, index) => {
		const endToEndId = sepaId(item.endToEndId ?? `DD-${index + 1}`, `DD-${index + 1}`);
		const debtorName = requiredName(item.debtorName, `debit ${index + 1}`);
		const debtorIban = requiredIban(item.debtorIban, `debit ${index + 1}`);
		const debtorBic = optionalBic(item.debtorBic, `debit ${index + 1}`);
		const amount = formatSepaAmount(item.amountCents);
		const mandateId = sepaId(item.mandateId, '', 35);
		if (!mandateId) throw new Error(`Missing mandate reference for debit ${index + 1}.`);
		const mandateSignedDate = requiredDate(item.mandateSignedDate, `mandate date ${index + 1}`);
		const purpose = sepaText(item.purpose, 140) || 'Miete';
		lines.push(
			'\t\t\t<DrctDbtTxInf>',
			'\t\t\t\t<PmtId>',
			`\t\t\t\t\t<EndToEndId>${escapeXml(endToEndId)}</EndToEndId>`,
			'\t\t\t\t</PmtId>',
			`\t\t\t\t<InstdAmt Ccy="EUR">${amount}</InstdAmt>`,
			'\t\t\t\t<DrctDbtTx>',
			'\t\t\t\t\t<MndtRltdInf>',
			`\t\t\t\t\t\t<MndtId>${escapeXml(mandateId)}</MndtId>`,
			`\t\t\t\t\t\t<DtOfSgntr>${mandateSignedDate}</DtOfSgntr>`,
			'\t\t\t\t\t</MndtRltdInf>',
			'\t\t\t\t</DrctDbtTx>',
			...agentXml('\t\t\t\t', 'DbtrAgt', debtorBic),
			'\t\t\t\t<Dbtr>',
			`\t\t\t\t\t<Nm>${escapeXml(debtorName)}</Nm>`,
			'\t\t\t\t</Dbtr>',
			'\t\t\t\t<DbtrAcct>',
			'\t\t\t\t\t<Id>',
			`\t\t\t\t\t\t<IBAN>${debtorIban}</IBAN>`,
			'\t\t\t\t\t</Id>',
			'\t\t\t\t</DbtrAcct>',
			'\t\t\t\t<RmtInf>',
			`\t\t\t\t\t<Ustrd>${escapeXml(purpose)}</Ustrd>`,
			'\t\t\t\t</RmtInf>',
			'\t\t\t</DrctDbtTxInf>'
		);
	});

	lines.push('\t\t</PmtInf>', '\t</CstmrDrctDbtInitn>', '</Document>');
	return lines.join('\n') + '\n';
}
