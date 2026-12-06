/**
 * The scenario comes from the URL until the settings panel arrives (M6):
 * `?preset=large&robots=200&seed=42&ordersPerHour=1000&speed=2`. Anything missing uses the
 * default; anything invalid is ignored with a notice, so a typo never leaves a blank page.
 */
import { LAYOUT_PRESETS, type LayoutPreset, presetLayout } from '@manufact/layouts';
import type { Scenario } from '@manufact/protocol';
import { DEFAULT_SETTINGS, DEFAULT_TICK_MS, isValidSpeed, MAX_SPEED, parkingSpots, validateSettings } from '@manufact/sim-core';

export const DEFAULT_SCENARIO: Scenario = { preset: 'small', seed: 42, settings: {}, speed: 1 };

/** The URL parameters a scenario reads. */
export const SCENARIO_PARAMS = ['preset', 'seed', 'robots', 'ordersPerHour', 'speed'] as const;

export interface ParsedScenario {
	scenario: Scenario;
	/** What was ignored, and why. */
	notices: string[];
}

export function parseScenario(search: string): ParsedScenario {
	const params = new URLSearchParams(search);
	const notices: string[] = [];
	const scenario: Scenario = { ...DEFAULT_SCENARIO, settings: {} };
	const ignore = (name: string, value: string, why: string) => notices.push(`Ignored ${name}=${value}: ${why}.`);
	const number = (name: string, check: (n: number) => boolean, why: string): number | undefined => {
		const raw = params.get(name);
		if (raw === null) return undefined;
		const n = raw.trim() === '' ? Number.NaN : Number(raw);
		if (check(n)) return n;
		ignore(name, raw, why);
		return undefined;
	};

	const preset = params.get('preset');
	if (preset !== null) {
		if ((LAYOUT_PRESETS as readonly string[]).includes(preset)) scenario.preset = preset as LayoutPreset;
		else ignore('preset', preset, `use ${LAYOUT_PRESETS.join(', ')}`);
	}
	const seed = number('seed', Number.isSafeInteger, 'must be a whole number');
	if (seed !== undefined) scenario.seed = seed;
	const speed = number('speed', isValidSpeed, `must be above 0 and at most ${MAX_SPEED}`);
	if (speed !== undefined) scenario.speed = speed;

	const spots = parkingSpots(presetLayout(scenario.preset)).length;
	const robots = number(
		'robots',
		(n) => Number.isSafeInteger(n) && n >= 1 && n <= spots,
		`the ${scenario.preset} floor takes 1 to ${spots}`
	);
	if (robots !== undefined) scenario.settings.robots = robots;
	const rate = number(
		'ordersPerHour',
		(n) => {
			if (!Number.isFinite(n) || n < 0) return false;
			try {
				validateSettings({ ...DEFAULT_SETTINGS, ordersPerHour: n }, DEFAULT_TICK_MS);
				return true;
			} catch {
				return false;
			}
		},
		`must be 0 to ${3_600_000 / DEFAULT_TICK_MS}`
	);
	if (rate !== undefined) scenario.settings.ordersPerHour = rate;
	return { scenario, notices };
}

/** The query string for a scenario: only what differs from the defaults. */
export function scenarioSearch(scenario: Scenario): string {
	const params = new URLSearchParams();
	if (scenario.preset !== DEFAULT_SCENARIO.preset) params.set('preset', scenario.preset);
	if (scenario.seed !== DEFAULT_SCENARIO.seed) params.set('seed', String(scenario.seed));
	if (scenario.settings.robots !== undefined) params.set('robots', String(scenario.settings.robots));
	if (scenario.settings.ordersPerHour !== undefined) params.set('ordersPerHour', String(scenario.settings.ordersPerHour));
	if (scenario.speed !== DEFAULT_SCENARIO.speed) params.set('speed', String(scenario.speed));
	const s = params.toString();
	return s === '' ? '' : `?${s}`;
}
