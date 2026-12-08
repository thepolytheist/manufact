import { presetLayout } from '@manufact/layouts';
import { palletPresetScenario, presetScenario } from '@manufact/protocol';
import { parkingSpots } from '@manufact/sim-core';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SCENARIO, parseScenario, scenarioSearch } from './scenario';

describe('parseScenario', () => {
	it('uses the defaults for an empty query', () => {
		expect(parseScenario('')).toEqual({ scenario: DEFAULT_SCENARIO, notices: [] });
	});

	it('reads the preset, the run fields and settings', () => {
		expect(parseScenario('?preset=large&robots=200&seed=7&ordersPerHour=1000&speed=2')).toEqual({
			scenario: { ...presetScenario('large'), seed: 7, speed: 2, settings: { robots: 200, ordersPerHour: 1000 } },
			notices: []
		});
	});

	it('reads any setting, of any type, and the floor fields', () => {
		const { scenario, notices } = parseScenario('?width=30&stations=3&picker=arm&pickers=human,arm&chargeTarget=0.9&tickMs=50');
		expect(notices).toEqual([]);
		expect(scenario.floor).toEqual({ ...presetScenario('small').floor, width: 30, stations: 3 });
		expect(scenario.tickMs).toBe(50);
		expect(scenario.settings).toEqual({ picker: 'arm', pickers: ['human', 'arm'], chargeTarget: 0.9 });
	});

	it('ignores bad values with a notice naming the problem, and keeps the rest', () => {
		const { scenario, notices } = parseScenario('?preset=huge&seed=1.5&robots=abc&ordersPerHour=-3&speed=0&e2e=1');
		expect(scenario).toEqual(DEFAULT_SCENARIO);
		expect(notices).toEqual([
			expect.stringContaining('preset=huge'),
			'Ignored seed=1.5: seed: must be a whole number.',
			expect.stringContaining('speed=0: speed: must be above 0'),
			expect.stringContaining('robots=abc: settings.robots: must be a whole number'),
			expect.stringContaining('ordersPerHour=-3: settings.ordersPerHour: must be a number in [0, 100000]')
		]);
	});

	it('checks each value against the ones before it', () => {
		const small = parkingSpots(presetLayout('small')).length;
		expect(parseScenario(`?robots=${small}`).scenario.settings.robots).toBe(small);
		expect(parseScenario(`?robots=${small + 1}`).notices).toEqual([expect.stringContaining(`${small} parking spots`)]);
		expect(parseScenario(`?preset=large&robots=${small + 1}`).notices).toEqual([]);
		expect(parseScenario('?stations=12').notices).toEqual([expect.stringContaining('floor.stations: must be between 1 and 8')]);
		expect(parseScenario('?width=40&stations=12').notices).toEqual([]);
		expect(parseScenario('?chargeTarget=0.2').notices).toEqual([expect.stringContaining('above chargeThreshold')]);
	});

	it('reads values that depend on each other as a set, whatever their order', () => {
		const settings = { chargeThreshold: 0.96, chargeTarget: 0.99 };
		const scenario = { ...presetScenario('small'), settings };
		expect(scenarioSearch(scenario)).toBe('?chargeThreshold=0.96&chargeTarget=0.99');
		expect(parseScenario(scenarioSearch(scenario))).toEqual({ scenario, notices: [] });
	});

	it('reads the facility, keeping a tote scenario unnamed so older links read the same', () => {
		expect(parseScenario('?facility=toteG2P&robots=6')).toEqual(parseScenario('?robots=6'));
		expect(parseScenario('?facility=toteG2P').scenario.facility).toBeUndefined();
		const { scenario, notices } = parseScenario('?facility=moonBase&robots=6');
		expect(notices).toEqual(['Ignored facility=moonBase: use toteG2P, palletShip, congestion.']);
		expect(scenario.settings.robots).toBe(6);
		expect(scenarioSearch(scenario)).not.toMatch(/facility/);
	});

	it('checks a congestion floor against its own size limits, so a small custom floor reloads as it was', () => {
		// 7 is under a tote floor's minimum but a fine congestion floor.
		const { scenario, notices } = parseScenario('?facility=congestion&width=7&depth=7');
		expect(notices).toEqual([]);
		expect(scenario.floor).toMatchObject({ width: 7, depth: 7 });
		expect(parseScenario(scenarioSearch(scenario)).scenario).toEqual(scenario);
		expect(parseScenario('?facility=congestion&width=41').notices).toEqual(['Ignored width=41: floor.width: must be in [5, 40].']);
	});

	it('reads a pallet scenario: its presets, floor fields and settings, and writes it back', () => {
		const { scenario, notices } = parseScenario('?facility=palletShip&preset=medium&palletizers=4&inboundTrucksPerHour=9&robots=10');
		expect(notices).toEqual([]);
		expect(scenario).toEqual({
			...palletPresetScenario('medium'),
			floor: { ...palletPresetScenario('medium').floor, palletizers: 4 },
			settings: { inboundTrucksPerHour: 9, robots: 10 }
		});
		expect(parseScenario(scenarioSearch(scenario)).scenario).toEqual(scenario);
		// Tote-only floor fields, settings and presets are not a pallet floor's.
		const other = parseScenario('?facility=palletShip&preset=large&stations=3&packers=2');
		expect(other.scenario).toEqual(palletPresetScenario('small'));
		expect(other.notices).toEqual(['Ignored preset=large: use small, medium.']);
	});

	it('refuses an order rate above one order per tick', () => {
		expect(parseScenario('?ordersPerHour=36000').notices).toEqual([]);
		expect(parseScenario('?ordersPerHour=36001').notices).toEqual([expect.stringContaining('at most 36000')]);
		expect(parseScenario('?ordersPerHour=').notices).toHaveLength(1);
	});
});

describe('scenarioSearch', () => {
	it('writes only what differs from the preset and the defaults, and parses back', () => {
		expect(scenarioSearch(DEFAULT_SCENARIO)).toBe('');
		const scenario = {
			...presetScenario('medium'),
			seed: 9,
			speed: 4,
			floor: { ...presetScenario('medium').floor, depth: 40 },
			settings: { robots: 30, pickers: ['arm' as const, 'human' as const], ordersPerHour: 500 }
		};
		const search = scenarioSearch(scenario);
		expect(search).toBe('?preset=medium&depth=40&seed=9&speed=4&robots=30&pickers=arm%2Chuman&ordersPerHour=500');
		expect(parseScenario(search)).toEqual({ scenario, notices: [] });
	});
});
