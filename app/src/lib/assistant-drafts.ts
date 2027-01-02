import type { IsoMonth } from './dates';
import type { ExpenseCategory, OtherBookingKind } from './server/db/schema';

// Shared types and fetch helper for proactive human-in-the-loop AI drafts and audits
// ("KI-Vorschläge"). The server endpoint (/assistent/entwurf) never persists prompts or drafts
// and never executes writes on behalf of the user.

export const draftKinds = [
	'inquiry_reply',
	'statement_audit',
	'bank_match',
	'monthly_briefing'
] as const;
export type DraftKind = (typeof draftKinds)[number];

export type InquiryReplyDraft = {
	kind: 'inquiry_reply';
	reply: string;
};

export type AuditFindingSeverity = 'info' | 'warning' | 'action';
export type StatementAuditFinding = {
	severity: AuditFindingSeverity;
	title: string;
	detail: string;
};
export type StatementAuditDraft = {
	kind: 'statement_audit';
	summary: string;
	findings: StatementAuditFinding[];
};

export type BankMatchSuggestionType = 'lease' | 'expense' | 'other' | 'split';
export type BankMatchConfidence = 'high' | 'medium' | 'low';
export type BankMatchSplit = {
	leaseId?: string;
	contraAccountId?: string;
	category?: ExpenseCategory;
	amountCents: number;
};
export type BankMatchDraft = {
	kind: 'bank_match';
	suggestionType: BankMatchSuggestionType;
	confidence: BankMatchConfidence;
	reason: string;
	leaseId?: string;
	target?: 'rent' | 'deposit';
	contraAccountId?: string;
	category?: ExpenseCategory;
	propertyId?: string;
	otherKind?: OtherBookingKind;
	costItemId?: string;
	rentPeriod?: IsoMonth;
	splits?: BankMatchSplit[];
};

export type BriefingPriority = {
	title: string;
	detail: string;
	href?: string;
};
export type MonthlyBriefingDraft = {
	kind: 'monthly_briefing';
	headline: string;
	summary: string;
	priorities: BriefingPriority[];
};

export type DraftPayload =
	InquiryReplyDraft | StatementAuditDraft | BankMatchDraft | MonthlyBriefingDraft;

export type DraftInput =
	| { kind: 'inquiry_reply'; leaseId: string; inquiryId: string }
	| { kind: 'statement_audit'; statementId: string }
	| { kind: 'bank_match'; transactionId: string }
	| { kind: 'monthly_briefing'; month?: string };

export type DraftProviderInfo = {
	label: string;
	company: string;
	country: string;
};

export type DraftClientResult<T extends DraftPayload = DraftPayload> =
	| { ok: true; draft: T; used: number; limit: number | null }
	| {
			ok: false;
			error: string;
			consentNeeded?: boolean;
			provider?: DraftProviderInfo;
			privacyUrl?: string;
	  };

/** Requests a single proactive draft or audit from the server endpoint without modifying data. */
export async function requestDraft<T extends DraftPayload>(
	input: DraftInput,
	fetchFn: typeof fetch = fetch
): Promise<DraftClientResult<T>> {
	try {
		const response = await fetchFn('/assistent/entwurf', {
			method: 'POST',
			headers: { 'content-type': 'application/json', accept: 'application/json' },
			body: JSON.stringify(input)
		});
		const body = (await response.json().catch(() => ({}))) as {
			ok?: boolean;
			draft?: T;
			used?: number;
			limit?: number | null;
			error?: string;
			message?: string;
			consentNeeded?: boolean;
			provider?: DraftProviderInfo;
			privacyUrl?: string;
		};
		if (!response.ok || !body.ok || !body.draft) {
			return {
				ok: false,
				error:
					body.error ?? body.message ?? 'Der KI-Vorschlag konnte gerade nicht erstellt werden.',
				...(body.consentNeeded ? { consentNeeded: true } : {}),
				...(body.provider ? { provider: body.provider } : {}),
				...(body.privacyUrl ? { privacyUrl: body.privacyUrl } : {})
			};
		}
		return {
			ok: true,
			draft: body.draft,
			used: body.used ?? 0,
			limit: body.limit ?? null
		};
	} catch {
		return {
			ok: false,
			error: 'Der KI-Vorschlag ist gerade nicht erreichbar. Bitte versuch es noch einmal.'
		};
	}
}

/** Records the signed-in user's chat consent so inline AI draft buttons work without opening the chat bubble. */
export async function acceptDraftConsent(
	fetchFn: typeof fetch = fetch
): Promise<{ ok: true } | { ok: false; error: string }> {
	try {
		const response = await fetchFn('/assistent/zustimmung', {
			method: 'POST',
			headers: { accept: 'application/json' }
		});
		if (!response.ok) {
			const body = (await response.json().catch(() => ({}))) as {
				error?: string;
				message?: string;
			};
			return {
				ok: false,
				error:
					body.error ??
					body.message ??
					'Die Zustimmung konnte nicht gespeichert werden. Bitte versuch es noch einmal.'
			};
		}
		return { ok: true };
	} catch {
		return {
			ok: false,
			error: 'Die Zustimmung konnte gerade nicht gespeichert werden. Bitte versuch es noch einmal.'
		};
	}
}
