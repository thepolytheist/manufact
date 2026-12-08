import { presetLayout } from '@manufact/layouts';
import { createSim, DEFAULT_SETTINGS, PALLET_DEFAULTS, parkingSpots } from '@manufact/sim-core';
import { describe, expect, it } from 'vitest';
import { SCENARIO_PRESETS, scenarioPreset } from './presets';
import {
	congestionPresetScenario,
	effectiveSettings,
	floorLayout,
	palletPresetScenario,
	parseScenario,
	presetScenario,
	type Scenario,
	scenarioFacility,
	simOptions
} from './scenario';

const base = presetScenario('small');
const problems = (value: unknown): string[] => {
	const result = parseScenario(value);
	return result.ok ? [] : result.problems;
};
const withSettings = (settings: Record<string, unknown>) => ({ ...base, settings });
const withFloor = (floor: Record<string, unknown>) => ({ ...base, floor: { ...base.floor, ...floor } });

describe('parseScenario', () => {
	it('accepts each preset floor, as a value and as JSON text', () => {
		for (const preset of ['small', 'medium', 'large'] as const) {
			const scenario = presetScenario(preset);
			expect(parseScenario(scenario)).toEqual({ ok: true, scenario });
			expect(parseScenario(JSON.stringify(scenario))).toEqual({ ok: true, scenario });
		}
	});

	it('names the field for a value out of range', () => {
		expect(problems(withSettings({ maxSpeed: 0 }))).toEqual(['settings.maxSpeed: must be a number in (0, 10]']);
		expect(problems(withSettings({ robots: 0 }))).toEqual(['settings.robots: must be a whole number in [1, 10000]']);
		expect(problems(withFloor({ width: 8 }))).toEqual(['floor.width: must be in [12, 400]']);
		expect(problems({ ...base, speed: 0 })).toEqual(['speed: must be above 0 and at most 1000']);
		expect(problems({ ...base, tickMs: 5 })).toEqual(['tickMs: must be a whole number in [10, 1000]']);
	});

	it('names the field for a value of the wrong type', () => {
		expect(problems(withSettings({ ordersPerHour: '240' }))).toEqual([expect.stringMatching(/^settings\.ordersPerHour: must be a number/)]);
		expect(problems(withSettings({ picker: 'robot' }))).toEqual(['settings.picker: must be "human" or "arm"']);
		expect(problems({ ...base, seed: 1.5 })).toEqual(['seed: must be a whole number']);
		expect(problems({ ...base, settings: null })).toEqual([expect.stringMatching(/^settings: /)]);
	});

	it('refuses a setting given as undefined, but allows one left out', () => {
		expect(problems(withSettings({ robots: undefined }))).toEqual(['settings.robots: must be a value; leave it out for the default']);
		expect(problems(withSettings({}))).toEqual([]);
	});

	it('rejects unknown keys, wherever they are', () => {
		expect(problems({ ...base, colour: 'red' })).toEqual([expect.stringMatching(/colour/)]);
		expect(problems(withSettings({ robotz: 3 }))).toEqual([expect.stringMatching(/^settings: .*robotz/)]);
		expect(problems(withFloor({ aisles: 3 }))).toEqual([expect.stringMatching(/^floor: .*aisles/)]);
	});

	it('rejects a file that is not a scenario', () => {
		expect(problems('{oops')).toEqual([expect.stringMatching(/^not JSON/)]);
		expect(problems({ ...base, format: 'other' })).toEqual([expect.stringMatching(/^format: /)]);
		expect(problems({ ...base, version: 2 })).toEqual([expect.stringMatching(/^version: /)]);
	});

	it('checks settings against each other', () => {
		expect(problems(withSettings({ chargeTarget: 0.3 }))).toEqual(['settings.chargeTarget: must be above chargeThreshold (0.3), got 0.3']);
		expect(problems(withSettings({ chargeThreshold: 0.5, chargeTarget: 0.6 }))).toEqual([]);
	});

	it('refuses more robots than the floor can park', () => {
		const spots = parkingSpots(presetLayout('small')).length;
		expect(problems(withSettings({ robots: spots }))).toEqual([]);
		expect(problems(withSettings({ robots: spots + 1 }))).toEqual([
			`settings.robots: layout has ${spots} parking spots, too few for ${spots + 1} robots`
		]);
	});

	it('refuses more stations or chargers than the width has room for', () => {
		expect(problems(withFloor({ stations: 9 }))).toEqual(['floor.stations: must be between 1 and 8 for width 24, got 9']);
		expect(problems(withFloor({ width: 40, stations: 9 }))).toEqual([]);
		expect(problems(withFloor({ chargers: 23 }))).toEqual(['floor.chargers: must be between 1 and 22 for width 24, got 23']);
	});

	it('refuses a rate the tick is too long to produce', () => {
		expect(problems(withSettings({ ordersPerHour: 36_000 }))).toEqual([]);
		expect(problems(withSettings({ ordersPerHour: 36_001 }))).toEqual([
			'settings.ordersPerHour: 36001 is more than one per 100 ms tick; at most 36000'
		]);
		expect(problems({ ...base, tickMs: 1000, settings: { ordersPerHour: 3601 } })).toEqual([
			expect.stringMatching(/^settings\.ordersPerHour: .*at most 3600/)
		]);
	});

	it('refuses a catalog the floor has too few bins for', () => {
		expect(problems(withSettings({ skus: 100_000 }))).toEqual([expect.stringMatching(/^settings\.skus: layout stocks \d+ bins/)]);
	});
});

describe('simOptions', () => {
	it('builds the run the scenario describes', () => {
		const scenario: Scenario = { ...base, seed: 7, settings: { robots: 4 } };
		const a = createSim(simOptions(scenario));
		const b = createSim({ seed: 7, layout: presetLayout('small'), settings: { robots: 4 } });
		a.step(200);
		b.step(200);
		expect(a.hash()).toBe(b.hash());
	});

	it('runs tote G2P when the scenario names no facility, and the same run when it names tote', () => {
		expect(simOptions(base).facility).toBe('toteG2P');
		const named = createSim(simOptions({ ...base, facility: 'toteG2P' }));
		const unnamed = createSim(simOptions(base));
		named.step(200);
		unnamed.step(200);
		expect(named.hash()).toBe(unnamed.hash());
		expect(parseScenario({ ...base, facility: 'toteG2P' }).ok).toBe(true);
		expect(problems({ ...base, facility: 'moonBase' })).toEqual([expect.stringMatching(/^facility: /)]);
	});

	it('generates each floor once while it is in use', () => {
		expect(floorLayout(base.floor)).toBe(floorLayout({ ...base.floor }));
		expect(floorLayout(base.floor)).not.toBe(floorLayout({ ...base.floor, width: 30 }));
	});
});

describe('pallet scenarios', () => {
	const pallet = palletPresetScenario('small');
	const palletProblems = (patch: Partial<Scenario>) => problems({ ...pallet, ...patch });

	it('accepts each pallet preset floor, and runs it on a pallet floor', () => {
		for (const preset of ['small', 'medium'] as const) {
			const scenario = palletPresetScenario(preset);
			expect(parseScenario(JSON.stringify(scenario))).toEqual({ ok: true, scenario });
			const options = simOptions(scenario);
			expect(options.facility).toBe('palletShip');
			expect(options.layout.pallet).toBeDefined();
		}
	});

	it('checks the floor as a pallet floor', () => {
		expect(palletProblems({ floor: { ...pallet.floor, stations: 2 } as Scenario['floor'] })).toEqual([
			expect.stringMatching(/^floor: Unrecognized key/)
		]);
		expect(palletProblems({ floor: { ...pallet.floor, palletizers: 0 } })).toEqual(['floor.palletizers: must be at least 1']);
		expect(palletProblems({ floor: { ...pallet.floor, depalletizers: 6, palletizers: 6 } })).toEqual([
			'floor.palletizers: depalletizers and palletizers together must be at most 10 for width 24'
		]);
		// A tote floor under a pallet facility is refused, and the other way round.
		expect(problems({ ...base, facility: 'palletShip' })).not.toEqual([]);
		expect(problems({ ...pallet, facility: undefined })).not.toEqual([]);
	});

	it('takes only the settings a pallet floor reads', () => {
		expect(palletProblems({ settings: { inboundTrucksPerHour: 3, robots: 6 } })).toEqual([]);
		expect(palletProblems({ settings: { packers: 2 } })).toEqual([expect.stringMatching(/^settings: Unrecognized key.*packers/)]);
		expect(palletProblems({ settings: { casesPerPallet: 0 } })).toEqual(['settings.casesPerPallet: must be a whole number in [1, 500]']);
		// Pallet settings are not tote settings.
		expect(problems(withSettings({ casesPerPallet: 30 }))).toEqual([expect.stringMatching(/^settings: Unrecognized key/)]);
	});

	it('starts from the pallet floor defaults, and checks what the floor has room for', () => {
		expect(effectiveSettings(pallet)).toMatchObject(PALLET_DEFAULTS);
		expect(effectiveSettings(base)).toEqual(DEFAULT_SETTINGS);
		expect(palletProblems({ settings: { robots: 500 } })).toEqual([expect.stringMatching(/^settings\.robots: layout has room for/)]);
	});

	it('names the facility of each built-in pallet scenario', () => {
		const pallets = SCENARIO_PRESETS.filter((p) => scenarioFacility(p.scenario) === 'palletShip').map((p) => p.id);
		expect(pallets).toEqual(['pallet-small', 'pallet-busy', 'pallet-faults']);
		for (const id of pallets) expect(parseScenario(scenarioPreset(id)?.scenario).ok).toBe(true);
	});
});

describe('congestion scenarios', () => {
	const packed = congestionPresetScenario('packed');
	const congestionProblems = (patch: Partial<Scenario>) => problems({ ...packed, ...patch });

	it('accepts each congestion preset floor, and runs it on a congestion floor', () => {
		for (const preset of ['packed', 'small'] as const) {
			const scenario = congestionPresetScenario(preset);
			expect(parseScenario(JSON.stringify(scenario))).toEqual({ ok: true, scenario });
			const options = simOptions(scenario);
			expect(options.facility).toBe('congestion');
			expect(options.layout.congestion?.freeCells).toBe((scenario.floor as { freeCells: number }).freeCells);
		}
	});

	it('checks the floor with its own limits', () => {
		// Smaller than a tote floor may be, which is fine here.
		expect(congestionProblems({ floor: { ...packed.floor, width: 7, depth: 7, freeCells: 3 } as Scenario['floor'] })).toEqual([]);
		expect(congestionProblems({ floor: { ...packed.floor, width: 41 } as Scenario['floor'] })).toEqual(['floor.width: must be in [5, 40]']);
		expect(congestionProblems({ floor: { ...packed.floor, freeCells: 144 } as Scenario['floor'] })).toEqual([
			'floor.freeCells: must be a whole number in [1, 143] for this floor, got 144'
		]);
		expect(problems({ ...packed, facility: undefined })).not.toEqual([]);
	});

	it('takes only the settings the floor reads', () => {
		expect(congestionProblems({ settings: { dwellMs: 2500, maxSpeed: 2 } })).toEqual([]);
		expect(congestionProblems({ settings: { dwellMs: -1 } })).toEqual(['settings.dwellMs: must be a number in [0, 600000]']);
		expect(congestionProblems({ settings: { ordersPerHour: 10 } })).toEqual([expect.stringMatching(/^settings: Unrecognized key/)]);
		// Batteries don't drain on this floor.
		expect(effectiveSettings(packed).drainPerMeter).toBe(0);
	});
});
