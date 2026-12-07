import { presetLayout } from '@manufact/layouts';
import { createSim, parkingSpots } from '@manufact/sim-core';
import { describe, expect, it } from 'vitest';
import { floorLayout, parseScenario, presetScenario, type Scenario, simOptions } from './scenario';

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
