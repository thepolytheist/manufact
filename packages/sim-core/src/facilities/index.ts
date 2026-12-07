/** Every facility module, by kind. */
import { DEFAULT_FACILITY, type FacilityKind, type FacilityModule } from '../facility';
import { toteG2P } from './tote';

export const FACILITIES: Readonly<Record<FacilityKind, FacilityModule>> = { toteG2P };

/** The module a state runs: the one it names, or tote G2P when it names none. */
export function facilityOf(state: { facility?: FacilityKind }): FacilityModule {
	return FACILITIES[state.facility ?? DEFAULT_FACILITY];
}
