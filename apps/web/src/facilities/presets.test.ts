import { SCENARIO_PRESETS } from '@manufact/protocol';
import { FACILITY_KINDS } from '@manufact/sim-core';
import { describe, expect, it } from 'vitest';
import { FACILITY_LABELS, presetGroups } from './presets';

describe('facility presets', () => {
	it('names every facility', () => {
		for (const kind of FACILITY_KINDS) expect(FACILITY_LABELS[kind]).toMatch(/\S/);
	});

	it('puts every built-in scenario in exactly one group, keeping their order', () => {
		const groups = presetGroups(SCENARIO_PRESETS);
		expect(groups.flatMap((g) => g.presets)).toEqual([...SCENARIO_PRESETS]);
		expect(groups.map((g) => g.kind)).toEqual(['toteG2P', 'palletShip', 'congestion']);
		expect(groups.map((g) => g.label)).toEqual(['Tote goods-to-person', 'Pallet shipping', 'Congestion demo']);
	});

	it('leaves out a facility with no scenarios', () => {
		expect(presetGroups([])).toEqual([]);
	});
});
