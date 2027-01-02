import { error, fail, redirect } from '@sveltejs/kit';
import { ORIGIN } from '$app/env/private';
import { formatIban } from '#lib/domain/bank-matching.ts';
import { getBankAccount } from '#lib/server/bank/accounts.ts';
import { bankOfIban } from '#lib/server/bank/bank-codes.ts';
import {
	bankCountries,
	countryOfIban,
	EnableBankingError,
	isBankCountry,
	listAspsps,
	type Aspsp,
	type BankCountry,
	type PsuType
} from '#lib/server/bank/enable-banking.ts';
import { bankSyncOffered, startConnection } from '#lib/server/bank/sync.ts';
import { mailLinkOrigin } from '#lib/server/mail-links.ts';
import { auditContext, requireOwner } from '#lib/server/session.ts';
import type { Actions, PageServerLoad } from './$types';

// Setting up the Bankabruf of one bank account: the landlord picks the bank, and the app sends
// them there to authorize the access. The bank sends them back to /bank/abruf.

const BANKS_DOWN =
	'Die Liste der Banken ist gerade nicht erreichbar. Bitte versuche es gleich noch einmal.';

/** The bank of the account in the list: by BIC, else by the name the Bundesbank gives. */
function preselect(aspsps: readonly Aspsp[], iban: string, bic: string | null): string | null {
	const code = (bic ?? bankOfIban(iban)?.bic ?? '').slice(0, 8).toUpperCase();
	const byBic = code
		? aspsps.find((aspsp) => aspsp.bic?.slice(0, 8).toUpperCase() === code)
		: undefined;
	if (byBic) return byBic.name;
	const name = bankOfIban(iban)?.name.toLowerCase();
	return (name && aspsps.find((aspsp) => name.startsWith(aspsp.name.toLowerCase()))?.name) || null;
}

function selectedCountry(value: string | null, iban: string): BankCountry {
	if (isBankCountry(value)) return value.trim().toUpperCase() as BankCountry;
	return countryOfIban(iban);
}

function selectedPsuType(value: string | null): PsuType {
	return value === 'business' ? 'business' : 'personal';
}

async function bankAccountOf(locals: App.Locals, id: string) {
	const user = requireOwner(locals);
	if (!(await bankSyncOffered(locals.db, user.accountId))) {
		error(404, 'Für dieses Konto gibt es keinen Bankabruf.');
	}
	const bankAccount = await getBankAccount(locals.db, user.accountId, id);
	if (!bankAccount) error(404, 'Diese Bankverbindung gibt es nicht.');
	return bankAccount;
}

export const load: PageServerLoad = async ({ locals, params, url }) => {
	const bankAccount = await bankAccountOf(locals, params.id);
	const country = selectedCountry(url.searchParams.get('land'), bankAccount.iban);
	const psuType = selectedPsuType(url.searchParams.get('kontotyp'));
	let aspsps: Aspsp[] = [];
	let unavailable = false;
	try {
		aspsps = (await listAspsps({ country, psuType })).sort((a, b) =>
			a.name.localeCompare(b.name, 'de')
		);
	} catch (cause) {
		if (!(cause instanceof EnableBankingError)) throw cause;
		console.error(cause.message);
		unavailable = true;
	}
	return {
		bankAccount: { id: bankAccount.id, name: bankAccount.name, iban: formatIban(bankAccount.iban) },
		country,
		psuType,
		countries: bankCountries,
		banks: aspsps.map((aspsp) => aspsp.name),
		selected: preselect(aspsps, bankAccount.iban, bankAccount.bic),
		unavailable
	};
};

export const actions: Actions = {
	start: async ({ locals, params, request, url }) => {
		const bankAccount = await bankAccountOf(locals, params.id);
		const form = await request.formData();
		const name = String(form.get('bank') ?? '');
		const rawCountry = String(form.get('country') ?? '').trim();
		if (rawCountry && !isBankCountry(rawCountry)) {
			return fail(400, { message: 'Wähle ein unterstütztes Land aus.' });
		}
		const country = rawCountry
			? (rawCountry.toUpperCase() as BankCountry)
			: countryOfIban(bankAccount.iban);
		const rawPsuType = String(form.get('psuType') ?? '').trim();
		if (rawPsuType && rawPsuType !== 'personal' && rawPsuType !== 'business') {
			return fail(400, { message: 'Wähle Privatkonto oder Geschäftskonto.' });
		}
		const psuType = selectedPsuType(rawPsuType || null);
		const origin = mailLinkOrigin(url, ORIGIN, __DEPLOY_TARGET__);
		if (!origin) {
			return fail(503, {
				message:
					'Wer mietkartei betreibt, muss für den Bankabruf ORIGIN auf die öffentliche Adresse setzen.'
			});
		}
		let location: string;
		try {
			const aspsp = (await listAspsps({ country, psuType })).find((entry) => entry.name === name);
			if (!aspsp) return fail(400, { message: 'Wähle deine Bank aus der Liste.' });
			const started = await startConnection(
				locals.db,
				auditContext(locals),
				bankAccount.id,
				aspsp,
				origin,
				new Date(),
				{ psuType }
			);
			if (!started) error(404, 'Diese Bankverbindung gibt es nicht.');
			location = started.url;
		} catch (cause) {
			if (!(cause instanceof EnableBankingError)) throw cause;
			console.error(cause.message);
			return fail(502, { message: BANKS_DOWN });
		}
		let target: URL;
		try {
			target = new URL(location);
		} catch {
			return fail(502, { message: BANKS_DOWN });
		}
		if (target.protocol !== 'https:') return fail(502, { message: BANKS_DOWN });
		redirect(303, target.href, { external: [target.origin] });
	}
};
