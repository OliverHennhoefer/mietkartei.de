import { DEMO, HOSTED } from '$app/env/private';
import { assistantEnabled } from '#lib/server/assistant/index.ts';
import { billingEnabled, billingNotice } from '#lib/server/billing.ts';
import { feedbackMode } from '#lib/server/feedback.ts';
import { hiddenNavSections, showsAssistant } from '#lib/server/preferences.ts';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = async ({ locals }) => {
	return {
		email: locals.user?.email,
		name: locals.user?.name,
		role: locals.user?.role,
		theme: locals.theme,
		amountInput: locals.user?.amountInput ?? 'comma',
		hiddenNavSections: locals.user ? await hiddenNavSections(locals.db, locals.user.id) : [],
		billingEnabled: billingEnabled(),
		demo: DEMO,
		// The hosted variant before its public launch; the demo and self-hosted instances never are.
		prelaunch: HOSTED && !DEMO,
		// Only app.mietkartei.de and its demo link the privacy policy and the processing agreement
		// on the website; a self-hosted instance, also on Cloudflare, has another operator.
		hosted: HOSTED,
		notice: locals.user ? await billingNotice(locals) : undefined,
		// How the feedback form at the foot of the sidebar sends; 'off' hides it (FEEDBACK_URL).
		feedback: feedbackMode(),
		// The chat assistant at the bottom right: only with a provider and key, and in the demo, and
		// not for a user who hid it under Einstellungen › Darstellung.
		assistant:
			!!locals.user && assistantEnabled() && (await showsAssistant(locals.db, locals.user.id))
	};
};
