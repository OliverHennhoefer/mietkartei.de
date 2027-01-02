import { error, fail, redirect } from '@sveltejs/kit';
import { dayOf, daysBetween } from '#lib/dates.ts';
import { parseBankAccount, parseBankDetails, type BankAccountInput } from '#lib/forms/bank.ts';
import type { FieldErrors } from '#lib/forms/fields.ts';
import {
	createBankAccount,
	deleteBankAccount,
	listBankAccounts,
	updateBankDetails
} from '#lib/server/bank/accounts.ts';
import {
	BANK_CONSENT_ALERT_DAYS,
	bankSyncOffered,
	connectionActive,
	deleteUnusedSession,
	endConnection,
	formatBankSyncError,
	interactivePsuHeaders,
	listConnections,
	syncConnection
} from '#lib/server/bank/sync.ts';
import { auditContext, requireOwner, requireUser } from '#lib/server/session.ts';
import type { Actions, PageServerLoad } from './$types';

const NO_SYNC = 'Für dieses Konto gibt es keinen Bankabruf.';

function linkedCountOf(value: string | null): number | null {
	const parsed = value ? Number(value) : NaN;
	return Number.isInteger(parsed) && parsed > 1 ? parsed : null;
}

// Bankverbindungen are an owner's business: a manager sees a short note instead of the list, and
// every action insists on the owner role.
export const load: PageServerLoad = async ({ locals, url }) => {
	const user = requireUser(locals);
	const query = {
		abruf: url.searchParams.get('abruf'),
		verknuepft: linkedCountOf(url.searchParams.get('verknuepft'))
	};
	if (user.role !== 'owner') return { ownerOnly: true, bankAccounts: [], sync: null, query };
	const offered = await bankSyncOffered(locals.db, user.accountId);
	const [bankAccounts, connections] = await Promise.all([
		listBankAccounts(locals.db, user.accountId),
		offered ? listConnections(locals.db, user.accountId) : []
	]);
	const now = new Date();
	const today = dayOf(now);
	// The Bankabruf of each bank account, by its id; only while the account gets it.
	const sync = offered
		? Object.fromEntries(
				connections.map((connection) => {
					const active = connectionActive(connection, now);
					const validUntil = connection.validUntil ? dayOf(connection.validUntil) : null;
					const expiringSoon = Boolean(
						active && validUntil && daysBetween(today, validUntil) <= BANK_CONSENT_ALERT_DAYS
					);
					return [
						connection.bankAccountId,
						{
							bank: connection.aspspName,
							active,
							pending: !connection.sessionId,
							expiringSoon,
							validUntil,
							lastSyncedAt: connection.lastSyncedAt?.toISOString() ?? null,
							lastError: connection.lastError ? formatBankSyncError(connection.lastError) : null
						}
					];
				})
			)
		: null;
	return { ownerOnly: false, bankAccounts, sync, query };
};

export const actions: Actions = {
	create: async ({ request, locals, url }) => {
		requireOwner(locals);
		const result = parseBankAccount(await request.formData());
		if (!result.ok) return fail(400, { errors: result.errors, values: result.values });
		const created = await createBankAccount(locals.db, auditContext(locals), {
			...result.data,
			fromProfile: url.searchParams.get('neu') === 'mietkonto'
		});
		if (!created.ok) {
			const errors: FieldErrors<BankAccountInput> = {
				iban: 'Ein Konto mit dieser IBAN gibt es schon.'
			};
			return fail(400, {
				errors,
				values: {
					...result.data,
					bic: result.data.bic ?? '',
					ledgerNumber: result.data.ledgerNumber ?? ''
				}
			});
		}
		return { created: created.id };
	},

	/** The owner can also complete a recipient copied from an incomplete profile. */
	ledger: async ({ request, locals }) => {
		requireOwner(locals);
		const form = await request.formData();
		const id = String(form.get('id') ?? '');
		const result = parseBankDetails(form);
		if (!result.ok) return fail(400, { ledgerErrors: result.errors });
		if (!(await updateBankDetails(locals.db, auditContext(locals), id, result.data))) {
			error(404, 'Diese Bankverbindung gibt es nicht.');
		}
		redirect(303, '/bank/konten');
	},

	delete: async ({ request, locals }) => {
		const user = requireOwner(locals);
		const form = await request.formData();
		const id = String(form.get('id') ?? '');
		// The access at the bank ends with the bank account; its row goes by cascade.
		const session = (await bankSyncOffered(locals.db, user.accountId))
			? (await listConnections(locals.db, user.accountId)).find(
					(connection) => connection.bankAccountId === id
				)?.sessionId
			: undefined;
		const outcome = await deleteBankAccount(locals.db, auditContext(locals), id);
		if (outcome === 'deleted' && session) await deleteUnusedSession(locals.db, session);
		if (outcome === 'missing') error(404, 'Diese Bankverbindung gibt es nicht.');
		if (outcome === 'assigned') {
			return fail(400, {
				message:
					'Dieses Mietkonto ist noch einem Objekt oder Mietvertrag zugeordnet. Hebe zuerst die Zuordnung auf.'
			});
		}
		if (outcome === 'in-use') {
			return fail(400, {
				message:
					'Diese Bankverbindung hat zugeordnete Umsätze und kann nicht gelöscht werden. Hebe die Zuordnungen zuerst auf.'
			});
		}
		redirect(303, '/bank/konten');
	},

	/** Fetches the transactions of one bank account now, whenever it last did. */
	sync: async ({ request, locals, getClientAddress }) => {
		const user = requireOwner(locals);
		if (!(await bankSyncOffered(locals.db, user.accountId))) error(404, NO_SYNC);
		const id = String((await request.formData()).get('id') ?? '');
		const connection = (await listConnections(locals.db, user.accountId)).find(
			(entry) => entry.bankAccountId === id
		);
		if (!connection || !connectionActive(connection, new Date())) {
			return fail(400, { message: 'Für dieses Konto ist kein Bankabruf freigegeben.' });
		}
		try {
			const result = await syncConnection(locals.db, auditContext(locals), connection, {
				force: true,
				psuHeaders: interactivePsuHeaders({ getClientAddress, request })
			});
			return { synced: result ?? { imported: 0, assigned: 0, invalid: 0 } };
		} catch {
			return fail(502, {
				message:
					'Die Bank hat die Umsätze gerade nicht geliefert. Versuche es später noch einmal oder erneuere die Freigabe.'
			});
		}
	},

	/** Ends the Bankabruf of one bank account; its transactions stay. */
	end: async ({ request, locals }) => {
		const user = requireOwner(locals);
		if (!(await bankSyncOffered(locals.db, user.accountId))) error(404, NO_SYNC);
		const id = String((await request.formData()).get('id') ?? '');
		let ended: boolean;
		try {
			ended = await endConnection(locals.db, auditContext(locals), id);
		} catch {
			return fail(502, {
				message: 'Die Bank hat die Freigabe gerade nicht beendet. Versuche es später noch einmal.'
			});
		}
		if (!ended) error(404, 'Für dieses Konto gibt es keinen Bankabruf.');
		return { ended: true };
	}
};
