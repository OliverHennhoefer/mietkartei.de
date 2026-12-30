import { daysInclusive, formatDate } from '../dates';
import { amountInputOf, AMOUNT_INPUT_FIELD } from '../forms/fields';
import { distributeCents, formatCents, parseAmount } from '../money';
import { formatNumber } from '../format';
import { enDate, enNumber, enCents } from './statement-calculations';
import { degreeDays } from './degree-days';
import type { RoomPart } from './room-allocation';

export const evidenceLabels = {
	external: 'Beträge laut Einzelabrechnung',
	area_days: 'Grundkosten nach Umlagefläche und Tagen',
	readings: 'Gemessener Verbrauch je Zeitraum',
	days: 'Zimmerbeträge nach Tagen aufteilen',
	degree_days: 'Zimmerbeträge nach Gradtagszahlen aufteilen',
	exception: 'Dokumentierte Ausnahme nach § 11 HeizkostenV'
};
export type EvidenceMethod = keyof typeof evidenceLabels;
const englishLabels: Record<EvidenceMethod, string> = {
	external: 'Amounts per individual statement',
	area_days: 'Base costs by area and days',
	readings: 'Measured consumption per period',
	days: 'Room costs by days',
	degree_days: 'Room costs by degree days',
	exception: 'Documented exception under § 11 HeizkostenV'
};
const meterValue = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 6 }).format;
export type RoomEvidence = {
	key: string;
	basis: string;
	method: EvidenceMethod;
	note: string;
	values: number[];
};
export type RoomReview = {
	key: string;
	label: string;
	amount: number;
	basis: string;
	rows: RoomPart[];
	methods: EvidenceMethod[];
	proof?: RoomEvidence;
	/** Direct amounts per lease after the property's CO2 deduction. */
	prescribed?: number[];
	leaseTotals?: Record<string, number>;
};
type Checked = { parts: RoomPart[]; error?: undefined } | { error: string; parts?: undefined };
export function roomReview(input: {
	itemId: string;
	unitId: string;
	component: number;
	label: string;
	rows: RoomPart[];
	amount: number;
	heating: boolean;
	heat: boolean;
	base: boolean;
	consumption: boolean;
	direct: boolean;
	receiptAmounts?: Map<string, number> | null;
	source: string;
	proofs: RoomEvidence[];
}): RoomReview {
	const { itemId, unitId, component, label, amount, rows, receiptAmounts } = input;
	const key = JSON.stringify([itemId, unitId, component]);
	const methods: EvidenceMethod[] = ['external'];
	const allRooms = rows.every((r) => r.roomId !== null);
	if (!input.direct && allRooms) {
		if (input.base && input.heating && rows.every((r) => r.key === 'area'))
			methods.push('area_days');
		if (input.consumption) {
			methods.push('readings');
		} else if (input.heating) methods.push('exception');
		// A documented room total can be divided at a change of user under § 9b.
		// For consumption the reason why no interim reading is usable must be recorded.
		if (input.heating) {
			methods.push('days');
			if (input.heat) methods.push('degree_days');
		}
	}
	let prescribed: number[] | undefined;
	let leaseTotals: Record<string, number> | undefined;
	if (receiptAmounts) {
		// Direct bills determine the lease total even if a rule change creates
		// more than one period on the same contract.
		const ids = [...new Set(rows.flatMap((r) => (r.leaseId ? [r.leaseId] : [])))];
		const totals = distributeCents(
			amount,
			ids.map((id) => Math.abs(receiptAmounts.get(id) ?? 0))
		);
		leaseTotals = Object.fromEntries(ids.map((id, i) => [id, totals[i]]));
		if (ids.length === rows.filter((r) => r.leaseId).length) {
			const amounts = leaseTotals;
			prescribed = rows.map((r) => (r.leaseId ? amounts[r.leaseId] : 0));
		}
	}
	const basis = JSON.stringify([
		input.source,
		amount,
		label,
		methods,
		prescribed,
		leaseTotals,
		rows.map((r) => [r.roomId, r.leaseId, r.start, r.end, r.billing, r.detail, r.amount])
	]);
	return {
		key,
		label,
		amount,
		basis,
		rows,
		methods,
		prescribed,
		leaseTotals,
		proof: input.proofs.find((p) => p.key === key && p.basis === basis)
	};
}

export function evidenceIndices(review: RoomReview, method: EvidenceMethod) {
	if (method === 'exception' || method === 'area_days') return [];
	return review.rows.flatMap((r, i) =>
		(method === 'days' || method === 'degree_days') &&
		review.rows.findIndex((other) => other.roomId === r.roomId) !== i
			? []
			: [i]
	);
}

export function parseRoomEvidence(review: RoomReview, form: FormData): RoomEvidence | undefined {
	const method = review.methods.find((m) => m === form.get('method'));
	if (!method || review.basis !== form.get('basis')) return;
	const note = String(form.get('note') ?? '').trim();
	const style = amountInputOf(form.get(AMOUNT_INPUT_FIELD));
	const values = evidenceIndices(review, method).map((i) => {
		const value = String(form.get('value-' + i) ?? '').trim();
		if (method === 'readings')
			return /^\d{1,10}([.,]\d{1,6})?$/.test(value) ? Number(value.replace(',', '.')) : NaN;
		return parseAmount(value, style) ?? NaN;
	});
	return { key: review.key, basis: review.basis, note, method, values };
}

export function reviewedParts(review: RoomReview, proof = review.proof): Checked {
	const { rows, methods, amount } = review;
	const error = (message: string) => ({ error: message });
	if (
		!proof ||
		proof.key !== review.key ||
		proof.basis !== review.basis ||
		!methods.includes(proof.method)
	)
		return error('Für die Zimmer fehlen die Einzelbeträge oder ein Nachweis zur Berechnung.');
	const { method, values, note } = proof;
	if (!note.trim() || note.length > 1000)
		return error(
			'Dokumentiere die Berechnungsgrundlage und bei einem Nutzerwechsel die Zwischenablesung oder den Grund für die Ersatzverteilung (§ 9b HeizkostenV).'
		);
	const indices = evidenceIndices(review, method);
	if (
		values.length !== indices.length ||
		values.some(
			(v) =>
				!Number.isFinite(v) ||
				(method === 'readings'
					? v < 0
					: !Number.isSafeInteger(v) || Math.abs(v) > 1e11 || v * amount < 0)
		)
	)
		return error(
			'Prüfe die Beträge und die Verbrauchswerte für alle Zeiträume einschließlich Leerstand.'
		);
	const total = values.reduce((sum, n) => sum + n, 0);
	const parts = rows.map((r) => ({ ...r }));
	const translated = (r: RoomPart) =>
		[
			r.roomId ? r.roomName : 'Entire apartment',
			enDate(r.start) + ' – ' + enDate(r.end),
			englishLabels[method]
		].join(' · ');
	const detail = (r: RoomPart) =>
		r.roomName +
		' · ' +
		formatDate(r.start) +
		' – ' +
		formatDate(r.end) +
		' · ' +
		evidenceLabels[method];
	if (method === 'exception' || method === 'area_days') {
		for (const part of parts) {
			part.detail += ' · ' + evidenceLabels[method];
			if (part.translatedDetail) part.translatedDetail += ' · ' + englishLabels[method];
		}
	} else if (method === 'readings') {
		if (total <= 0) return error('Der gemessene Gesamtverbrauch muss positiv sein.');
		const groups = [...new Set(parts.map((p) => p.roomId))].map((id) =>
			parts.flatMap((p, i) => (p.roomId === id ? [i] : []))
		);
		const totals = distributeCents(
			amount,
			groups.map((indices) => indices.reduce((sum, i) => sum + values[i], 0))
		);
		const cents: number[] = [];
		for (const [j, indices] of groups.entries()) {
			const shares = distributeCents(
				totals[j],
				indices.map((i) => values[i])
			);
			indices.forEach((i, k) => (cents[i] = shares[k]));
		}
		for (const [i, p] of parts.entries()) {
			p.amount = cents[i];
			p.detail = detail(p) + ' · ' + formatNumber(values[i], 6) + ' von ' + formatNumber(total, 6);
			if (p.translatedDetail)
				p.translatedDetail =
					translated(p) + ' · ' + meterValue(values[i]) + ' of ' + meterValue(total);
		}
	} else {
		if (total !== amount)
			return error('Die Einzelbeträge müssen zusammen ' + formatCents(amount) + ' ergeben.');
		if (method === 'external') {
			for (const [i, p] of parts.entries()) {
				if (
					review.leaseTotals &&
					(!p.leaseId
						? values[i] !== 0
						: parts.reduce(
								(sum, other, k) => sum + (other.leaseId === p.leaseId ? values[k] : 0),
								0
							) !== review.leaseTotals[p.leaseId])
				)
					return error('Die Beträge weichen von der Aufteilung je Vertrag auf dem Beleg ab.');
				p.amount = values[i];
				p.detail = detail(p);
				if (p.translatedDetail) p.translatedDetail = translated(p);
			}
		} else {
			for (const [position, i] of indices.entries()) {
				const group = parts.filter((p) => p.roomId === parts[i].roomId);
				const weights = group.map((p) =>
					method === 'degree_days' ? degreeDays(p) : daysInclusive(p.start, p.end)
				);
				const cents = distributeCents(values[position], weights);
				const weightTotal = weights.reduce((a, b) => a + b, 0);
				for (const [j, p] of group.entries()) {
					p.amount = cents[j];
					p.detail =
						detail(p) +
						' · ' +
						formatNumber(weights[j]) +
						' von ' +
						formatNumber(weightTotal) +
						' · Zimmer gesamt ' +
						formatCents(values[position]);
					if (p.translatedDetail)
						p.translatedDetail =
							translated(p) +
							' · ' +
							enNumber(weights[j]) +
							' of ' +
							enNumber(weightTotal) +
							' · Room total ' +
							enCents(values[position]);
				}
			}
		}
	}
	if (parts.reduce((sum, p) => sum + p.amount, 0) !== amount)
		return error('Die Aufteilung ist unvollständig.');
	return { parts };
}
