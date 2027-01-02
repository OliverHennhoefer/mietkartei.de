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
			'Wohnungsgeberbestätigung Auszug Müller 02.01.2027.pdf'
		);
		expect(certificateFilename('mietschuldenfreiheit', '', '2027-01-02')).toBe(
			'Mietschuldenfreiheitsbescheinigung Mietvertrag 02.01.2027.pdf'
		);
		expect(certificateFilename('kuendigung', 'Müller', '2027-01-02')).toBe(
			'Kündigungsbestätigung Müller 02.01.2027.pdf'
		);
	});
});

describe('buildCertificate', () => {
	it('builds a Wohnungsgeberbestätigung for Einzug and Auszug', () => {
		const einzug = buildCertificate({ ...base, kind: 'wohnungsgeber', mode: 'einzug' })!;
		expect(einzug.mode).toBe('einzug');
		expect(einzug.warnings).toEqual([]);
		expect(einzug.letter.subject).toContain('§ 19 Abs. 3 BMG (Einzug)');
		expect(einzug.text).toContain('01.01.2024');
		expect(einzug.text).toContain(
			'Lindenstraße 4, 10117 Berlin – Wohnung 2, 2. OG links (inkl. Stellplatz 1)'
		);
		expect(einzug.text).toContain('Max Müller\nAnna Beispiel');
		expect(einzug.text).toContain('Der Wohnungsgeber ist zugleich Eigentümer der Wohnung.');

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
		expect(auszug.letter.subject).toContain('(Auszug)');
		expect(auszug.letter.date).toBe('02.01.2027');
		expect(auszug.text).toContain('nicht Eigentümer');
		expect(auszug.warnings).toHaveLength(2);
		expect(auszug.warnings[0]).toContain('Einstellungen → Profil');
		expect(auszug.warnings[1]).toContain('Auszugsdatum');
	});

	it('certifies debt-freedom when ledger has no overdue debt and no instalment agreement', () => {
		const clean = buildCertificate({
			...base,
			kind: 'mietschuldenfreiheit',
			ledger: {
				balance: 0,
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
		expect(clean.warnings).toEqual([]);
		expect(clean.text).toContain('vollständig und pünktlich gezahlt');
		expect(clean.text).toContain('03.12.2026');

		const notYetDue = buildCertificate({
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
		expect(notYetDue.debtFree).toBe(true);
		expect(notYetDue.text).toContain('Noch nicht fällige Forderungen');
		expect(notYetDue.text).toContain('850,00');
		expect(notYetDue.text).toContain('unbefristet');
	});

	it('refuses to certify debt-freedom when arrears or instalment reviews exist', () => {
		expect(() => buildCertificate({ ...base, kind: 'mietschuldenfreiheit' })).toThrow(
			'requires ledger state'
		);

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

	it('builds a Kündigungsbestätigung only when an end date exists', () => {
		expect(buildCertificate({ ...base, kind: 'kuendigung', endDate: null })).toBeUndefined();

		const letter = buildCertificate({ ...base, kind: 'kuendigung' })!;
		expect(letter.letter.subject).toBe('Kündigungsbestätigung zum 31.12.2026');
		expect(letter.text).toContain('durch Mieter ist am 20.09.2026 eingegangen');
		expect(letter.text).toContain('Übergabetermin');
		expect(letter.text).toContain('Zählerstände');
		expect(letter.text).toContain('Schlüsselrückgabe');
		expect(letter.text).toContain('Nachsendeanschrift');
		expect(letter.text).toContain('gesetzlichen Prüf- und Abrechnungsfrist');

		const noDeposit = buildCertificate({
			...base,
			kind: 'kuendigung',
			terminatedAt: null,
			terminatedBy: null,
			hasDeposit: false,
			landlord: { ...base.landlord, name: '' }
		})!;
		expect(noDeposit.text).toContain('keine hinterlegte Kaution');
	});
});
