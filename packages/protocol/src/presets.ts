/**
 * Built-in scenarios: complete, valid starting points that ship with the app. Each is a plain
 * scenario, so it can be exported, edited and imported like any other.
 */
import { hashValue } from '@manufact/sim-core';
import { congestionPresetScenario, effectiveSettings, palletPresetScenario, presetScenario, type Scenario } from './scenario';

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
	},
	{
		id: 'pallet-small',
		scenario: named('Pallet cross-dock (small)', palletPresetScenario('small'), {}),
		description: '24 × 14 cells, 3 inbound and 3 outbound docks, 2 depalletizers, 3 palletizers, 8 forklifts.'
	},
	{
		id: 'pallet-busy',
		scenario: named('Pallet center (busy)', palletPresetScenario('medium'), {
			robots: 16,
			ordersPerHour: 45,
			inboundTrucksPerHour: 12
		}),
		description: '40 × 20 cells, 11 docks, 3 depalletizers, 6 palletizers, 16 forklifts, 45 store orders an hour.'
	},
	{
		id: 'pallet-faults',
		scenario: named('Pallet faults on', palletPresetScenario('small'), {
			robotFaultsPerHour: 3,
			podDropsPerHour: 1,
			stationFaultsPerHour: 1
		}),
		description: 'The small pallet floor with background forklift, pallet-drop and depalletizer or palletizer faults.'
	},
	{
		id: 'congestion-packed',
		scenario: named('Congestion demo (packed)', congestionPresetScenario('packed'), {}),
		description: '14 × 14 cells packed with 143 robots and 2 free cells; one robot crosses west–east, the rest north–south.'
	},
	{
		id: 'congestion-small',
		scenario: named('Congestion demo (small)', congestionPresetScenario('small'), {}),
		description: '9 × 9 cells packed with 48 robots and 2 free cells, for watching each move.'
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
