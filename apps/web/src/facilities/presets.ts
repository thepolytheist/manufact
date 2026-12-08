/**
 * The pure half of the facility registry: names, and the built-in scenarios grouped by the facility
 * they run. Kept apart from the scene components so it can be tested without a renderer.
 */
import { type ScenarioPreset, scenarioFacility } from '@manufact/protocol';
import { FACILITY_KINDS, type FacilityKind } from '@manufact/sim-core';

/** What each facility is called in the page. */
export const FACILITY_LABELS: Record<FacilityKind, string> = {
	toteG2P: 'Tote goods-to-person',
	palletShip: 'Pallet shipping',
	congestion: 'Congestion demo'
};

export interface PresetGroup {
	kind: FacilityKind;
	label: string;
	presets: ScenarioPreset[];
}

/** The presets grouped by facility, in `FACILITY_KINDS` order, each group in the order given. Empty groups are left out. */
export function presetGroups(presets: readonly ScenarioPreset[]): PresetGroup[] {
	return FACILITY_KINDS.map((kind) => ({
		kind,
		label: FACILITY_LABELS[kind],
		presets: presets.filter((p) => scenarioFacility(p.scenario) === kind)
	})).filter((g) => g.presets.length > 0);
}
