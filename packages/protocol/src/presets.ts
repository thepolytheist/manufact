/**
 * Built-in scenarios: complete, valid starting points that ship with the app. Each is a plain
 * scenario, so it can be exported, edited and imported like any other.
 */
import { hashValue } from '@manufact/sim-core';
import { effectiveSettings, presetScenario, type Scenario } from './scenario';

export interface ScenarioPreset {
	/** Stable id, for menus and tests. */
	id: string;
	scenario: Scenario;
	/** One line on what it shows. */
	description: string;
}

const named = (name: string, base: Scenario, settings: Scenario['settings']): Scenario => ({ ...base, name, settings });

export const SCENARIO_PRESETS: readonly ScenarioPreset[] = [
	{
		id: 'small',
		scenario: named('Small floor', presetScenario('small'), {}),
		description: '24 × 16 cells, 2 pick stations, 10 robots, 240 orders an hour.'
	},
	{
		id: 'medium',
		scenario: named('Medium floor', presetScenario('medium'), { robots: 30, ordersPerHour: 480, packers: 4 }),
		description: '48 × 32 cells, 4 pick stations, 30 robots, 4 packers, 480 orders an hour.'
	},
	{
		id: 'large-benchmark',
		scenario: named('Large floor benchmark', presetScenario('large'), { robots: 200, ordersPerHour: 1000 }),
		// The same run as the benchmark command in AGENTS.md. Two packers can't keep up with this rate: it measures the sim, not the floor.
		description: 'The large-floor benchmark: 96 × 64 cells, 8 stations, 200 robots, 1000 orders an hour.'
	},
	{
		id: 'arms',
		scenario: named('Robotic arms', presetScenario('small'), { picker: 'arm' }),
		description: 'The small floor with a robotic arm at every pick station.'
	},
	{
		id: 'faults',
		scenario: named('Faults on', presetScenario('small'), {
			robotFaultsPerHour: 6,
			podDropsPerHour: 2,
			stationFaultsPerHour: 1,
			mislabelRate: 0.01
		}),
		description: 'The small floor with background robot, pod, station and item faults.'
	},
	{
		id: 'peak',
		scenario: named('Peak demand', presetScenario('small'), { robots: 14, ordersPerHour: 320, expressShare: 0.3 }),
		description: 'The small floor near its packing capacity: 320 orders an hour, 30 % express, 14 robots.'
	}
];

/** The built-in scenario with this id. */
export function scenarioPreset(id: string): ScenarioPreset | undefined {
	return SCENARIO_PRESETS.find((p) => p.id === id);
}

// Settings compare by their effect: a setting restored to its default matches one left out.
const comparable = ({ name: _n, engine: _e, speed: _s, ...rest }: Scenario) => hashValue({ ...rest, settings: effectiveSettings(rest) });

/** The built-in scenario this one is, ignoring its name, engine and speed; undefined once anything else differs. */
export function matchingPreset(scenario: Scenario): ScenarioPreset | undefined {
	const key = comparable(scenario);
	return SCENARIO_PRESETS.find((p) => comparable(p.scenario) === key);
}
