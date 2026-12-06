import { presetLayout } from '@manufact/layouts';
import { parkingSpots } from '@manufact/sim-core';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SCENARIO, parseScenario, scenarioSearch } from './scenario';

describe('parseScenario', () => {
	it('uses the defaults for an empty query', () => {
		expect(parseScenario('')).toEqual({ scenario: DEFAULT_SCENARIO, notices: [] });
	});

	it('reads every parameter', () => {
		expect(parseScenario('?preset=large&robots=200&seed=7&ordersPerHour=1000&speed=2')).toEqual({
			scenario: { preset: 'large', seed: 7, settings: { robots: 200, ordersPerHour: 1000 }, speed: 2 },
			notices: []
		});
	});

	it('ignores bad values with a notice and keeps the rest', () => {
		const { scenario, notices } = parseScenario('?preset=huge&seed=1.5&robots=abc&ordersPerHour=-3&speed=0&e2e=1');
		expect(scenario).toEqual(DEFAULT_SCENARIO);
		expect(notices).toEqual([
			expect.stringContaining('preset=huge'),
			expect.stringContaining('seed=1.5'),
			expect.stringContaining('speed=0'),
			expect.stringContaining('robots=abc'),
			expect.stringContaining('ordersPerHour=-3')
		]);
	});

	it('refuses more robots than the floor can park, per preset', () => {
		const small = parkingSpots(presetLayout('small')).length;
		expect(parseScenario(`?robots=${small}`).scenario.settings.robots).toBe(small);
		expect(parseScenario(`?robots=${small + 1}`).notices).toEqual([expect.stringContaining(`1 to ${small}`)]);
		expect(parseScenario(`?preset=large&robots=${small + 1}`).notices).toEqual([]);
	});

	it('refuses an order rate above one order per tick', () => {
		expect(parseScenario('?ordersPerHour=36000').notices).toEqual([]);
		expect(parseScenario('?ordersPerHour=36001').notices).toEqual([expect.stringContaining('0 to 36000')]);
		expect(parseScenario('?ordersPerHour=').notices).toHaveLength(1);
	});
});

describe('scenarioSearch', () => {
	it('writes only what differs from the defaults, and parses back', () => {
		expect(scenarioSearch(DEFAULT_SCENARIO)).toBe('');
		const scenario = { preset: 'medium' as const, seed: 9, settings: { robots: 30, ordersPerHour: 500 }, speed: 4 };
		const search = scenarioSearch(scenario);
		expect(search).toBe('?preset=medium&seed=9&robots=30&ordersPerHour=500&speed=4');
		expect(parseScenario(search).scenario).toEqual(scenario);
	});
});
