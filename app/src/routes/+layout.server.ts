import { DEMO, HOSTED } from '$app/env/private';
import { assistantAvailable, draftsEnabled } from '#lib/server/assistant/index.ts';
import { billingEnabled, billingNotice } from '#lib/server/billing.ts';
import { feedbackMode } from '#lib/server/feedback.ts';
import { inboundEmailEnabled } from '#lib/server/inbound-email.ts';
import { hiddenNavSections, showsAssistant } from '#lib/server/preferences.ts';
import { pendingUpdateCount } from '#lib/server/updates.ts';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = async ({ locals }) => {
	const notice = locals.user ? await billingNotice(locals) : undefined;
	const pendingUpdates =
		locals.user?.role === 'owner' && !HOSTED && !DEMO ? await pendingUpdateCount(locals.db) : 0;
	const hasAssistant =
		!!locals.user &&
		notice?.tone !== 'danger' &&
		(await assistantAvailable(locals.db, locals.user.accountId));
	const [hiddenSections, showAssistant, aiDrafts] = await Promise.all([
		locals.user ? hiddenNavSections(locals.db, locals.user.id) : [],
		hasAssistant && locals.user ? showsAssistant(locals.db, locals.user.id) : false,
		hasAssistant && locals.user ? draftsEnabled(locals.db, locals.user, { readOnly: false }) : false
	]);
	return {
		email: locals.user?.email,
		name: locals.user?.name,
		role: locals.user?.role,
		accountId: locals.user?.accountId,
		userId: locals.user?.id,
		theme: locals.theme,
		amountInput: locals.user?.amountInput ?? 'comma',
		hiddenNavSections: hiddenSections,
		billingEnabled: billingEnabled(),
		inboundEmailEnabled: inboundEmailEnabled(),
		demo: DEMO,
		// The hosted variant before its public launch; the demo and self-hosted instances never are.
		prelaunch: HOSTED && !DEMO,
		// Only app.mietkartei.de and its demo link the privacy policy and the processing agreement
		// on the website; a self-hosted instance, also on Cloudflare, has another operator.
		hosted: HOSTED,
		notice,
		// How the feedback form at the foot of the sidebar sends; 'off' hides it (FEEDBACK_URL).
		feedback: feedbackMode(),
		// Newer stable releases available for a self-hosted instance; 0 for hosted, demo or non-owners.
		pendingUpdates,
		// The chat assistant at the bottom right: only with a provider and key, and in the demo, not
		// while an account is read-only after its trial, and not for a user who hid it under
		// Einstellungen › Darstellung.
		assistant: hasAssistant && showAssistant,
		// Proactive AI drafts and audits ("KI-Vorschläge"): active whenever data access is enabled.
		aiDrafts
	};
};
