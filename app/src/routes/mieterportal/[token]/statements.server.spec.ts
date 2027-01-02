import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_INQUIRY_MESSAGES, MAX_OPEN_INQUIRIES } from '#lib/domain/tenant-portal.ts';
import { resetAccount } from '#lib/server/accounts.ts';
import { operationByName } from '#lib/server/api/operations.ts';
import { runOperation } from '#lib/server/api/request.ts';
import type { Database } from '#lib/server/db/index.ts';
import {
	auditLog,
	leases,
	statementInquiries,
	statementInquiryMessages,
	statementReceiptShares,
	statementResults,
	users
} from '#lib/server/db/schema.ts';
import { deleteDocument, storeDocument, updateDocumentLinks } from '#lib/server/documents.ts';
import { exportJson } from '#lib/server/export.ts';
import { getLease } from '#lib/server/leases.ts';
import {
	deleteCostItem,
	getCostItem,
	updateCostItem
} from '#lib/server/operating-costs/cost-items.ts';
import {
	countOpenInquiries,
	listPortalStatements,
	setReceiptShared
} from '#lib/server/portal-statements.ts';
import { restoreExport } from '#lib/server/restore.ts';
import {
	approveStatement,
	createCorrection,
	createStatement,
	setDelivered
} from '#lib/server/statements.ts';
import { createPortalLink } from '#lib/server/tenant-portal.ts';
import {
	contextA,
	contextB,
	integrityProblems,
	memoryStorage,
	ownerA,
	outcome,
	routeEvent,
	seedCostItem,
	seedLease,
	seedUnit,
	testDatabase
} from '#lib/server/testing.ts';
import { load as tasks } from '../../aufgaben/+page.server';
import { actions as landlord } from '../../vertraege/[id]/mieterportal/+page.server';
import { load as overview } from './+page.server';
import { GET as receipt } from './abrechnungen/[id]/belege/[documentId]/+server';
import { actions, load } from './abrechnungen/[id]/details/+page.server';

const storage = { current: memoryStorage() };
vi.mock('#lib/server/storage/index.ts', async (original) => ({
	...(await original<typeof import('#lib/server/storage/index.ts')>()),
	getStorage: async () => storage.current
}));

let db: Database;
let token: string;
let leaseId: string;
let statementId: string;
let resultId: string;
let itemId: string;
let excludedId: string;
let documentId: string;
let propertyId: string;
const approval = { lateApprovalJustified: false, note: null };
const today = '2026-03-01';

async function upload(costItemId: string, name: string, assigned = false) {
	const file = await storeDocument(db, contextA, {
		name,
		mimeType: 'application/pdf',
		bytes: new TextEncoder().encode('%PDF-1.7'),
		links: { costItemId, propertyId, leaseId: assigned ? leaseId : null }
	});
	if (!file.ok) throw new Error(file.reason);
	return file.id;
}

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date('2026-03-01T10:00:00Z'));
	db = await testDatabase();
	storage.current = memoryStorage();
	const unit = await seedUnit(db, 'a');
	propertyId = unit.propertyId;
	leaseId = await seedLease(db, 'a', unit.unitId, {
		operatingCostPrepayment: 1000,
		heatingCostPrepayment: 0
	});
	({ token } = await createPortalLink(db, contextA, (await getLease(db, 'a', leaseId))!));
	itemId = await seedCostItem(db, 'a', propertyId, { description: 'Grundsteuerbescheid' });
	excludedId = await seedCostItem(db, 'a', propertyId, { description: 'Intern', allocable: false });
	documentId = await upload(itemId, 'Bescheid.pdf');
	const draft = await createStatement(db, contextA, {
		propertyId,
		periodStart: '2025-01-01',
		periodEnd: '2025-12-31'
	});
	if (!draft.ok) throw new Error(draft.message);
	statementId = draft.id;
	expect(await approveStatement(db, contextA, statementId, approval)).toMatchObject({ ok: true });
	const [result] = await db.select().from(statementResults);
	resultId = result.id;
});

afterEach(() => vi.useRealTimers());

type Handler = (event: never) => unknown;
const guest = (
	handler: Handler,
	form?: Record<string, string>,
	params?: Record<string, string>,
	url?: string
) =>
	outcome(() =>
		handler(
			routeEvent(db, {
				user: null,
				params: { token, id: resultId, documentId, ...params },
				form,
				url
			})
		)
	);
const owner = (handler: Handler, form: Record<string, string>, id = leaseId) =>
	outcome(() => handler(routeEvent(db, { params: { id }, form })));
const inquiry = (kind = 'question') => ({
	kind,
	itemId,
	reporter: 'Lena',
	message: 'Bitte prüfen Sie die Höhe.'
});
const release = () => owner(landlord.receipt, { resultId, documentId, shared: '1' });
const deliver = () => setDelivered(db, contextA, statementId, leaseId, today);

describe('delivered statements in the tenant portal', () => {
	it('exposes inquiries on request, publishes one reply and gates receipt access through the landlord API', async () => {
		const api = (name: string, args: Record<string, unknown> = {}) =>
			runOperation(
				db,
				{ user: ownerA, scope: 'write', keyId: 'owner' },
				operationByName.get(name)!,
				{ id: leaseId, ...args }
			);
		const share = { resultId, documentId, shared: true };
		await expect(api('share_statement_receipt', share)).rejects.toMatchObject({ status: 404 });
		await deliver();
		await guest(actions.default, inquiry('inspection'));
		const [entry] = await db.select().from(statementInquiries);
		const leaseDocument = await upload(itemId, 'Vertrag.pdf', true);
		const overview = await api('get_tenant_portal');
		expect(overview).toMatchObject({
			documents: [{ id: leaseDocument, name: 'Vertrag.pdf', shared: false, fromTenant: false }],
			statements: [
				{ id: resultId, openInquiries: 1, receipts: [{ id: documentId, shared: false }] }
			]
		});
		expect(JSON.stringify(overview)).not.toContain(inquiry().message);
		expect(JSON.stringify(overview)).not.toMatch(/storageKey|uploadedBy|tokenHash/);
		const detail = await api('get_tenant_portal', { includeInquiries: true });
		expect(detail).toMatchObject({
			statements: [{ inquiries: [{ id: entry.id, ...inquiry('inspection') }] }]
		});
		expect(JSON.stringify(detail)).not.toContain(token);
		const otherId = await seedLease(db, 'a', (await seedUnit(db, 'a')).unitId);
		const answer = { inquiryId: entry.id, reply: 'Wir prüfen den Bescheid.' };
		await expect(api('reply_to_tenant_inquiry', { ...answer, id: otherId })).rejects.toMatchObject({
			status: 409
		});
		await expect(
			api('reply_to_tenant_inquiry', { ...answer, reply: 'a'.repeat(2001) })
		).rejects.toMatchObject({ status: 400 });
		await api('reply_to_tenant_inquiry', answer);
		await expect(
			api('reply_to_tenant_inquiry', { ...answer, reply: 'Ersatz' })
		).rejects.toMatchObject({ status: 409 });
		expect(await guest(load)).toMatchObject({
			data: { statement: { inquiries: [{ reply: answer.reply }] } }
		});
		await expect(api('share_statement_receipt', { ...share, id: otherId })).rejects.toMatchObject({
			status: 404
		});
		expect(await api('share_statement_receipt', share)).toEqual(share);
		expect(await guest(receipt)).toMatchObject({ data: expect.any(Response) });
		expect(await api('get_tenant_portal')).toMatchObject({
			statements: [{ openInquiries: 0, receipts: [{ shared: true }] }]
		});
		await api('share_statement_receipt', { ...share, shared: false });
		expect(await guest(receipt)).toMatchObject({ error: 404 });
	});

	it('requires a grant on the delivered result even when only an additional link matches', async () => {
		await deliver();
		await updateDocumentLinks(db, contextA, documentId, {
			propertyId,
			costItemIds: [excludedId, itemId]
		});
		expect(await guest(receipt)).toMatchObject({ error: 404 });
		expect(await listPortalStatements(db, 'a', leaseId)).toMatchObject([
			{ receipts: [{ id: documentId, shared: false }] }
		]);
		await release();
		expect(await guest(load)).toMatchObject({
			data: { statement: { lines: [{ itemId, receipts: [{ id: documentId }] }] } }
		});
		expect(await guest(receipt)).toMatchObject({ data: expect.any(Response) });
		expect(await db.select().from(statementReceiptShares)).toMatchObject([{ costItemId: itemId }]);
		await updateDocumentLinks(db, contextA, documentId, { propertyId, costItemId: excludedId });
		expect(await guest(receipt)).toMatchObject({ error: 404 });
		expect(await db.select().from(statementReceiptShares)).toEqual([]);
	});

	it('rejects unknown links, undelivered statements and other leases, including direct submissions and downloads', async () => {
		expect(await guest(load)).toMatchObject({ error: 404 });
		expect(await guest(actions.default, inquiry())).toMatchObject({ error: 404 });
		expect(await guest(receipt)).toMatchObject({ error: 404 });
		expect(await release()).toMatchObject({ error: 404 });
		await deliver();
		await release();
		const otherId = await seedLease(db, 'a', (await seedUnit(db, 'a')).unitId);
		const other = await createPortalLink(db, contextA, (await getLease(db, 'a', otherId))!);
		const unavailable: Record<string, string>[] = [
			{ token: 'expired' },
			{ token: other.token },
			{ id: 'missing' }
		];
		for (const params of unavailable) {
			expect(await guest(load, undefined, params)).toMatchObject({ error: 404 });
			expect(await guest(actions.default, inquiry(), params)).toMatchObject({ error: 404 });
			expect(await guest(receipt, undefined, params)).toMatchObject({ error: 404 });
		}
		expect(await listPortalStatements(db, 'b', leaseId)).toEqual([]);
		expect(await setReceiptShared(db, contextB, leaseId, resultId, documentId, true)).toBe(
			'missing'
		);
		expect(await db.select().from(statementInquiries)).toEqual([]);
	});

	it('links a named objection to the frozen line, reminds even without a bank account and preserves the first answer', async () => {
		await deliver();
		const before = await db.select().from(statementResults);
		const sent = await guest(actions.default, inquiry('objection'));
		const [entry] = await db.select().from(statementInquiries);
		expect(sent).toEqual({
			redirect: `/mieterportal/${token}/abrechnungen/${resultId}/details?eingang=${entry.id}#nachrichten`
		});
		expect(await guest(load, undefined, {}, `/?eingang=${entry.id}`)).toMatchObject({
			data: {
				sent: entry.id,
				statement: {
					label: '2025',
					lines: [{ itemId, amount: 60000, receipts: [] }],
					inquiries: [{ ...inquiry('objection'), reply: null }]
				}
			}
		});
		// The ledger also needs review because no rent payments have been recorded.
		const ledger = { kind: 'arrears', href: '/mietkonto?filter=rueckstaende' };
		expect(await outcome(() => tasks(routeEvent(db)))).toMatchObject({
			data: {
				reminders: [
					{
						title: expect.stringContaining('Einwendung'),
						href: `/vertraege/${leaseId}/mieterportal#abrechnungen`
					},
					ledger
				]
			}
		});
		expect(await countOpenInquiries(db, 'b')).toEqual([]);
		expect(await listPortalStatements(db, 'a', leaseId)).toMatchObject([
			{ inquiries: [{ line: { itemId, amount: 60000 } }] }
		]);
		const answer = { inquiryId: entry.id, reply: 'Wir prüfen den Bescheid.' };
		expect(await owner(landlord.reply, answer, 'wrong-lease')).toMatchObject({ fail: 409 });
		expect(await owner(landlord.reply, answer)).toEqual({ data: { replied: entry.id } });
		expect(await owner(landlord.reply, { ...answer, reply: 'Ersatz' })).toMatchObject({
			fail: 409
		});
		expect(await countOpenInquiries(db, 'a')).toEqual([]);
		expect(await outcome(() => tasks(routeEvent(db)))).toMatchObject({
			data: { reminders: [ledger] }
		});
		expect(await guest(load)).toMatchObject({
			data: { statement: { inquiries: [{ reply: answer.reply, repliedAt: expect.any(Date) }] } }
		});
		expect(await db.select().from(statementResults)).toEqual(before);
		const log = await db.select().from(auditLog).where(eq(auditLog.entityId, entry.id));
		expect(log.map((row) => row.action).sort()).toEqual(['create', 'update']);
		expect(JSON.stringify(log)).not.toContain(inquiry().message);
	});

	it('shows replies and releases made after expiry if the lease is extended, unless the link was revoked', async () => {
		await deliver();
		await guest(actions.default, inquiry('inspection'));
		const [entry] = await db.select().from(statementInquiries);
		const setEnd = (endDate: string | null) =>
			db.update(leases).set({ endDate }).where(eq(leases.id, leaseId));
		await setEnd('2025-12-31');
		vi.setSystemTime(new Date('2027-01-01T10:00:00Z'));
		const reply = 'Die Belege liegen zur Einsicht bereit.';
		await owner(landlord.reply, { inquiryId: entry.id, reply });
		await release();
		expect(await guest(load)).toMatchObject({ error: 404 });
		expect(await guest(receipt)).toMatchObject({ error: 404 });

		await setEnd(null);
		expect(await guest(load)).toMatchObject({
			data: { statement: { inquiries: [{ reply }], lines: [{ receipts: [{ id: documentId }] }] } }
		});
		await setEnd('2025-12-31');
		expect(await owner(landlord.revoke, {})).toEqual({ data: { revoked: true } });
		await setEnd(null);
		expect(await guest(load)).toMatchObject({ error: 404 });
		expect(await guest(receipt)).toMatchObject({ error: 404 });
	});

	it('never exposes a private file name, even on an allocated item, and rechecks every download', async () => {
		await deliver();
		const privateFile = await upload(excludedId, 'Intern.pdf');
		const assigned = await upload(itemId, 'Vertrag.pdf', true);
		const second = await upload(itemId, 'Weitere.pdf');
		const hidden = JSON.stringify(await guest(load));
		for (const text of [
			'Intern',
			'Bescheid.pdf',
			documentId,
			'Vertrag.pdf',
			'Weitere.pdf',
			'warnings',
			'excluded'
		])
			expect(hidden).not.toContain(text);
		for (const id of [privateFile, assigned]) {
			expect(await setReceiptShared(db, contextA, leaseId, resultId, id, true)).toBe('missing');
		}
		expect(await guest(receipt)).toMatchObject({ error: 404 });
		expect(await release()).toEqual({ data: { receipt: documentId, resultId } });
		expect(await setReceiptShared(db, contextA, leaseId, resultId, documentId, true)).toBe(
			'unchanged'
		);
		await release();
		expect(await db.select().from(statementReceiptShares)).toHaveLength(1);
		expect(await guest(receipt, undefined, { documentId: second })).toMatchObject({ error: 404 });
		// Saving the existing assignment in Dokumente keeps the grant.
		await updateDocumentLinks(db, contextA, documentId, { propertyId, costItemId: itemId });
		await updateDocumentLinks(
			db,
			contextA,
			documentId,
			{ propertyId, costItemId: itemId },
			'Interner Vermerk'
		);
		expect(JSON.stringify(await guest(load))).not.toContain('Interner Vermerk');
		const opened = (await guest(receipt)) as { data: Response };
		expect(opened.data).toBeInstanceOf(Response);
		expect(opened.data.headers.get('Cache-Control')).toBe('private, no-store');
		expect(await opened.data.text()).toBe('%PDF-1.7');
		expect(await guest(load)).toMatchObject({
			data: { statement: { lines: [{ receipts: [{ id: documentId, name: 'Bescheid.pdf' }] }] } }
		});
		expect(await owner(landlord.receipt, { resultId, documentId, shared: '0' })).toMatchObject({
			data: { receipt: documentId }
		});
		expect(await guest(receipt)).toMatchObject({ error: 404 });
		await release();
		await updateDocumentLinks(db, contextA, documentId, { costItemId: excludedId });
		await updateDocumentLinks(db, contextA, documentId, { costItemId: itemId });
		expect(await guest(receipt)).toMatchObject({ error: 404 });
		await release();
		await deleteDocument(db, contextA, documentId);
		expect(await db.select().from(statementReceiptShares)).toEqual([]);
		expect(await integrityProblems(db)).toEqual([]);
	});

	it('shows the remaining claim after late delivery separately from the original calculation', async () => {
		vi.setSystemTime(new Date('2027-01-03T10:00:00Z'));
		expect(await setDelivered(db, contextA, statementId, leaseId, '2027-01-02')).toMatchObject({
			ok: false
		});
		const delivery = await setDelivered(db, contextA, statementId, leaseId, '2027-01-02', true);
		// Twelve unpaid €10 prepayments remain in the claim.
		expect(delivery).toEqual({ ok: true, reversed: 48000 });
		expect(await guest(overview)).toMatchObject({
			data: { view: { statements: [{ claim: 12000, superseded: false }] } }
		});
		expect(await guest(load)).toMatchObject({
			data: { statement: { balance: 60000, claim: 12000, superseded: false } }
		});
		expect(await setDelivered(db, contextA, statementId, leaseId, '2026-12-30', true)).toEqual({
			ok: true,
			reversed: -48000
		});
		expect(await guest(overview)).toMatchObject({
			data: { view: { statements: [{ claim: 60000 }] } }
		});
		expect(await guest(load)).toMatchObject({
			data: { statement: { balance: 60000, claim: 60000 } }
		});
		expect(await integrityProblems(db)).toEqual([]);
	});

	it('keeps messages and releases with their version through correction, export and restore', async () => {
		await deliver();
		await release();
		await guest(actions.default, { ...inquiry('inspection'), itemId: '' });
		const correction = await createCorrection(db, contextA, statementId);
		if (!correction.ok) throw new Error(correction.message);
		expect(await approveStatement(db, contextA, correction.id, approval)).toMatchObject({
			ok: true
		});
		expect(await guest(load)).toMatchObject({ data: { statement: { superseded: false } } });
		await setDelivered(db, contextA, correction.id, leaseId, today);
		expect(await guest(load)).toMatchObject({ data: { statement: { superseded: true } } });
		expect(await guest(overview)).toMatchObject({
			data: { view: { statements: [{ claim: 60000, superseded: false }, { superseded: true }] } }
		});
		const [row] = await db
			.select()
			.from(statementResults)
			.where(eq(statementResults.statementId, correction.id));
		expect(await guest(load, undefined, { id: row.id })).toMatchObject({
			data: {
				statement: {
					label: '2025 (Korrektur 1)',
					lines: [{ receipts: [] }],
					inquiries: []
				}
			}
		});
		expect(await guest(receipt, undefined, { id: row.id })).toMatchObject({ error: 404 });
		let json = '';
		for await (const part of exportJson(db, 'a')) json += part;
		const target = await testDatabase();
		expect(await restoreExport(target, contextB, JSON.parse(json))).toMatchObject({ ok: true });
		expect(await listPortalStatements(target, 'b', leaseId)).toMatchObject([
			{ superseded: false, receipts: [{ shared: false }], inquiries: [] },
			{
				superseded: true,
				receipts: [{ shared: true }],
				inquiries: [{ itemId: null, kind: 'inspection' }]
			}
		]);
		expect(await integrityProblems(target)).toEqual([]);
		await resetAccount(target, contextB);
		expect(await target.select().from(statementInquiries)).toEqual([]);
		expect(await target.select().from(statementReceiptShares)).toEqual([]);
	});

	it('validates message type, fields, line membership, replies and outstanding count', async () => {
		await deliver();
		expect(
			await guest(actions.default, { kind: 'bogus', reporter: ' ', message: '' })
		).toMatchObject({
			fail: 400,
			data: {
				errors: {
					kind: expect.any(String),
					itemId: expect.any(String),
					reporter: expect.any(String),
					message: expect.any(String)
				}
			}
		});
		expect(
			await guest(actions.default, {
				...inquiry(),
				reporter: 'x'.repeat(101),
				message: 'y'.repeat(2001)
			})
		).toMatchObject({
			fail: 400,
			data: { errors: { reporter: expect.any(String), message: expect.any(String) } }
		});
		expect(await guest(actions.default, { ...inquiry(), itemId: excludedId })).toMatchObject({
			fail: 400,
			data: { errors: { itemId: expect.any(String) } }
		});
		expect(await owner(landlord.receipt, {})).toMatchObject({ error: 400 });
		expect(await owner(landlord.reply, {})).toMatchObject({ error: 400 });
		expect(await owner(landlord.reply, { inquiryId: 'one', reply: '  ' })).toMatchObject({
			fail: 400
		});
		for (let i = 0; i < MAX_OPEN_INQUIRIES; i++) {
			await db.insert(statementInquiries).values({
				accountId: 'a',
				resultId,
				itemId,
				kind: 'question',
				message: String(i),
				reporter: 'Lena'
			});
		}
		expect(await guest(actions.default, inquiry())).toMatchObject({ fail: 429 });
	});

	it.each(['unlink', 'delete', 'move'])(
		'revokes the file grant on %s of an additional item and keeps other grants',
		async (action) => {
			await deliver();
			const otherFile = await upload(itemId, 'Andere.pdf');
			expect(
				await updateDocumentLinks(db, contextA, documentId, {
					propertyId,
					costItemIds: [itemId, excludedId]
				})
			).toEqual({ ok: true });
			await release();
			await setReceiptShared(db, contextA, leaseId, resultId, otherFile, true);
			expect(await guest(receipt)).toMatchObject({ data: expect.any(Response) });
			if (action === 'unlink') {
				expect(
					await updateDocumentLinks(db, contextA, documentId, {
						propertyId,
						costItemIds: [itemId]
					})
				).toEqual({ ok: true });
			} else if (action === 'delete') {
				expect(await deleteCostItem(db, contextA, excludedId)).toBe('deleted');
			} else {
				const other = await seedUnit(db, 'a');
				const item = (await getCostItem(db, 'a', excludedId))!;
				expect(
					await updateCostItem(db, contextA, excludedId, {
						...item,
						propertyId: other.propertyId
					})
				).toEqual({ ok: true });
			}
			expect(await guest(receipt)).toMatchObject({ error: 404 });
			expect(await db.select().from(statementReceiptShares)).toMatchObject([
				{ documentId: otherFile }
			]);
			expect(await guest(receipt, undefined, { documentId: otherFile })).toMatchObject({
				data: expect.any(Response)
			});
			await release();
			expect(await guest(receipt)).toMatchObject({ data: expect.any(Response) });
		}
	);

	it('revokes receipt shares when a cost item moves to another property, even if moved back', async () => {
		await deliver();
		await release();
		const other = await seedUnit(db, 'a', { name: 'Hof 2' });
		const item = (await getCostItem(db, 'a', itemId))!;
		const base = {
			categoryId: item.categoryId,
			allocationKeyId: item.allocationKeyId,
			billingCircleId: null,
			description: item.description,
			supplier: item.supplier,
			invoiceDate: item.invoiceDate,
			periodStart: item.periodStart,
			periodEnd: item.periodEnd,
			amount: item.amount,
			allocable: item.allocable,
			fuel: item.fuel,
			fuelKwh: item.fuelKwh,
			co2Kg: item.co2Kg,
			co2Cost: item.co2Cost,
			associationTotal: item.associationTotal,
			associationKey: item.associationKey,
			associationKeyTotal: item.associationKeyTotal,
			associationKeyShare: item.associationKeyShare,
			taxRelief: item.taxRelief,
			laborCost: item.laborCost
		};
		expect(
			await updateCostItem(db, contextA, itemId, { ...base, propertyId: other.propertyId })
		).toEqual({ ok: true });
		expect(await db.select().from(statementReceiptShares)).toEqual([]);
		expect(await updateCostItem(db, contextA, itemId, { ...base, propertyId })).toEqual({
			ok: true
		});
		expect(await guest(receipt)).toMatchObject({ error: 404 });
	});

	it('supports multi-turn threads, reopens inquiries under Aufgaben, preserves legacy replies and enforces thread caps', async () => {
		await deliver();
		await db.update(users).set({ name: 'Anna Vermieterin' }).where(eq(users.id, ownerA.id));
		await guest(actions.default, inquiry('question'));
		const [entry] = await db.select().from(statementInquiries);
		expect(await owner(landlord.reply, { inquiryId: entry.id, reply: 'Erste Antwort.' })).toEqual({
			data: { replied: entry.id }
		});
		expect(await countOpenInquiries(db, 'a')).toEqual([]);
		expect(await guest(load)).toMatchObject({
			data: {
				statement: {
					inquiries: [
						{
							id: entry.id,
							reply: 'Erste Antwort.',
							repliedAt: expect.any(Date),
							messages: [
								{ sender: 'landlord', authorName: 'Anna Vermieterin', body: 'Erste Antwort.' }
							],
							canFollowUp: true
						}
					]
				}
			}
		});

		// Tenant posts a follow-up: inquiry reopens under Aufgaben and keeps prior reply intact.
		const followUp = {
			inquiryId: entry.id,
			reporter: 'Lena',
			message: 'Vielen Dank, können Sie noch den Bescheid erläutern?'
		};
		expect(await guest(actions.default, followUp)).toEqual({
			redirect: `/mieterportal/${token}/abrechnungen/${resultId}/details?nachfrage=${entry.id}#anliegen-${entry.id}`
		});
		expect(await countOpenInquiries(db, 'a')).toEqual([{ leaseId, kind: 'question', count: 1 }]);
		expect(await guest(load, undefined, {}, `/?nachfrage=${entry.id}`)).toMatchObject({
			data: {
				sentFollowUp: entry.id,
				statement: {
					inquiries: [
						{
							id: entry.id,
							reply: 'Erste Antwort.',
							repliedAt: null,
							messages: [
								{ sender: 'landlord', body: 'Erste Antwort.' },
								{ sender: 'tenant', authorName: 'Lena', body: followUp.message }
							]
						}
					]
				}
			}
		});

		// Landlord can reply again once reopened, using display name (never login email).
		await db.update(users).set({ name: '' }).where(eq(users.id, ownerA.id));
		expect(await owner(landlord.reply, { inquiryId: entry.id, reply: 'Zweite Antwort.' })).toEqual({
			data: { replied: entry.id }
		});
		expect(await countOpenInquiries(db, 'a')).toEqual([]);
		const [afterSecond] = await db
			.select()
			.from(statementInquiries)
			.where(eq(statementInquiries.id, entry.id));
		expect(afterSecond.reply).toBe('Zweite Antwort.');
		const apiDetail = (await runOperation(
			db,
			{ user: ownerA, scope: 'read', keyId: 'owner' },
			operationByName.get('get_tenant_portal')!,
			{ id: leaseId, includeInquiries: true }
		)) as { statements: { inquiries: { messages: { authorName: string; body: string }[] }[] }[] };
		const thread = apiDetail.statements[0].inquiries[0].messages;
		expect(thread.map((msg) => msg.body)).toEqual([
			'Erste Antwort.',
			followUp.message,
			'Zweite Antwort.'
		]);
		expect(thread[2].authorName).toBe('Vermieter');

		// Export + restore retains threaded messages cleanly and preserves integrity.
		let json = '';
		for await (const part of exportJson(db, 'a')) json += part;
		const target = await testDatabase();
		expect(await restoreExport(target, contextB, JSON.parse(json))).toMatchObject({ ok: true });
		expect(await target.select().from(statementInquiryMessages)).toHaveLength(3);
		expect(await integrityProblems(target)).toEqual([]);

		// Legacy single-reply inquiry (no message rows yet) reads cleanly and backfills on follow-up.
		const legacyId = crypto.randomUUID();
		await db.insert(statementInquiries).values({
			id: legacyId,
			accountId: 'a',
			resultId,
			itemId,
			kind: 'objection',
			reporter: 'Max',
			message: 'Alte Frage',
			reply: 'Alte Antwort',
			repliedAt: new Date('2026-03-01T09:00:00Z')
		});
		const legacyView = (await listPortalStatements(db, 'a', leaseId))[0].inquiries.find(
			(item) => item.id === legacyId
		)!;
		expect(legacyView.messages).toMatchObject([
			{ sender: 'landlord', authorName: 'Vermieter', body: 'Alte Antwort' }
		]);
		expect(
			await guest(actions.default, { inquiryId: legacyId, reporter: 'Max', message: 'Nachfrage' })
		).toMatchObject({ redirect: expect.stringContaining(`nachfrage=${legacyId}`) });
		const legacyThread = (
			await db
				.select()
				.from(statementInquiryMessages)
				.where(eq(statementInquiryMessages.inquiryId, legacyId))
		).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
		expect(legacyThread.map((msg) => [msg.sender, msg.body])).toEqual([
			['landlord', 'Alte Antwort'],
			['tenant', 'Nachfrage']
		]);

		// Validation errors and thread cap leave the last slot for a closing landlord reply.
		expect(
			await guest(actions.default, { inquiryId: entry.id, reporter: ' ', message: '' })
		).toMatchObject({
			fail: 400,
			data: { followUp: true, inquiryId: entry.id, errors: { reporter: expect.any(String) } }
		});
		expect(
			await guest(actions.default, { inquiryId: 'missing', reporter: 'Lena', message: 'Hallo' })
		).toMatchObject({ error: 404 });
		const remaining = MAX_INQUIRY_MESSAGES - 2 - thread.length;
		for (let i = 0; i < remaining; i++) {
			await db.insert(statementInquiryMessages).values({
				accountId: 'a',
				inquiryId: entry.id,
				sender: 'tenant',
				authorName: 'Lena',
				body: `Follow-up ${i}`
			});
		}
		expect(
			await guest(actions.default, { inquiryId: entry.id, reporter: 'Lena', message: 'Zu viel' })
		).toMatchObject({ fail: 429, data: { followUp: true, inquiryId: entry.id } });

		// Reopening an answered inquiry respects MAX_OPEN_INQUIRIES.
		const answeredId = crypto.randomUUID();
		await db.insert(statementInquiries).values({
			id: answeredId,
			accountId: 'a',
			resultId,
			itemId,
			kind: 'question',
			reporter: 'Max',
			message: 'Beantwortet',
			reply: 'Erledigt',
			repliedAt: new Date('2026-04-01T09:00:00Z')
		});
		for (let i = 0; i < MAX_OPEN_INQUIRIES; i++) {
			await db.insert(statementInquiries).values({
				accountId: 'a',
				resultId,
				itemId,
				kind: 'question',
				reporter: 'Lena',
				message: `Offen ${i}`
			});
		}
		expect(
			await guest(actions.default, {
				inquiryId: answeredId,
				reporter: 'Max',
				message: 'Noch eine Nachfrage'
			})
		).toMatchObject({
			fail: 429,
			data: {
				followUp: true,
				inquiryId: answeredId,
				errors: { message: expect.stringContaining('viele Anliegen') }
			}
		});
		expect(
			await db
				.select()
				.from(statementInquiryMessages)
				.where(eq(statementInquiryMessages.inquiryId, answeredId))
		).toEqual([]);
	});

	it('writes message, audit row and inquiry update atomically once per open turn', async () => {
		await deliver();
		await guest(actions.default, inquiry('question'));
		const [entry] = await db.select().from(statementInquiries);
		const [first, second] = await Promise.all([
			owner(landlord.reply, { inquiryId: entry.id, reply: 'Erste Antwort.' }),
			owner(landlord.reply, { inquiryId: entry.id, reply: 'Zweite Antwort.' })
		]);
		expect([first, second].filter((res) => !('fail' in res))).toHaveLength(1);
		expect([first, second].filter((res) => 'fail' in res)).toHaveLength(1);
		expect(
			await db
				.select()
				.from(statementInquiryMessages)
				.where(eq(statementInquiryMessages.inquiryId, entry.id))
		).toHaveLength(1);
		const updates = (
			await db.select().from(auditLog).where(eq(auditLog.entityId, entry.id))
		).filter((row) => row.action === 'update');
		expect(updates).toHaveLength(1);
	});
});
