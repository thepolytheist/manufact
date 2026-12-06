/**
 * Scenario files are the save format: exporting a scenario and importing it again must give
 * an identical run. Checked for every built-in scenario, through JSON text, as a file would be.
 */
import { parseScenario, SCENARIO_PRESETS, type Scenario, simOptions } from '@manufact/protocol';
import { createSim } from '@manufact/sim-core';
import { describe, expect, it } from 'vitest';

const hashAfter = (scenario: Scenario, ticks: number) => {
	const sim = createSim(simOptions(scenario));
	sim.step(ticks);
	return sim.hash();
};

describe('scenario round trip', () => {
	for (const { id, scenario } of SCENARIO_PRESETS) {
		it(`exporting and importing "${id}" gives an identical run`, { timeout: 60_000 }, () => {
			const text = JSON.stringify({ ...scenario, engine: 'any' }, null, 2);
			const result = parseScenario(text);
			if (!result.ok) throw new Error(result.problems.join('\n'));
			const { engine: _, ...imported } = result.scenario;
			expect(imported).toEqual(scenario);
			// The large floor is slow to step: fewer ticks still cover seeding, orders and motion.
			const ticks = id === 'large-benchmark' ? 300 : 2000;
			expect(hashAfter(result.scenario, ticks)).toBe(hashAfter(scenario, ticks));
		});
	}

	it('every built-in scenario is valid and has its own id and name', () => {
		expect(new Set(SCENARIO_PRESETS.map((p) => p.id)).size).toBe(SCENARIO_PRESETS.length);
		expect(new Set(SCENARIO_PRESETS.map((p) => p.scenario.name)).size).toBe(SCENARIO_PRESETS.length);
		for (const { scenario } of SCENARIO_PRESETS) expect(parseScenario(scenario).ok).toBe(true);
	});
});
