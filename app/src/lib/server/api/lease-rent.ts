import type { RentAmounts } from '../../domain/rents';
import { formRentOf } from '../../forms/leases';

export const LEASE_RENT =
	'baseRent excludes parkingRent, as in lease writes. The combined Kaltmiete is baseRentIncludingParking.';

/** Storage includes parking in baseRent. Return the two inputs separately for safe reuse. */
export function rentForApi<T extends RentAmounts>(rent: T) {
	return { ...rent, baseRent: formRentOf(rent), baseRentIncludingParking: rent.baseRent };
}
