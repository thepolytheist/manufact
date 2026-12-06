import { DEFAULT_SETTINGS } from '@manufact/sim-core';
import { describe, expect, it } from 'vitest';
import { matchingPreset, SCENARIO_PRESETS, scenarioPreset } from './presets';
import { presetScenario } from './scenario';

describe('built-in scenarios', () => {
	it('are found by id', () => {
		expect(scenarioPreset('faults')?.scenario.name).toBe('Faults on');
		expect(scenarioPreset('nope')).toBeUndefined();
	});

	it('are recognised whatever the name, engine, speed and key order', () => {
		const faults = scenarioPreset('faults')?.scenario;
		if (!faults) throw new Error('no faults preset');
		const reordered = {
			...faults,
			name: 'Mine',
			engine: '0.1.0',
			speed: 10,
			settings: Object.fromEntries(Object.entries(faults.settings).reverse())
		};
		expect(matchingPreset(reordered)?.id).toBe('faults');
		expect(matchingPreset(presetScenario('small'))?.id).toBe('small');
		expect(matchingPreset({ ...faults, seed: 1 })).toBeUndefined();
		expect(SCENARIO_PRESETS.every((p) => matchingPreset(p.scenario)?.id === p.id)).toBe(true);
	});

	it('match a setting restored to its default, but not a changed one', () => {
		const small = presetScenario('small');
		expect(matchingPreset({ ...small, settings: { ordersPerHour: DEFAULT_SETTINGS.ordersPerHour } })?.id).toBe('small');
		expect(matchingPreset({ ...small, settings: { ordersPerHour: DEFAULT_SETTINGS.ordersPerHour + 60 } })).toBeUndefined();
	});
});
