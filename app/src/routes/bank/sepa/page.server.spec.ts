import { describe, expect, it } from 'vitest';
import { PAIN_001_NAMESPACE, PAIN_008_NAMESPACE } from '#lib/domain/sepa-xml.ts';
import { bankAccounts } from '#lib/server/db/schema.ts';
import { outcome, ownerA, routeEvent, testDatabase } from '#lib/server/testing.ts';
import { load } from './+page.server';
import { POST } from './export/+server';

const LANDLORD_IBAN = 'DE89370400440532013000';
const TENANT_IBAN = 'DE02120300000000202051';

describe('/bank/sepa and POST /bank/sepa/export', () => {
	it('restricts bank IBAN data and SEPA XML downloads to account owners', async () => {
		const db = await testDatabase();
		const bankAccountId = crypto.randomUUID();
		await db.insert(bankAccounts).values({
			id: bankAccountId,
			accountId: 'a',
			name: 'Mietkonto',
			holder: 'Anna Vermieter',
			iban: LANDLORD_IBAN
		});

		const manager = { ...ownerA, role: 'manager' as const };
		const denied = await load(
			routeEvent(db, { url: '/bank/sepa', user: manager }) as Parameters<typeof load>[0]
		);
		expect(denied).toMatchObject({ ownerOnly: true, context: null });

		const allowed = await load(
			routeEvent(db, { url: '/bank/sepa?art=lastschrift' }) as Parameters<typeof load>[0]
		);
		expect(allowed).toMatchObject({ ownerOnly: false, mode: 'debit' });

		const creditForm = {
			kind: 'credit',
			bankAccountId,
			executionDate: '2027-01-05',
			selected: ['row-1'],
			'name:row-1': 'Max Müller',
			'iban:row-1': TENANT_IBAN,
			'amount:row-1': '150,00',
			'purpose:row-1': 'Guthaben 2026'
		};

		expect(
			await outcome(() =>
				POST(routeEvent(db, { url: '/bank/sepa/export', user: manager, form: creditForm }))
			)
		).toMatchObject({ error: 403 });

		const creditRes = await POST(
			routeEvent(db, {
				url: '/bank/sepa/export',
				form: { ...creditForm, 'bic:row-1': 'INVALID' }
			})
		);
		expect(creditRes.headers.get('Content-Type')).toBe('application/xml; charset=utf-8');
		const creditXml = await creditRes.text();
		expect(creditXml).toContain(PAIN_001_NAMESPACE);
		expect(creditXml).not.toContain('INVALID');

		const debitForm = {
			kind: 'debit',
			bankAccountId,
			executionDate: '2027-01-05',
			creditorId: 'DE98ZZZ09999999999',
			sequenceType: 'RCUR',
			selected: ['lease-1'],
			'name:lease-1': 'Max Müller',
			'iban:lease-1': TENANT_IBAN,
			'amount:lease-1': '950,00',
			'mandateId:lease-1': 'MK-001',
			'mandateDate:lease-1': '2025-01-01',
			'purpose:lease-1': 'Miete Januar 2027'
		};

		const debitRes = await POST(routeEvent(db, { url: '/bank/sepa/export', form: debitForm }));
		expect(debitRes.headers.get('Content-Type')).toBe('application/xml; charset=utf-8');
		expect(await debitRes.text()).toContain(PAIN_008_NAMESPACE);

		const badKind = {
			kind: 'unknown',
			bankAccountId,
			executionDate: '2027-01-05',
			selected: ['x']
		};
		expect(
			await outcome(() => POST(routeEvent(db, { url: '/bank/sepa/export', form: badKind })))
		).toMatchObject({ error: 400 });

		expect(
			await outcome(() =>
				POST(
					routeEvent(db, {
						url: '/bank/sepa/export',
						form: { ...debitForm, sequenceType: 'BAD' }
					})
				)
			)
		).toMatchObject({ error: 400 });

		expect(
			await outcome(() =>
				POST(
					routeEvent(db, {
						url: '/bank/sepa/export',
						form: { ...debitForm, 'mandateDate:lease-1': 'not-a-date' }
					})
				)
			)
		).toMatchObject({ error: 400 });

		expect(
			await outcome(() =>
				POST(
					routeEvent(db, {
						url: '/bank/sepa/export',
						form: { ...creditForm, bankAccountId: '' }
					})
				)
			)
		).toMatchObject({ error: 400 });

		expect(
			await outcome(() =>
				POST(
					routeEvent(db, {
						url: '/bank/sepa/export',
						form: { ...creditForm, 'amount:row-1': '0' }
					})
				)
			)
		).toMatchObject({ error: 400 });

		const defaultSeqDebit = { ...debitForm } as Record<string, string | string[]>;
		delete defaultSeqDebit.sequenceType;
		const defaultSeqRes = await POST(
			routeEvent(db, { url: '/bank/sepa/export', form: defaultSeqDebit })
		);
		expect(await defaultSeqRes.text()).toContain('<SeqTp>RCUR</SeqTp>');

		for (const form of [
			{ ...creditForm, executionDate: 'invalid' },
			{ ...creditForm, selected: [] },
			{ ...creditForm, 'name:row-1': '' },
			{ ...creditForm, 'iban:row-1': 'DE00' },
			{ ...debitForm, 'name:lease-1': '' },
			{ ...debitForm, 'amount:lease-1': '0' },
			{ ...debitForm, 'iban:lease-1': 'DE00' }
		]) {
			expect(
				await outcome(() => POST(routeEvent(db, { url: '/bank/sepa/export', form })))
			).toMatchObject({ error: 400 });
		}
	});
});
