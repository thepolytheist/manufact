/**
 * The facility registry for the page: what each kind of facility adds to the shared scene. The
 * floor, robots, paths, highlights, fault markers and technicians are drawn the same for every
 * facility; a facility adds the layers only it has. See docs/architecture.md, "As built in M9".
 */
import type { StaticWorld } from '@manufact/protocol';
import type { FacilityKind } from '@manufact/sim-core';
import type { ComponentType } from 'react';
import type { Bridge } from '../state/bridge';
import { congestionUI } from './congestion';
import { palletUI } from './pallet';
import { toteUI } from './tote';

export { FACILITY_LABELS, type PresetGroup, presetGroups } from './presets';

export interface FacilityLayersProps {
	world: StaticWorld;
	bridge: Bridge;
}

export interface FacilityUI {
	kind: FacilityKind;
	label: string;
	/** The scene layers only this facility has. */
	Layers: ComponentType<FacilityLayersProps>;
}

export const FACILITY_UI: Record<FacilityKind, FacilityUI> = {
	toteG2P: toteUI,
	palletShip: palletUI,
	congestion: congestionUI
};

export function facilityUI(kind: FacilityKind): FacilityUI {
	return FACILITY_UI[kind];
}
