import { describe, expect, it } from 'vitest';
import {
	buildCertificate,
	certificateFilename,
	certificateKindFromSlug,
	type CertificateInput
} from './certificates';

const base: Omit<CertificateInput, 'kind'> = {
	issueDate: '2027-01-02',
	landlord: {
		name: 'Erika Vermieter',
		street: 'Musterstraße 1',
		postalCode: '10115',
		city: 'Berlin',
		complete: true
	},
	recipient: ['Herr Max Müller', 'Lindenstraße 4', '10117 Berlin'],
	property: {
		name: 'Lindenstraße 4',
		street: 'Lindenstraße 4',
		postalCode: '10117',
		city: 'Berlin',
		unitName: 'Wohnung 2',
		floor: '2. OG links',
		extraUnitNames: ['Stellplatz 1']
	},
	startDate: '2024-01-01',
	endDate: '2026-12-31',
	terminatedAt: '2026-09-20',
	terminatedBy: 'tenant',
	tenants: [
		{ name: 'Max Müller', joinedOn: null, leftOn: null },
		{ name: 'Anna Beispiel', joinedOn: null, leftOn: null }
	],
	hasDeposit: true,
	filenameLabel: 'Müller, Beispiel'
};

describe('certificateKindFromSlug', () => {
	it('maps known slugs and rejects unknown values', () => {
		expect(certificateKindFromSlug('wohnungsgeber')).toBe('wohnungsgeber');
		expect(certificateKindFromSlug('mietschuldenfreiheit')).toBe('mietschuldenfreiheit');
		expect(certificateKindFromSlug('kuendigung')).toBe('kuendigung');
		expect(certificateKindFromSlug('andere')).toBeNull();
	});
});

describe('certificateFilename', () => {
	it('builds German file names for all certificate types and modes', () => {
		expect(certificateFilename('wohnungsgeber', 'Müller', '2027-01-02', 'einzug')).toBe(
			'Wohnungsgeberbestätigung Einzug Müller 02.01.2027.pdf'
		);
		expect(certificateFilename('wohnungsgeber', 'Müller', '2027-01-02', 'auszug')).toBe(
			'Auszugsbestätigung Müller 02.01.2027.pdf'
		);
		expect(certificateFilename('mietschuldenfreiheit', '', '2027-01-02')).toBe(
			'Mietschuldenfreiheitsbescheinigung Mietvertrag 02.01.2027.pdf'
		);
		expect(
			certificateFilename('mietschuldenfreiheit', 'Müller', '2027-01-02', undefined, false)
		).toBe('Zahlungsstand Müller 02.01.2027.pdf');
		expect(certificateFilename('kuendigung', 'Müller', '2027-01-02')).toBe(
			'Kündigungsbestätigung Müller 02.01.2027.pdf'
		);
	});
});

describe('buildCertificate', () => {
	it('builds residential Wohnungsgeberbestätigung for Einzug and voluntary Auszugsbestätigung', () => {
		expect(
			buildCertificate({ ...base, kind: 'wohnungsgeber', leaseKind: 'parking' })
		).toBeUndefined();
		expect(
			buildCertificate({ ...base, kind: 'wohnungsgeber', leaseKind: 'commercial' })
		).toBeUndefined();

		const einzug = buildCertificate({
			...base,
			kind: 'wohnungsgeber',
			leaseKind: 'residential',
			mode: 'einzug',
			moveDate: '2024-01-15',
			personCount: 4
		})!;
		expect(einzug.mode).toBe('einzug');
		expect(einzug.warnings).toEqual([]);
		expect(einzug.letter.subject).toContain('§ 19 Abs. 3 BMG (Einzug)');
		expect(einzug.text).toContain('15.01.2024');
		expect(einzug.text).toContain('§ 17 Abs. 1 BMG');
		expect(einzug.text).toContain(
			'Lindenstraße 4, 10117 Berlin – Wohnung 2, 2. OG links (inkl. Stellplatz 1)'
		);
		expect(einzug.text).toContain(
			'Max Müller\nAnna Beispiel\n______________________________\n______________________________'
		);
		expect(einzug.text).toContain('Der Wohnungsgeber ist zugleich Eigentümer der Wohnung.');
		expect(einzug.letter.closing).not.toContain('(02.01.2027)');
		expect(einzug.text).toContain('Ort, Datum: ______________________________');

		const withOccupants = buildCertificate({
			...base,
			kind: 'wohnungsgeber',
			mode: 'einzug',
			owner: false,
			ownerInfo: 'Hausbesitz GmbH, Parkstr. 9, 10115 Berlin',
			occupants: 'Lisa Müller, Tom Müller\nOma Müller'
		})!;
		expect(withOccupants.text).toContain('Eigentümer: Hausbesitz GmbH, Parkstr. 9, 10115 Berlin');
		expect(withOccupants.text).toContain(
			'Max Müller\nAnna Beispiel\nLisa Müller\nTom Müller\nOma Müller'
		);

		const auszug = buildCertificate({
			...base,
			kind: 'wohnungsgeber',
			mode: 'auszug',
			owner: false,
			endDate: null,
			tenants: [],
			landlord: { ...base.landlord, complete: false, street: null, postalCode: null, city: null }
		})!;
		expect(auszug.mode).toBe('auszug');
		expect(auszug.title).toBe('Auszugsbestätigung');
		expect(auszug.letter.subject).toBe('Auszugsbestätigung');
		expect(auszug.text).not.toContain('§ 19 Abs. 3 BMG');
		expect(auszug.text).not.toContain('§ 17 Abs. 1 BMG');
		expect(auszug.text).toContain('freiwillig');
		expect(auszug.letter.date).toBe('02.01.2027');
		expect(auszug.text).toContain('nicht Eigentümer');
		expect(auszug.warnings).toHaveLength(2);
		expect(auszug.warnings[0]).toContain('Einstellungen → Profil');
		expect(auszug.warnings[1]).toContain('Auszugsdatum');
	});

	it('certifies debt-freedom with § 397 BGB clause, credit label and ledgerStart notice', () => {
		const clean = buildCertificate({
			...base,
			kind: 'mietschuldenfreiheit',
			ledgerStart: '2025-01-01',
			ledger: {
				balance: -20000,
				overdue: 0,
				openSinceDate: null,
				lastPaymentDate: '2026-12-03',
				instalmentActive: false,
				instalmentReview: false,
				asOf: '2027-01-02'
			}
		})!;
		expect(clean.debtFree).toBe(true);
		expect(clean.blocked).toBe(false);
		expect(clean.letter.watermark).toBeUndefined();
		expect(clean.warnings).toEqual([
			'Das Mietkonto wird ab 01.01.2025 geführt (Vertragsbeginn: 01.01.2024).'
		]);
		expect(clean.text).not.toContain('pünktlich');
		expect(clean.text).toContain('§ 397 BGB');
		expect(clean.text).toContain('200,00\u00a0€ Guthaben');
		expect(clean.text).toContain('Mietkonto wird ab 01.01.2025 geführt');
		expect(clean.text).toContain('03.12.2026');
		expect(clean.filename).toContain('Mietschuldenfreiheitsbescheinigung');

		const openEnded = buildCertificate({
			...base,
			kind: 'mietschuldenfreiheit',
			endDate: null,
			tenants: [],
			ledger: {
				balance: 85000,
				overdue: 0,
				openSinceDate: null,
				lastPaymentDate: null,
				instalmentActive: false,
				instalmentReview: false,
				asOf: '2027-01-02'
			}
		})!;
		expect(openEnded.debtFree).toBe(true);
		expect(openEnded.text).toContain('850,00');
		expect(openEnded.text).toContain('unbefristet');
	});

	it('refuses to certify debt-freedom for upcoming leases, arrears or instalment reviews', () => {
		expect(() => buildCertificate({ ...base, kind: 'mietschuldenfreiheit' })).toThrow(
			'requires ledger state'
		);

		const upcoming = buildCertificate({
			...base,
			kind: 'mietschuldenfreiheit',
			startDate: '2027-02-01',
			endDate: null,
			ledger: {
				balance: -50000,
				overdue: 0,
				openSinceDate: null,
				lastPaymentDate: '2027-01-01',
				instalmentActive: false,
				instalmentReview: false,
				asOf: '2027-01-02'
			}
		})!;
		expect(upcoming.debtFree).toBe(false);
		expect(upcoming.blocked).toBe(true);
		expect(upcoming.letter.watermark).toBe('VOR VERTRAGSBEGINN');
		expect(upcoming.filename).toBe('Zahlungsstand Müller, Beispiel 02.01.2027.pdf');
		expect(upcoming.text).toContain('500,00\u00a0€ Guthaben');

		const review = buildCertificate({
			...base,
			kind: 'mietschuldenfreiheit',
			ledger: {
				balance: 120000,
				overdue: 60000,
				openSinceDate: '2026-11-04',
				lastPaymentDate: '2026-10-03',
				instalmentActive: true,
				instalmentReview: true,
				asOf: '2027-01-02'
			}
		})!;
		expect(review.debtFree).toBe(false);
		expect(review.blocked).toBe(true);
		expect(review.letter.watermark).toBe('VORLÄUFIG');
		expect(review.filename).toContain('Zahlungsstand');
		expect(review.warnings[0]).toContain('ungeklärt');
		expect(review.text).toContain('ausdrücklich nicht bescheinigt');

		const arrears = buildCertificate({
			...base,
			kind: 'mietschuldenfreiheit',
			ledger: {
				balance: 160000,
				overdue: 80000,
				openSinceDate: '2026-12-04',
				lastPaymentDate: '2026-11-03',
				instalmentActive: true,
				instalmentReview: false,
				asOf: '2027-01-02'
			}
		})!;
		expect(arrears.debtFree).toBe(false);
		expect(arrears.blocked).toBe(true);
		expect(arrears.letter.watermark).toBe('RÜCKSTAND');
		expect(arrears.warnings).toHaveLength(2);
		expect(arrears.text).toContain('800,00');
		expect(arrears.text).toContain('Gesamtsaldo des Mietkontos');
		expect(arrears.text).toContain('aktive Ratenvereinbarung');

		const activePlan = buildCertificate({
			...base,
			kind: 'mietschuldenfreiheit',
			ledger: {
				balance: 40000,
				overdue: 0,
				openSinceDate: null,
				lastPaymentDate: '2026-12-15',
				instalmentActive: true,
				instalmentReview: false,
				asOf: '2027-01-02'
			}
		})!;
		expect(activePlan.debtFree).toBe(false);
		expect(activePlan.blocked).toBe(true);
		expect(activePlan.letter.watermark).toBe('RATENZAHLUNG');
		expect(activePlan.text).toContain('erst nach vollständiger Tilgung');
	});

	it('builds Kündigungsbestätigung / Vertragsende with § 545/546 BGB clauses and party-specific wording', () => {
		expect(buildCertificate({ ...base, kind: 'kuendigung', endDate: null })).toBeUndefined();

		const tenantNotice = buildCertificate({
			...base,
			kind: 'kuendigung',
			salutation: 'Guten Tag Herr Müller,'
		})!;
		expect(tenantNotice.letter.subject).toBe('Kündigungsbestätigung zum 31.12.2026');
		expect(tenantNotice.text).toContain('Guten Tag Herr Müller,');
		expect(tenantNotice.text).toContain('Ihre Kündigung ist am 20.09.2026 eingegangen.');
		expect(tenantNotice.text).toContain('§ 545 BGB');
		expect(tenantNotice.text).toContain('§ 546 BGB');
		expect(tenantNotice.text).toContain('angemessenen Prüf- und Abrechnungsfrist');
		expect(tenantNotice.text).toContain('freiwillige Auszugsbestätigung');
		expect(tenantNotice.text).not.toContain('§ 19 BMG');
		expect(tenantNotice.text).not.toContain('im System');

		const landlordNotice = buildCertificate({
			...base,
			kind: 'kuendigung',
			terminatedBy: 'landlord',
			leaseKind: 'commercial'
		})!;
		expect(landlordNotice.letter.subject).toBe('Kündigungsbestätigung zum 31.12.2026');
		expect(landlordNotice.text).toContain('aufgrund unserer Kündigung vom 20.09.2026');
		expect(landlordNotice.text).not.toContain('Auszugsbestätigung');

		const tenantNoDate = buildCertificate({
			...base,
			kind: 'kuendigung',
			terminatedBy: 'tenant',
			terminatedAt: null
		})!;
		expect(tenantNoDate.text).toContain('Ihre Kündigung haben wir erhalten.');

		const landlordNoDate = buildCertificate({
			...base,
			kind: 'kuendigung',
			terminatedBy: 'landlord',
			terminatedAt: null
		})!;
		expect(landlordNoDate.text).toContain('aufgrund unserer Kündigung für');

		const fixedTerm = buildCertificate({
			...base,
			kind: 'kuendigung',
			terminatedAt: null,
			terminatedBy: null,
			hasDeposit: false,
			landlord: { ...base.landlord, name: '' }
		})!;
		expect(fixedTerm.title).toBe('Bestätigung des Vertragsendes');
		expect(fixedTerm.letter.subject).toBe('Bestätigung des Vertragsendes zum 31.12.2026');
		expect(fixedTerm.text).toContain('befristeten Mietverhältnisses');
		expect(fixedTerm.text).toContain('keine Kaution hinterlegt');
		expect(fixedTerm.text).not.toContain('im System');
	});
});
