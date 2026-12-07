/**
 * Scenarios: everything needed to start a run, as plain JSON. The URL, the settings panel,
 * scenario files and the headless CLI all go through `parseScenario`, so one schema decides
 * what a valid run is. Field ranges come from sim-core (`settingProblem`) and the layout
 * generator (`toteG2PProblem`), so the schema can't drift from what the sim accepts.
 */
import {
	FLOOR_LIMITS,
	generateToteG2P,
	LAYOUT_PRESETS,
	type Layout,
	type LayoutPreset,
	presetOptions,
	type ToteG2POptions,
	toteG2PProblem
} from '@manufact/layouts';
import {
	crossSettingProblem,
	DEFAULT_SETTINGS,
	DEFAULT_TICK_MS,
	FACILITY_KINDS,
	type FacilityKind,
	isValidSpeed,
	MAX_SPEED,
	SETTING_KEYS,
	type SimSettings,
	seedProblem,
	settingProblem
} from '@manufact/sim-core';
import { z } from 'zod';

export const SCENARIO_FORMAT = 'manufact-scenario';
export const SCENARIO_VERSION = 1;

/** The floor: the tote G2P generator's options, and the preset they started from, if any. */
export interface Floor extends ToteG2POptions {
	preset?: LayoutPreset;
}

/** What to run. Plain JSON: this is also the scenario file format. */
export interface Scenario {
	format: typeof SCENARIO_FORMAT;
	version: typeof SCENARIO_VERSION;
	/** The kind of warehouse. Left out for tote G2P, the default, so older files still load. */
	facility?: FacilityKind;
	name?: string;
	/** The engine version that wrote the file. Informational: a different one still loads. */
	engine?: string;
	seed: number;
	/** Simulated ms per tick. */
	tickMs: number;
	/** Starting speed, as a multiple of real time. */
	speed: number;
	floor: Floor;
	/** Settings over the defaults. */
	settings: Partial<SimSettings>;
}

/** Tick lengths a scenario may use, in ms. */
export const TICK_MS_RANGE = { min: 10, max: 1000 } as const;

/** Floor fields in the order forms and URLs list them. */
export const FLOOR_KEYS = [
	'width',
	'depth',
	'stations',
	'chargers',
	'podDensity',
	'cellSize'
] as const satisfies readonly (keyof ToteG2POptions)[];
export type FloorKey = (typeof FLOOR_KEYS)[number];

/** Why `value` is not valid for floor field `key` on its own, or null. Limits that depend on the width are checked with the whole floor. */
export function floorFieldProblem(key: FloorKey, value: unknown): string | null {
	const whole = key !== 'podDensity' && key !== 'cellSize';
	if (typeof value !== 'number' || !Number.isFinite(value) || (whole && !Number.isInteger(value))) {
		return `must be a ${whole ? 'whole number' : 'number'}`;
	}
	const { minCells, maxCells, maxCellSize } = FLOOR_LIMITS;
	if (key === 'width' || key === 'depth') return value >= minCells && value <= maxCells ? null : `must be in [${minCells}, ${maxCells}]`;
	if (key === 'podDensity') return value > 0 && value <= 1 ? null : 'must be in (0, 1]';
	if (key === 'cellSize') return value > 0 && value <= maxCellSize ? null : `must be in (0, ${maxCellSize}]`;
	return value >= 1 ? null : 'must be at least 1';
}

/** Why `value` is not valid for a top-level scenario field, or null. */
export function runFieldProblem(key: 'seed' | 'tickMs' | 'speed', value: unknown): string | null {
	if (key === 'seed') return Number.isSafeInteger(value) ? null : 'must be a whole number';
	if (key === 'speed') return isValidSpeed(value) ? null : `must be above 0 and at most ${MAX_SPEED}`;
	const { min, max } = TICK_MS_RANGE;
	return Number.isInteger(value) && (value as number) >= min && (value as number) <= max
		? null
		: `must be a whole number in [${min}, ${max}]`;
}

/** A schema for one value, checked by a function that says what is wrong with it. */
const checked = <T>(problem: (value: unknown) => string | null) =>
	z.custom<T>().superRefine((value, ctx) => {
		const p = problem(value);
		if (p) ctx.addIssue({ code: 'custom', message: p });
	});

const FloorSchema = z
	.object({
		preset: z.enum(LAYOUT_PRESETS as [LayoutPreset, ...LayoutPreset[]]).optional(),
		...(Object.fromEntries(FLOOR_KEYS.map((k) => [k, checked<number>((v) => floorFieldProblem(k, v))])) as unknown as Record<
			FloorKey,
			z.ZodType<number>
		>)
	})
	.strict();

const SettingsSchema = z
	.object(
		Object.fromEntries(SETTING_KEYS.map((k) => [k, checked<SimSettings[typeof k]>((v) => settingProblem(k, v)).optional()])) as unknown as {
			[K in keyof SimSettings]: z.ZodOptional<z.ZodType<SimSettings[K]>>;
		}
	)
	.strict()
	// A setting is either given or left out; one present as `undefined` would replace its default.
	.superRefine((settings, ctx) => {
		for (const [key, value] of Object.entries(settings)) {
			if (value === undefined) ctx.addIssue({ code: 'custom', path: [key], message: 'must be a value; leave it out for the default' });
		}
	});

/** The shape of a scenario, field by field. `ScenarioSchema` adds the checks across fields. */
export const ScenarioShape = z
	.object({
		format: z.literal(SCENARIO_FORMAT),
		version: z.literal(SCENARIO_VERSION),
		facility: z.enum(FACILITY_KINDS as [FacilityKind, ...FacilityKind[]]).optional(),
		name: z.string().max(200).optional(),
		engine: z.string().max(50).optional(),
		seed: checked<number>((v) => runFieldProblem('seed', v)),
		tickMs: checked<number>((v) => runFieldProblem('tickMs', v)),
		speed: checked<number>((v) => runFieldProblem('speed', v)),
		floor: FloorSchema,
		settings: SettingsSchema
	})
	.strict();

/** A problem that spans fields, with the path of the field to blame. */
export interface ScenarioIssue {
	path: (string | number)[];
	message: string;
}

/**
 * Checks across fields of a scenario whose fields are each valid: the floor as a whole,
 * settings against each other and the tick, and what the floor has room for.
 */
export function crossProblems(scenario: Scenario): ScenarioIssue[] {
	const floor = toteG2PProblem(scenario.floor);
	if (floor) return [{ path: ['floor', floor.key], message: floor.problem }];
	const settings = effectiveSettings(scenario);
	const cross = crossSettingProblem(settings, scenario.tickMs);
	if (cross) return [{ path: ['settings', cross.key], message: cross.problem }];
	const seed = seedProblem(floorLayout(scenario.floor), settings);
	if (seed) return [{ path: seed.key ? ['settings', seed.key] : ['floor'], message: seed.problem }];
	return [];
}

/** The full schema: each field, then the checks across them. */
export const ScenarioSchema = ScenarioShape.superRefine((scenario, ctx) => {
	// Zod runs refinements even when a field failed; the checks across fields need every field valid.
	if (!ScenarioShape.safeParse(scenario).success) return;
	for (const issue of crossProblems(scenario as Scenario)) ctx.addIssue({ code: 'custom', ...issue });
});

/** One line per problem, naming the field: `settings.chargeTarget: must be above …`. */
export function formatIssue(issue: { path: readonly PropertyKey[]; message: string }): string {
	const path = issue.path.map(String).join('.');
	return path === '' ? issue.message : `${path}: ${issue.message}`;
}

export type ParseResult = { ok: true; scenario: Scenario } | { ok: false; problems: string[]; issues: ScenarioIssue[] };

/** Validates a scenario: a parsed JSON value, or JSON text (a scenario file). */
export function parseScenario(input: unknown): ParseResult {
	let value = input;
	if (typeof input === 'string') {
		try {
			value = JSON.parse(input);
		} catch (error) {
			const message = `not JSON: ${error instanceof Error ? error.message : String(error)}`;
			return { ok: false, problems: [message], issues: [{ path: [], message }] };
		}
	}
	const result = ScenarioSchema.safeParse(value);
	if (result.success) return { ok: true, scenario: result.data as Scenario };
	const issues = result.error.issues.map((i) => ({ path: i.path.map((p) => (typeof p === 'number' ? p : String(p))), message: i.message }));
	return { ok: false, problems: issues.map(formatIssue), issues };
}

/** True if `value` is a complete, valid scenario. */
export function isScenario(value: unknown): value is Scenario {
	return ScenarioSchema.safeParse(value).success;
}

/** The default scenario on a preset floor: seed 42, default settings, real time. */
export function presetScenario(preset: LayoutPreset): Scenario {
	return {
		format: SCENARIO_FORMAT,
		version: SCENARIO_VERSION,
		seed: 42,
		tickMs: DEFAULT_TICK_MS,
		speed: 1,
		floor: { preset, ...presetOptions(preset) },
		settings: {}
	};
}

/** The settings a run of this scenario starts with: the defaults, then the scenario's own. */
export function effectiveSettings(scenario: Pick<Scenario, 'settings'>): SimSettings {
	return { ...DEFAULT_SETTINGS, ...scenario.settings };
}

/** Floors generated recently, by their options: layouts are immutable, and callers cache per layout object. */
const layouts = new Map<string, Layout>();
const MAX_CACHED_LAYOUTS = 8;

/** The layout a floor generates. The same options give the same (shared, read-only) object while it is cached. */
export function floorLayout(floor: Floor): Layout {
	const { width, depth, cellSize, podDensity, stations, chargers } = floor;
	const key = JSON.stringify([width, depth, cellSize, podDensity, stations, chargers]);
	let layout = layouts.get(key);
	if (!layout) {
		layout = generateToteG2P({ width, depth, cellSize, podDensity, stations, chargers });
		if (layouts.size >= MAX_CACHED_LAYOUTS) layouts.delete(layouts.keys().next().value as string);
		layouts.set(key, layout);
	}
	return layout;
}

/** The kind of warehouse a scenario runs: the one it names, or tote G2P. */
export function scenarioFacility(scenario: Pick<Scenario, 'facility'>): FacilityKind {
	return scenario.facility ?? 'toteG2P';
}

/** What `createSim` needs to start this scenario. The runner and the headless CLI both use it, so a scenario runs the same everywhere. */
export function simOptions(scenario: Scenario): {
	facility: FacilityKind;
	seed: number;
	tickMs: number;
	layout: Layout;
	settings: Partial<SimSettings>;
} {
	return {
		facility: scenarioFacility(scenario),
		seed: scenario.seed,
		tickMs: scenario.tickMs,
		layout: floorLayout(scenario.floor),
		settings: { ...scenario.settings }
	};
}
