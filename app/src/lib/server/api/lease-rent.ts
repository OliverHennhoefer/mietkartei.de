import type { RentAmounts } from '../../domain/rents';
import { formRentOf } from '../../forms/leases';

export const LEASE_RENT =
	'On reads, baseRent and baseRentIncludingParking include parkingRent. For create_lease, update_lease and record_rent_change, use baseRentExcludingParking as baseRent and pass parkingRent separately.';

/** Keep the v1 total and expose an explicit unit rent for writes without double-counting parking. */
export function rentForApi<T extends RentAmounts>(rent: T) {
	return {
		...rent,
		baseRentIncludingParking: rent.baseRent,
		baseRentExcludingParking: formRentOf(rent)
	};
}
