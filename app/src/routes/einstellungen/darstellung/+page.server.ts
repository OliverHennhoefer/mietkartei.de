import { assistantAvailable } from '#lib/server/assistant/index.ts';
import { themes, type Theme } from '#lib/server/db/schema.ts';
import { amountInputs, type AmountInput } from '#lib/money.ts';
import { optionalNavSections } from '#lib/navigation.ts';
import {
	hiddenNavSections,
	setAmountInput,
	setHiddenNavSections,
	setShowAssistant,
	setShowPropertyMaps,
	setTheme,
	showsAssistant,
	showsPropertyMaps
} from '#lib/server/preferences.ts';
import { requireUser } from '#lib/server/session.ts';
import type { Actions, PageServerLoad } from './$types';

// How the app looks to the signed-in user; viewers may change it too, it only affects them.

export const load: PageServerLoad = async ({ locals }) => {
	const user = requireUser(locals);
	return {
		theme: locals.theme,
		amountInput: user.amountInput,
		showPropertyMaps: await showsPropertyMaps(locals.db, user.id),
		hiddenNavSections: await hiddenNavSections(locals.db, user.id),
		// The choice is offered only where this account has an assistant.
		assistant: await assistantAvailable(locals.db, user.accountId),
		showAssistant: await showsAssistant(locals.db, user.id)
	};
};

export const actions: Actions = {
	default: async ({ request, locals }) => {
		const user = requireUser(locals);
		const form = await request.formData();
		const theme = form.get('theme');
		if (themes.includes(theme as Theme)) {
			await setTheme(locals.db, user.id, theme as Theme);
			// The page rendered after a post without JavaScript reads it in the same request.
			locals.theme = theme as Theme;
		}
		// Not "amountInput": the server sets that field on every form of a DATEV user.
		const amounts = form.get('amounts');
		if (amountInputs.includes(amounts as AmountInput)) {
			await setAmountInput(locals.db, user.id, amounts as AmountInput);
			// The page rendered after a post without JavaScript reads it in the same request.
			locals.user = { ...user, amountInput: amounts as AmountInput };
		}
		await setShowPropertyMaps(locals.db, user.id, form.get('showPropertyMaps') === 'on');
		if (await assistantAvailable(locals.db, user.accountId))
			await setShowAssistant(locals.db, user.id, form.get('showAssistant') === 'on');
		// The form ticks the sections that show; every optional one left unticked is hidden.
		const shown = form.getAll('navSection');
		await setHiddenNavSections(
			locals.db,
			user.id,
			optionalNavSections.map((section) => section.href).filter((href) => !shown.includes(href))
		);
		return { saved: true };
	}
};
