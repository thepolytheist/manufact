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
	small: { ticks: 3000, hash: '00799f132f143a', events: 272 },
	medium: { ticks: 3000, hash: '19d8c4f4374a12', events: 546 },
	'large-benchmark': { ticks: 600, hash: '08c975de40458b', events: 648 },
	arms: { ticks: 3000, hash: '14fbe9b4c0e383', events: 273 },
	faults: { ticks: 3000, hash: '0a8f3116615392', events: 274 },
	peak: { ticks: 3000, hash: '05908f6920c5c4', events: 385 }
};

/** The same for the pallet floor's scenarios, over half an hour: the floor is slow to get going. */
const PALLET_TICKS = 18_000;
const PALLET_GOLDEN: Record<string, { ticks: number; hash: string; events: number }> = {
	'pallet-small': { ticks: PALLET_TICKS, hash: '104465602a98f7', events: 403 },
	'pallet-busy': { ticks: PALLET_TICKS, hash: '1924f004105e52', events: 799 },
	'pallet-faults': { ticks: PALLET_TICKS, hash: '165c171946106b', events: 406 }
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

/** The congestion demo's scenarios, over five minutes (the packed one, which is slow to step, over one and a half). */
const CONGESTION_GOLDEN: Record<string, { ticks: number; hash: string; events: number }> = {
	'congestion-packed': { ticks: 900, hash: '05fde8c534448f', events: 718 },
	'congestion-small': { ticks: 3_000, hash: '13ac84ab0283f3', events: 752 }
};

const SCRIPTED = { hash: '040e679a62f7d6', events: 1212 };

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
		expect(Object.keys({ ...GOLDEN, ...PALLET_GOLDEN, ...CONGESTION_GOLDEN }).sort()).toEqual(SCENARIO_PRESETS.map((p) => p.id).sort());
	});

	for (const { id, scenario } of SCENARIO_PRESETS.filter((p) => scenarioFacility(p.scenario) === 'palletShip')) {
		it(`"${id}" reaches its pinned state`, () => {
			const sim = createSim(simOptions(scenario));
			sim.step(PALLET_TICKS);
			expect({ ticks: PALLET_TICKS, hash: sim.hash(), events: sim.events.toJSON().length }).toEqual(PALLET_GOLDEN[id]);
		});
	}
});

describe(`golden congestion runs (engine ${ENGINE_VERSION})`, { timeout: 60_000 }, () => {
	for (const { id, scenario } of SCENARIO_PRESETS.filter((p) => scenarioFacility(p.scenario) === 'congestion')) {
		it(`"${id}" reaches its pinned state`, () => {
			const sim = createSim(simOptions(scenario));
			const ticks = CONGESTION_GOLDEN[id]?.ticks ?? 0;
			sim.step(ticks);
			expect({ ticks, hash: sim.hash(), events: sim.events.toJSON().length }).toEqual(CONGESTION_GOLDEN[id]);
		});
	}
});
