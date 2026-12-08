/**
 * The scenario in the page URL, so a reload or a shared link reproduces the run:
 * `?preset=large&width=120&robots=200&ordersPerHour=1000&seed=7`. `facility` picks the kind of
 * facility (tote goods-to-person when left out, so older links still work), `preset` the starting
 * floor; floor fields, `seed`, `speed`, `tickMs` and any setting override it. Anything missing
 * uses the default; anything the scenario schema refuses is ignored with a notice, so a typo
 * never leaves a blank page. Parameters are checked together, so whatever `scenarioSearch`
 * writes for a valid scenario reads back as the same scenario.
 */
import {
	parseScenario as checkScenario,
	facilityPresetScenario,
	floorFieldProblem,
	floorKeys,
	floorPresetOptions,
	floorPresets,
	presetScenario,
	runFieldProblem,
	type Scenario,
	scenarioFacility
} from '@manufact/protocol';
import { DEFAULT_FACILITY, FACILITIES, FACILITY_KINDS, type FacilityKind, type SimSettings, settingProblem } from '@manufact/sim-core';

export const DEFAULT_SCENARIO: Scenario = presetScenario('small');

/** The floor preset a facility starts from when the URL names none. */
const DEFAULT_PRESET = 'small';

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

/** One URL parameter, as the change it makes to a scenario. */
interface Param {
	name: string;
	/** Where its problems are reported, as the schema names it: `seed`, `floor.width`, `settings.robots`. */
	path: string;
	problem: string | null;
	apply: (scenario: Scenario) => Scenario;
}

export function parseScenario(search: string): ParsedScenario {
	const params = new URLSearchParams(search);
	const notices: string[] = [];
	// The facility comes first: the preset and every other parameter are read as that facility's.
	let facility: FacilityKind = DEFAULT_FACILITY;
	const named = params.get('facility');
	if (named !== null) {
		if ((FACILITY_KINDS as readonly string[]).includes(named)) facility = named as FacilityKind;
		else notices.push(`Ignored facility=${named}: use ${FACILITY_KINDS.join(', ')}.`);
	}
	const preset = params.get('preset');
	const presets = floorPresets(facility);
	let base = facilityPresetScenario(facility, DEFAULT_PRESET);
	if (preset !== null) {
		if (presets.includes(preset)) base = facilityPresetScenario(facility, preset);
		else notices.push(`Ignored preset=${preset}: use ${presets.join(', ')}.`);
	}
	const ignore = (name: string, problems: string) => notices.push(`Ignored ${name}=${params.get(name)}: ${problems}.`);

	// Pass 1: each parameter on its own (type and range), without building a floor.
	const found: Param[] = [];
	for (const key of floorKeys(facility)) {
		const raw = params.get(key);
		if (raw === null) continue;
		const value = numberValue(raw);
		found.push({
			name: key,
			path: `floor.${key}`,
			problem: floorFieldProblem(key, value, facility),
			apply: (s) => ({ ...s, floor: { ...s.floor, [key]: value } })
		});
	}
	for (const key of RUN_KEYS) {
		const raw = params.get(key);
		if (raw === null) continue;
		const value = numberValue(raw);
		found.push({ name: key, path: key, problem: runFieldProblem(key, value), apply: (s) => ({ ...s, [key]: value }) });
	}
	for (const key of FACILITIES[facility].settingKeys) {
		const raw = params.get(key);
		if (raw === null) continue;
		const value = settingValue(key, raw);
		found.push({
			name: key,
			path: `settings.${key}`,
			problem: settingProblem(key, value),
			apply: (s) => ({ ...s, settings: { ...s.settings, [key]: value } })
		});
	}
	const valid = found.filter((p) => {
		if (p.problem !== null) ignore(p.name, `${p.path}: ${p.problem}`);
		return p.problem === null;
	});

	// Pass 2: all of them together, so values that depend on each other (a charge threshold and
	// target, robots and floor size) are judged as a set, and the floor is built once.
	const whole = checkScenario(valid.reduce((s, p) => p.apply(s), base));
	if (whole.ok) return { scenario: whole.scenario, notices };

	// Some combination doesn't work: add them one at a time, each checked with everything accepted
	// before it, so a bad one is dropped alone. One that fails is tried again at the end, after the
	// values it may depend on (the floor comes first: whether a robot count fits depends on it).
	let scenario = base;
	const tryAdd = (p: Param) => {
		const result = checkScenario(p.apply(scenario));
		if (result.ok) scenario = result.scenario;
		return result;
	};
	const retry = valid.filter((p) => !tryAdd(p).ok);
	for (const p of retry) {
		const result = tryAdd(p);
		if (!result.ok) ignore(p.name, result.problems.join('; '));
	}
	return { scenario, notices };
}

/** The query string for a scenario: only what differs from its preset and the defaults. */
export function scenarioSearch(scenario: Scenario): string {
	const params = new URLSearchParams();
	const facility = scenarioFacility(scenario);
	if (facility !== DEFAULT_FACILITY) params.set('facility', facility);
	const preset = scenario.floor.preset ?? DEFAULT_PRESET;
	if (preset !== DEFAULT_PRESET) params.set('preset', preset);
	const base = floorPresetOptions(facility, preset) as unknown as Record<string, unknown>;
	const floor = scenario.floor as unknown as Record<string, unknown>;
	for (const key of floorKeys(facility)) if (floor[key] !== base[key]) params.set(key, String(floor[key]));
	for (const key of RUN_KEYS) if (scenario[key] !== DEFAULT_SCENARIO[key]) params.set(key, String(scenario[key]));
	for (const key of FACILITIES[facility].settingKeys) {
		const value = scenario.settings[key];
		if (value !== undefined) params.set(key, Array.isArray(value) ? value.join(',') : String(value));
	}
	const s = params.toString();
	return s === '' ? '' : `?${s}`;
}
