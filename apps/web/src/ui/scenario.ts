/**
 * The scenario in the page URL, so a reload or a shared link reproduces the run:
 * `?preset=large&width=120&robots=200&ordersPerHour=1000&seed=7`. `preset` picks the starting
 * floor; floor fields, `seed`, `speed`, `tickMs` and any setting override it. Anything missing
 * uses the default; anything the scenario schema refuses is ignored with a notice, so a typo
 * never leaves a blank page.
 */
import { LAYOUT_PRESETS, type LayoutPreset, presetOptions } from '@manufact/layouts';
import { parseScenario as checkScenario, FLOOR_KEYS, presetScenario, type Scenario } from '@manufact/protocol';
import { SETTING_KEYS, type SimSettings } from '@manufact/sim-core';

export const DEFAULT_SCENARIO: Scenario = presetScenario('small');

const RUN_KEYS = ['seed', 'speed', 'tickMs'] as const;

export interface ParsedScenario {
	scenario: Scenario;
	/** What was ignored, and why. */
	notices: string[];
}

/** A URL value as the setting's type: lists are comma-separated, text stays text, the rest are numbers. */
function settingValue(key: keyof SimSettings, raw: string): unknown {
	if (key === 'pickers') return raw === '' ? [] : raw.split(',');
	if (key === 'picker' || key === 'allocator') return raw;
	return raw.trim() === '' ? Number.NaN : Number(raw);
}

const numberValue = (raw: string): number => (raw.trim() === '' ? Number.NaN : Number(raw));

export function parseScenario(search: string): ParsedScenario {
	const params = new URLSearchParams(search);
	const notices: string[] = [];
	const preset = params.get('preset');
	let scenario = DEFAULT_SCENARIO;
	if (preset !== null) {
		if ((LAYOUT_PRESETS as readonly string[]).includes(preset)) scenario = presetScenario(preset as LayoutPreset);
		else notices.push(`Ignored preset=${preset}: use ${LAYOUT_PRESETS.join(', ')}.`);
	}
	// One parameter at a time, each checked with everything accepted before it, so a bad one is
	// dropped alone. Floor first: whether a robot count fits depends on the floor.
	const attempt = (name: string, next: Scenario) => {
		const result = checkScenario(next);
		if (result.ok) scenario = result.scenario;
		else notices.push(`Ignored ${name}=${params.get(name)}: ${result.problems.join('; ')}.`);
	};
	for (const key of FLOOR_KEYS) {
		const raw = params.get(key);
		if (raw !== null) attempt(key, { ...scenario, floor: { ...scenario.floor, [key]: numberValue(raw) } });
	}
	for (const key of RUN_KEYS) {
		const raw = params.get(key);
		if (raw !== null) attempt(key, { ...scenario, [key]: numberValue(raw) });
	}
	for (const key of SETTING_KEYS) {
		const raw = params.get(key);
		if (raw !== null) attempt(key, { ...scenario, settings: { ...scenario.settings, [key]: settingValue(key, raw) } });
	}
	return { scenario, notices };
}

/** The query string for a scenario: only what differs from its preset and the defaults. */
export function scenarioSearch(scenario: Scenario): string {
	const params = new URLSearchParams();
	const preset = scenario.floor.preset ?? DEFAULT_SCENARIO.floor.preset ?? 'small';
	if (preset !== DEFAULT_SCENARIO.floor.preset) params.set('preset', preset);
	const base = presetOptions(preset);
	for (const key of FLOOR_KEYS) if (scenario.floor[key] !== base[key]) params.set(key, String(scenario.floor[key]));
	for (const key of RUN_KEYS) if (scenario[key] !== DEFAULT_SCENARIO[key]) params.set(key, String(scenario[key]));
	for (const key of SETTING_KEYS) {
		const value = scenario.settings[key];
		if (value !== undefined) params.set(key, Array.isArray(value) ? value.join(',') : String(value));
	}
	const s = params.toString();
	return s === '' ? '' : `?${s}`;
}
