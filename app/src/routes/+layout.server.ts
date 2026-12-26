import { DEMO, HOSTED } from '$app/env/private';
import { assistantAvailable } from '#lib/server/assistant/index.ts';
import { billingEnabled, billingNotice } from '#lib/server/billing.ts';
import { feedbackMode } from '#lib/server/feedback.ts';
import { navigationContext } from '#lib/server/navigation.ts';
import { hiddenNavSections, showsAssistant } from '#lib/server/preferences.ts';
import { pendingUpdateCount } from '#lib/server/updates.ts';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = async ({ locals }) => {
	const [hidden, navigation] = locals.user
		? await Promise.all([
				hiddenNavSections(locals.db, locals.user.id),
				navigationContext(locals.db, locals.user.accountId)
			])
		: [[], null];
	const notice = locals.user ? await billingNotice(locals) : undefined;
	const pendingUpdates =
		locals.user?.role === 'owner' && !HOSTED && !DEMO ? await pendingUpdateCount(locals.db) : 0;
	return {
		email: locals.user?.email,
		name: locals.user?.name,
		role: locals.user?.role,
		theme: locals.theme,
		amountInput: locals.user?.amountInput ?? 'comma',
		hiddenNavSections: hidden,
		navigation,
		billingEnabled: billingEnabled(),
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
		assistant:
			!!locals.user &&
			notice?.tone !== 'danger' &&
			(await assistantAvailable(locals.db, locals.user.accountId)) &&
			(await showsAssistant(locals.db, locals.user.id))
	};
};
