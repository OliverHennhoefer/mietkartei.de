import {
	ENABLE_BANKING_API_BASE,
	ENABLE_BANKING_APP_ID,
	ENABLE_BANKING_PRIVATE_KEY
} from '$app/env/private';
import { normalizeIban, normalizeText, type RowResult } from '../../domain/bank-matching';
import { isIsoDate, type IsoDate } from '../../dates';
import { pkcs8Bytes, toBase64Url } from '../../encoding';

// A minimal client of the Enable Banking API (api.enablebanking.com), which holds the PSD2
// licence and fetches account statements from the banks: the landlord authorizes the access at
// their bank, and the app reads the booked transactions with the session that comes back. Every
// call is signed with a JWT of the application's RSA key. No SDK, so the same code runs on node
// and on Workers. ENABLE_BANKING_API_BASE points the tests at a fake.

export function bankSyncEnabled(): boolean {
	return Boolean(ENABLE_BANKING_APP_ID && ENABLE_BANKING_PRIVATE_KEY);
}

export class EnableBankingError extends Error {
	constructor(
		readonly status: number,
		message: string
	) {
		super(message);
		this.name = 'EnableBankingError';
	}
}

function jsonBase64Url(value: unknown): string {
	return toBase64Url(new TextEncoder().encode(JSON.stringify(value)));
}

let cachedKey: { pem: string; key: Promise<CryptoKey> } | undefined;

function signingKey(pem: string): Promise<CryptoKey> {
	if (cachedKey?.pem !== pem) {
		const key = crypto.subtle.importKey(
			'pkcs8',
			pkcs8Bytes(pem),
			{ name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
			false,
			['sign']
		);
		const entry = { pem, key };
		cachedKey = entry;
		key.catch(() => {
			if (cachedKey === entry) cachedKey = undefined;
		});
	}
	return cachedKey.key;
}

/** The bearer token of a call: RS256 with the application id as `kid`, valid for one hour. */
export async function applicationToken(
	appId: string,
	pem: string,
	nowSeconds = Math.floor(Date.now() / 1000)
): Promise<string> {
	const header = jsonBase64Url({ typ: 'JWT', alg: 'RS256', kid: appId });
	const payload = jsonBase64Url({
		iss: 'enablebanking.com',
		aud: 'api.enablebanking.com',
		iat: nowSeconds,
		exp: nowSeconds + 3600
	});
	const input = `${header}.${payload}`;
	const signature = await crypto.subtle.sign(
		'RSASSA-PKCS1-v1_5',
		await signingKey(pem),
		new TextEncoder().encode(input)
	);
	return `${input}.${toBase64Url(new Uint8Array(signature))}`;
}

/** Enable Banking asks the bank while it answers, so its calls take longer than most. */
const TIMEOUT_MS = 20_000;

export type PsuType = 'personal' | 'business';

export type PsuHeaders = {
	ipAddress?: string;
	userAgent?: string;
};

/** Countries in the European Economic Area offered by Enable Banking (Germany first, then A–Z). */
export const bankCountries = [
	{ code: 'DE', label: 'Deutschland' },
	{ code: 'BE', label: 'Belgien' },
	{ code: 'BG', label: 'Bulgarien' },
	{ code: 'DK', label: 'Dänemark' },
	{ code: 'EE', label: 'Estland' },
	{ code: 'FI', label: 'Finnland' },
	{ code: 'FR', label: 'Frankreich' },
	{ code: 'GR', label: 'Griechenland' },
	{ code: 'IE', label: 'Irland' },
	{ code: 'IS', label: 'Island' },
	{ code: 'IT', label: 'Italien' },
	{ code: 'HR', label: 'Kroatien' },
	{ code: 'LV', label: 'Lettland' },
	{ code: 'LI', label: 'Liechtenstein' },
	{ code: 'LT', label: 'Litauen' },
	{ code: 'LU', label: 'Luxemburg' },
	{ code: 'MT', label: 'Malta' },
	{ code: 'NL', label: 'Niederlande' },
	{ code: 'NO', label: 'Norwegen' },
	{ code: 'AT', label: 'Österreich' },
	{ code: 'PL', label: 'Polen' },
	{ code: 'PT', label: 'Portugal' },
	{ code: 'RO', label: 'Rumänien' },
	{ code: 'SE', label: 'Schweden' },
	{ code: 'SK', label: 'Slowakei' },
	{ code: 'SI', label: 'Slowenien' },
	{ code: 'ES', label: 'Spanien' },
	{ code: 'CZ', label: 'Tschechien' },
	{ code: 'HU', label: 'Ungarn' },
	{ code: 'CY', label: 'Zypern' }
] as const;

export type BankCountry = (typeof bankCountries)[number]['code'];

const bankCountryCodes = new Set<string>(bankCountries.map((country) => country.code));

export function isBankCountry(value: string | null | undefined): value is BankCountry {
	return Boolean(value && bankCountryCodes.has(value.trim().toUpperCase()));
}

/** Default country for an IBAN: its two-letter prefix when supported by Enable Banking, else DE. */
export function countryOfIban(iban: string): BankCountry {
	const prefix = normalizeIban(iban)?.slice(0, 2) ?? '';
	return isBankCountry(prefix) ? prefix : 'DE';
}

function sanitizeUserAgent(value: string | undefined): string | undefined {
	const cleaned = value
		?.replace(/[^\x20-\x7e]/g, '')
		.trim()
		.slice(0, 256);
	return cleaned || undefined;
}

/** Enable Banking requires `psu-ip-address` whenever PSU headers are sent. */
function requestPsuHeaders(psuHeaders?: PsuHeaders): Record<string, string> {
	const ip = psuHeaders?.ipAddress?.trim();
	if (!ip) return {};
	const headers: Record<string, string> = { 'psu-ip-address': ip };
	const userAgent = sanitizeUserAgent(psuHeaders?.userAgent);
	if (userAgent) headers['psu-user-agent'] = userAgent;
	return headers;
}

async function call<T>(
	method: 'GET' | 'POST' | 'DELETE',
	path: string,
	body?: unknown,
	extraHeaders?: Record<string, string>
): Promise<T> {
	const token = await applicationToken(ENABLE_BANKING_APP_ID, ENABLE_BANKING_PRIVATE_KEY);
	let response: Response;
	let text: string;
	try {
		response = await fetch(`${ENABLE_BANKING_API_BASE.replace(/\/$/, '')}${path}`, {
			method,
			headers: {
				authorization: `Bearer ${token}`,
				...extraHeaders,
				...(body === undefined ? {} : { 'content-type': 'application/json' })
			},
			body: body === undefined ? undefined : JSON.stringify(body),
			// A bank that does not answer must not hold the page or the hourly job.
			signal: AbortSignal.timeout(TIMEOUT_MS)
		});
		text = await response.text();
	} catch (cause) {
		throw new EnableBankingError(0, cause instanceof Error ? cause.message : String(cause));
	}
	if (!response.ok) {
		let message = `Enable Banking answered ${response.status}`;
		try {
			const parsed = JSON.parse(text) as { message?: string; error?: string };
			message = parsed.message ?? parsed.error ?? message;
		} catch {
			// Not JSON; keep the status.
		}
		throw new EnableBankingError(response.status, message);
	}
	if (!text) return {} as T;
	try {
		return JSON.parse(text) as T;
	} catch {
		throw new EnableBankingError(response.status, 'Enable Banking answered with invalid JSON');
	}
}

export type Aspsp = {
	name: string;
	country: string;
	bic?: string | null;
	/** Seconds; how long the bank lets one authorization last. */
	maximum_consent_validity?: number | null;
};

/** The banks in `country` (default DE) that offer account information for `psuType` (default personal). */
export async function listAspsps(
	options: { country?: string; psuType?: PsuType } = {}
): Promise<Aspsp[]> {
	const rawCountry = options.country?.trim().toUpperCase();
	const country = rawCountry && isBankCountry(rawCountry) ? rawCountry : 'DE';
	const psuType: PsuType = options.psuType === 'business' ? 'business' : 'personal';
	const query = new URLSearchParams({ country, psu_type: psuType, service: 'AIS' });
	const answer = await call<{ aspsps?: Aspsp[] }>('GET', `/aspsps?${query}`);
	return answer.aspsps ?? [];
}

/** Starts an authorization at the bank; the landlord is sent to `url`. */
export async function startAuthorization(input: {
	aspsp: { name: string; country: string };
	validUntil: Date;
	state: string;
	redirectUrl: string;
	psuType?: PsuType;
}): Promise<{ url: string; authorization_id?: string }> {
	return call('POST', '/auth', {
		access: { valid_until: input.validUntil.toISOString() },
		aspsp: input.aspsp,
		state: input.state,
		redirect_url: input.redirectUrl,
		psu_type: input.psuType === 'business' ? 'business' : 'personal',
		language: 'de'
	});
}

export type SessionAccount = {
	uid: string;
	currency?: string | null;
	account_id?: { iban?: string | null } | null;
};

export type BankSession = {
	session_id: string;
	accounts?: SessionAccount[];
	access?: { valid_until?: string } | null;
};

/** Exchanges the code of the bank's redirect for a session with the authorized accounts. */
export async function createSession(code: string): Promise<BankSession> {
	return call('POST', '/sessions', { code });
}

/** Ends a session and with it the access at the bank. */
export async function deleteSession(sessionId: string): Promise<void> {
	await call('DELETE', `/sessions/${encodeURIComponent(sessionId)}`);
}

type Party = { name?: string | null } | null | undefined;
type PartyAccount = { iban?: string | null } | null | undefined;

const MAX_PAGES = 50;

export type BankApiTransaction = {
	entry_reference?: string | null;
	transaction_id?: string | null;
	transaction_amount?: { amount?: string; currency?: string } | null;
	credit_debit_indicator?: 'CRDT' | 'DBIT' | string | null;
	status?: string | null;
	booking_date?: string | null;
	value_date?: string | null;
	creditor?: Party;
	creditor_account?: PartyAccount;
	debtor?: Party;
	debtor_account?: PartyAccount;
	remittance_information?: string[] | null;
};

/**
 * The booked transactions of an account from `dateFrom` on, all pages. A history longer than the
 * page limit throws instead of coming back incomplete. Optional `psuHeaders` mark user-initiated
 * requests so banks do not count them against unattended PSD2 daily quotas; if a bank rejects them
 * with HTTP 422, the call retries once without PSU headers.
 */
export async function listTransactions(
	accountUid: string,
	dateFrom: IsoDate,
	psuHeaders?: PsuHeaders
): Promise<BankApiTransaction[]> {
	const all: BankApiTransaction[] = [];
	let headers = requestPsuHeaders(psuHeaders);
	let continuation: string | undefined;
	// A safety net against a bank that keeps handing out continuation keys.
	for (let page = 0; page < MAX_PAGES; page++) {
		const query = new URLSearchParams({ date_from: dateFrom, transaction_status: 'BOOK' });
		if (continuation) query.set('continuation_key', continuation);
		const path = `/accounts/${encodeURIComponent(accountUid)}/transactions?${query}`;
		let answer: { transactions?: BankApiTransaction[]; continuation_key?: string | null };
		try {
			answer = await call('GET', path, undefined, headers);
		} catch (cause) {
			if (
				cause instanceof EnableBankingError &&
				cause.status === 422 &&
				Object.keys(headers).length > 0
			) {
				headers = {};
				answer = await call('GET', path);
			} else {
				throw cause;
			}
		}
		all.push(...(answer.transactions ?? []));
		continuation = answer.continuation_key ?? undefined;
		if (!continuation) return all;
	}
	throw new EnableBankingError(0, `Mehr als ${MAX_PAGES} Seiten Umsätze`);
}

function isoDateOf(value: string | null | undefined): IsoDate | null {
	if (typeof value !== 'string') return null;
	const candidate = value.trim().slice(0, 10);
	return isIsoDate(candidate) ? candidate : null;
}

/** "12.34" → { value: 1234 }; "-12.34" → { value: 1234, sign: -1 }; undefined for anything else. */
function parseAmount(amount: string | undefined): { value: number; sign?: 1 | -1 } | undefined {
	const match = /^([+-])?(\d+)(?:\.(\d{1,2}))?$/.exec(amount?.trim() ?? '');
	if (!match) return undefined;
	const value = Number(match[2]) * 100 + Number((match[3] ?? '0').padEnd(2, '0'));
	if (!Number.isSafeInteger(value)) return undefined;
	const sign = match[1] === '-' ? -1 : match[1] === '+' ? 1 : undefined;
	return { value, sign };
}

/**
 * Resolves signed cents and direction from `credit_debit_indicator` and the amount string's sign.
 * Rejects unknown indicators, contradictory signs, and zero amounts without an indicator.
 */
function resolveSignedAmount(
	parsed: { value: number; sign?: 1 | -1 },
	indicator: BankApiTransaction['credit_debit_indicator']
): { ok: true; amount: number; incoming: boolean } | { ok: false; reason: string } {
	if (indicator === 'CRDT') {
		if (parsed.sign === -1) {
			return { ok: false, reason: 'Umsatz mit widersprüchlicher Buchungsrichtung' };
		}
		return { ok: true, amount: parsed.value, incoming: true };
	}
	if (indicator === 'DBIT') {
		if (parsed.sign === 1) {
			return { ok: false, reason: 'Umsatz mit widersprüchlicher Buchungsrichtung' };
		}
		return { ok: true, amount: parsed.value === 0 ? 0 : -parsed.value, incoming: false };
	}
	if (indicator === undefined || indicator === null) {
		if (parsed.value === 0) return { ok: false, reason: 'Umsatz ohne Buchungsrichtung' };
		const incoming = parsed.sign !== -1;
		return { ok: true, amount: incoming ? parsed.value : -parsed.value, incoming };
	}
	return { ok: false, reason: `Umsatz mit unbekannter Buchungsrichtung (${indicator})` };
}

/**
 * A transaction of the API as a row of the bank import. Like camt.053, the counterpart is the
 * debtor of an incoming and the creditor of an outgoing amount.
 */
export function toRow(transaction: BankApiTransaction): RowResult {
	const status = transaction.status?.trim().toUpperCase();
	if (status && status !== 'BOOK') {
		return { ok: false, reason: `Umsatz nicht gebucht (${status})` };
	}
	const bookingDate = isoDateOf(transaction.booking_date) ?? isoDateOf(transaction.value_date);
	if (!bookingDate) return { ok: false, reason: 'Umsatz ohne Buchungsdatum' };
	const currency = transaction.transaction_amount?.currency?.trim().toUpperCase();
	if (currency && currency !== 'EUR') return { ok: false, reason: `Umsatz in ${currency}` };
	const parsed = parseAmount(transaction.transaction_amount?.amount);
	if (parsed === undefined) return { ok: false, reason: 'Umsatz ohne gültigen Betrag' };
	const resolved = resolveSignedAmount(parsed, transaction.credit_debit_indicator);
	if (!resolved.ok) return resolved;
	const { amount, incoming } = resolved;
	const party = incoming ? transaction.debtor : transaction.creditor;
	const partyAccount = incoming ? transaction.debtor_account : transaction.creditor_account;
	const remittance = Array.isArray(transaction.remittance_information)
		? transaction.remittance_information.filter((part): part is string => typeof part === 'string')
		: [];
	return {
		ok: true,
		row: {
			bookingDate,
			valueDate: isoDateOf(transaction.value_date),
			amount,
			counterpartName: normalizeText(party?.name ?? ''),
			counterpartIban: normalizeIban(partyAccount?.iban),
			purpose: normalizeText(remittance.join(' ')),
			externalId: transaction.entry_reference || transaction.transaction_id || null
		}
	};
}
