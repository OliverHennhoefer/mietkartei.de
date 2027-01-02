import { today } from '../../dates';
import { comparativeSituation } from '../../domain/comparative-rent';
import {
	indexSituation,
	nextGraduatedStepAllowed,
	type HistoryChange
} from '../../domain/index-rent';
import { rentOn } from '../../domain/rents';
import { currentIndexValues } from '../consumer-price-index';
import { loadCostBenchmark } from '../cost-benchmark';
import { loadForecast } from '../forecast';
import { loadLeaseProfitability } from '../lease-profitability';
import { getLease, leaseLabel } from '../leases';
import { cappingOrdinanceForProperty } from '../municipalities';
import { getProperty } from '../properties';
import { loadReturns } from '../returns';
import { listRentChanges } from '../rents';
import { ApiError } from './errors';
import { schema, type Field } from './input';
import { LEASE_RENT, rentForApi } from './lease-rent';
import type { Operation } from './operations';

// The evaluations behind the pages under Auswertung and the Miethöhe tab, for questions such as
// "which tenant is the least profitable?", "what is my Rendite?" or "may I raise the rent?". Each
// computes what its page computes, from the same modules.

const AMOUNTS = 'Amounts are integer euro cents; dates are YYYY-MM-DD.';

const property: Field = { type: 'string', description: 'Only this property.' };

/** A calendar year up to the current one. */
function year(description: string): Field {
	return { type: 'integer', minimum: 1900, maximum: 2100, description };
}

function pastYear(value: unknown): number | undefined {
	if (value === undefined) return undefined;
	const current = Number(today().slice(0, 4));
	if (Number(value) > current)
		throw new ApiError(400, 'invalid_input', `year must be ${current} or earlier.`);
	return Number(value);
}

export async function requireProperty(
	accountId: string,
	db: Parameters<Operation['run']>[0]['db'],
	id: unknown
) {
	if (id === undefined) return null;
	if (!(await getProperty(db, accountId, String(id))))
		throw new ApiError(404, 'not_found', 'Property not found.');
	return String(id);
}

function withPendingRent<T extends { pending: HistoryChange | undefined }>(situation: T) {
	return { ...situation, pending: situation.pending && rentForApi(situation.pending) };
}

export const analysisOperations: Operation[] = [
	{
		name: 'get_lease_profitability',
		description: `Compares leases and their tenants (Mieter) by profitability (profitabel, rentabel, lohnt sich, Rentabilität, Wirtschaftlichkeit, Ertrag): which tenant or unit is the most or least profitable, brings in the most or costs the most. Use this (not get_analysis or get_returns) for tenant or lease rankings. Figures are per lease; tenants lists every party active in the period with joinedOn/leftOn so tenant changes show. Per lease over the last twelve months (default), a calendar year, or all years: Kaltmiete, Vorauszahlungen, Nachzahlungen/Guthaben, charged and received (collectionRate), unit expenses while running (largest named), share of property expenses by area and days (per calendar year on multi-year windows), contribution (received − those expenses) total/perMonth/perSqm, margin (contribution / charged), Kaltmiete per m², Rückstand today and reminders. If instalmentReview is true on a lease or totals, overdueToday is provisional. Sorted by margin, lowest (least profitable) first. Vacant unit expenses, unassigned property expenses, portfolio-wide expenses and loan payments are reported separately. ${AMOUNTS}`,
		method: 'GET',
		path: '/analysis/leases',
		scope: 'read',
		readOnly: true,
		input: schema({
			year: year(
				'A calendar year instead of the last twelve months. Do not combine with allYears.'
			),
			allYears: {
				type: 'boolean',
				description:
					'Since the first lease instead of the last twelve months. Do not combine with year.'
			},
			propertyId: property,
			activeOnly: {
				type: 'boolean',
				description: 'Only leases active today (excludes already ended leases from the ranking).'
			},
			limit: {
				type: 'integer',
				minimum: 1,
				maximum: 200,
				description:
					'Return at most this many leases (lowest margin first); totals still cover all.'
			}
		}),
		async run({ db, caller }, input) {
			const { accountId } = caller.user;
			if (input.year !== undefined && input.allYears) {
				throw new ApiError(400, 'invalid_input', 'Pass either "year" or "allYears", not both.');
			}
			const propertyId = await requireProperty(accountId, db, input.propertyId);
			const chosen = pastYear(input.year);
			return loadLeaseProfitability(db, accountId, {
				window: input.allYears ? 'all' : (chosen ?? 'last12'),
				propertyId,
				today: today(),
				activeOnly: input.activeOnly === true,
				limit: input.limit as number | undefined
			});
		}
	},
	{
		name: 'get_returns',
		description: `Returns Rendite und Cashflow after financing (Darlehen: Zinsen & Tilgung) of the portfolio and each property over the last twelve months or one calendar year: Kaltmiete charged and received, Bewirtschaftung (operating expenses without loans), Zinsen (estimated from an earlier Zinsbescheinigung where marked), Tilgung, net cashflow after loans, Bruttomietrendite, Nettomietrendite and Eigenkapitalrendite, plus Anschaffungskosten, Darlehen and Eigenkapital. Use this for Rendite or post-financing cashflow; use get_analysis for monthly time series and vacancy rate, or get_lease_profitability to rank tenants. Rates are fractions (0.039 = 3.9 %) or null when Anschaffungskosten are missing. ${AMOUNTS}`,
		method: 'GET',
		path: '/analysis/returns',
		scope: 'read',
		readOnly: true,
		input: schema({
			year: year('A calendar year instead of the last twelve months.'),
			propertyId: property
		}),
		async run({ db, caller }, input) {
			const { accountId } = caller.user;
			const propertyId = await requireProperty(accountId, db, input.propertyId);
			const { propertyOptions: _drop, ...result } = await loadReturns(db, accountId, {
				window: pastYear(input.year) ?? 'last12',
				propertyId,
				today: today()
			});
			void _drop;
			return result;
		}
	},
	{
		name: 'get_forecast',
		description: `Returns the Prognose of the next twelve months: expected monthly rent and costs (12-month average including loan payments), rent increases currently due or possible across all leases (Staffel step, Indexmiete via VPI, Vergleichsmiete under Kappungsgrenze) with amount and date (currentBaseRent includes parking), and expected next Betriebskostenabrechnung balances per lease (Nachzahlung or Guthaben). Estimates use seasonal space heating at unchanged prices. Where heating data is insufficient, yearlyCosts, balance and suggestedPrepayment are null and warning explains why. Use get_rent_increase_options for the full legal details of one specific lease. ${AMOUNTS}`,
		method: 'GET',
		path: '/analysis/forecast',
		scope: 'read',
		readOnly: true,
		input: schema({ propertyId: property }),
		async run({ db, caller }, input) {
			const { accountId } = caller.user;
			const propertyId = await requireProperty(accountId, db, input.propertyId);
			const { propertyOptions: _drop, ...result } = await loadForecast(db, accountId, {
				propertyId,
				today: today()
			});
			void _drop;
			return result;
		}
	},
	{
		name: 'get_cost_benchmark',
		description: `Compares allocable operating costs (Nebenkosten, Betriebskosten) of one year per property and § 2 BetrKV cost kind against the Betriebskostenspiegel of the Deutscher Mieterbund, in cents per m² and month: shows which operating costs are unusually high or low. Defaults to the latest completed calendar year. ${AMOUNTS}`,
		method: 'GET',
		path: '/analysis/operating-costs',
		scope: 'read',
		readOnly: true,
		input: schema({ year: year('The calendar year.'), propertyId: property }),
		async run({ db, caller }, input) {
			const { accountId } = caller.user;
			const propertyId = await requireProperty(accountId, db, input.propertyId);
			const { propertyOptions: _drop, ...result } = await loadCostBenchmark(db, accountId, {
				year: pastYear(input.year) ?? null,
				propertyId,
				currentYear: Number(today().slice(0, 4))
			});
			void _drop;
			return result;
		}
	},
	{
		name: 'get_rent_increase_options',
		description: `Returns what the rent of one lease may do next (Mieterhöhung): the rent valid today, for an Indexmiete the VPI change since the last adjustment and the rent it allows from when, for a Staffelmiete whether the next step may be added, and for a usual lease the Mieterhöhung bis zur ortsüblichen Vergleichsmiete (§ 558 BGB): the earliest date, the Kappungsgrenze over three years and the highest rent it allows. suggestedCappingPercent and cappingOrdinance reflect the curated Kappungsgrenzenverordnung lookup for the property address. The ortsübliche Vergleichsmiete itself (Mietspiegel) is not known to mietkartei. In rentToday and pending, ${LEASE_RENT} comparative.capBase and comparative.caps exclude parking, whereas currentBaseRent and newBaseRent include parking. ${AMOUNTS}`,
		method: 'GET',
		path: '/leases/{id}/rent-increase',
		scope: 'read',
		readOnly: true,
		input: schema({ id: { type: 'string', description: 'The id of the lease.' } }, ['id']),
		async run({ db, caller }, input) {
			const { accountId } = caller.user;
			const lease = await getLease(db, accountId, String(input.id));
			if (!lease) throw new ApiError(404, 'not_found', 'Lease not found.');
			const date = today();
			const [changes, values] = await Promise.all([
				listRentChanges(db, accountId, lease.id),
				currentIndexValues(db)
			]);
			const { capping } = cappingOrdinanceForProperty(lease.property, date);
			return {
				leaseId: lease.id,
				label: leaseLabel(lease),
				rentModel: lease.rentModel,
				rentToday: rentForApi(rentOn(changes, date) ?? lease.currentRent),
				suggestedCappingPercent: capping?.byName ? capping.percent : null,
				cappingOrdinance: capping,
				index:
					lease.rentModel === 'indexed'
						? withPendingRent(indexSituation(lease, changes, values, date))
						: undefined,
				nextGraduatedStepAllowed:
					lease.rentModel === 'graduated' ? nextGraduatedStepAllowed(changes) : undefined,
				comparative: withPendingRent(
					comparativeSituation({ ...lease, floorArea: lease.unit.floorArea }, changes, date)
				)
			};
		}
	}
];
