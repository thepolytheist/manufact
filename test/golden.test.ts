/**
 * Pinned hashes for every built-in scenario. The facility-module refactor (M9) must leave every
 * tote run byte for byte the same, and a new facility must not change them either; the pallet
 * floor's scenarios are pinned the same way. A change to these
 * values is a change to the engine: bump ENGINE_VERSION and say why in the commit.
 */
import { SCENARIO_PRESETS, scenarioFacility, simOptions } from '@manufact/protocol';
import { createSim, ENGINE_VERSION } from '@manufact/sim-core';
import { describe, expect, it } from 'vitest';

const PRESET_TICKS: Record<string, number> = { 'large-benchmark': 600 };

/** stateHash and event count after the given ticks, per built-in scenario. */
const GOLDEN: Record<string, { ticks: number; hash: string; events: number }> = {
	small: { ticks: 3000, hash: '1bbdaa7e61a515', events: 272 },
	medium: { ticks: 3000, hash: '1b0f125ceee65d', events: 546 },
	'large-benchmark': { ticks: 600, hash: '05454942ac6d5c', events: 648 },
	arms: { ticks: 3000, hash: '0ac4e369c014ce', events: 273 },
	faults: { ticks: 3000, hash: '0807e170abb8b7', events: 274 },
	peak: { ticks: 3000, hash: '01aac3a2c32748', events: 385 }
};

/** The same for the pallet floor's scenarios, over half an hour: the floor is slow to get going. */
const PALLET_TICKS = 18_000;
const PALLET_GOLDEN: Record<string, { ticks: number; hash: string; events: number }> = {
	'pallet-small': { ticks: PALLET_TICKS, hash: '106e91329d05d6', events: 403 },
	'pallet-busy': { ticks: PALLET_TICKS, hash: '17d8b380d2df14', events: 799 },
	'pallet-faults': { ticks: PALLET_TICKS, hash: '15b689d15b5d2d', events: 406 }
};

/** A scripted run with every kind of command: speed, pause, settings, faults injected, scheduled and resolved. */
function scripted() {
	const preset = SCENARIO_PRESETS.find((p) => p.id === 'small');
	if (!preset) throw new Error('no small preset');
	const sim = createSim(simOptions(preset.scenario));
	sim.step(1_000);
	sim.setSpeed(8);
	sim.enqueue({ type: 'injectFault', fault: 'robotStall', target: { kind: 'robot', id: 3 } });
	sim.enqueue({ type: 'injectFault', fault: 'stationDown', target: { kind: 'station', id: 2 }, atTick: 3_000 });
	sim.enqueue({ type: 'updateSettings', settings: { robotFaultsPerHour: 4, mislabelRate: 0.01 } });
	sim.step(3_500);
	sim.enqueue({ type: 'resolveFault', faultId: 2 });
	sim.enqueue({ type: 'updateSettings', settings: { pickers: ['arm', 'human'], maxSpeed: 1.2 } });
	sim.enqueue({ type: 'injectFault', fault: 'mislabeledItem', target: { kind: 'station', id: 1 } });
	sim.step(7_500);
	sim.flush();
	return sim;
}

const SCRIPTED = { hash: '050f5a1e493a56', events: 1212 };

describe(`golden tote runs (engine ${ENGINE_VERSION})`, { timeout: 60_000 }, () => {
	for (const { id, scenario } of SCENARIO_PRESETS.filter((p) => scenarioFacility(p.scenario) === 'toteG2P')) {
		it(`"${id}" reaches its pinned state`, () => {
			const ticks = PRESET_TICKS[id] ?? 3_000;
			const sim = createSim(simOptions(scenario));
			sim.step(ticks);
			expect({ ticks, hash: sim.hash(), events: sim.events.toJSON().length }).toEqual(GOLDEN[id]);
		});
	}

	it('a scripted run with every kind of command reaches its pinned state', () => {
		const sim = scripted();
		expect({ hash: sim.hash(), events: sim.events.toJSON().length }).toEqual(SCRIPTED);
	});
});

describe(`golden pallet runs (engine ${ENGINE_VERSION})`, { timeout: 60_000 }, () => {
	it('every built-in scenario is pinned', () => {
		expect(Object.keys({ ...GOLDEN, ...PALLET_GOLDEN }).sort()).toEqual(SCENARIO_PRESETS.map((p) => p.id).sort());
	});

	for (const { id, scenario } of SCENARIO_PRESETS.filter((p) => scenarioFacility(p.scenario) === 'palletShip')) {
		it(`"${id}" reaches its pinned state`, () => {
			const sim = createSim(simOptions(scenario));
			sim.step(PALLET_TICKS);
			expect({ ticks: PALLET_TICKS, hash: sim.hash(), events: sim.events.toJSON().length }).toEqual(PALLET_GOLDEN[id]);
		});
	}
});
