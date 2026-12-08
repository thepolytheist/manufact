/**
 * Scenarios: everything needed to start a run, as plain JSON. The URL, the settings panel,
 * scenario files and the headless CLI all go through `parseScenario`, so one schema decides
 * what a valid run is. Field ranges come from sim-core (`settingProblem`) and the layout
 * generators (`toteG2PProblem`, `palletShipProblem`, `congestionProblem`), so the schema can't drift from what the
 * sim accepts. What a floor holds, and which settings a scenario may set, depend on its facility.
 */
import {
	CONGESTION_PRESETS,
	type CongestionOptions,
	type CongestionPreset,
	congestionPresetOptions,
	congestionProblem,
	FLOOR_LIMITS,
	generateCongestion,
	generatePalletShip,
	generateToteG2P,
	LAYOUT_PRESETS,
	type Layout,
	type LayoutPreset,
	MAX_CONGESTION_CELLS,
	MIN_CONGESTION_CELLS,
	PALLET_PRESETS,
	type PalletPreset,
	type PalletShipOptions,
	palletPresetOptions,
	palletShipProblem,
	presetOptions,
	type ToteG2POptions,
	toteG2PProblem
} from '@manufact/layouts';
import {
	crossSettingProblem,
	DEFAULT_FACILITY,
	DEFAULT_SETTINGS,
	DEFAULT_TICK_MS,
	FACILITIES,
	FACILITY_KINDS,
	type FacilityKind,
	isValidSpeed,
	MAX_SPEED,
	type SimSettings,
	settingProblem
} from '@manufact/sim-core';
import { z } from 'zod';

export const SCENARIO_FORMAT = 'manufact-scenario';
export const SCENARIO_VERSION = 1;

/** A tote G2P floor: the generator's options, and the preset they started from, if any. */
export interface ToteFloor extends ToteG2POptions {
	preset?: LayoutPreset;
}

/** A pallet shipping floor: the generator's options, and the preset they started from, if any. */
export interface PalletFloor extends PalletShipOptions {
	preset?: PalletPreset;
}

/** A congestion demo floor: the generator's options, and the preset they started from, if any. */
export interface CongestionDemoFloor extends CongestionOptions {
	preset?: CongestionPreset;
}

/** The floor: its facility's generator options. Which one a scenario has follows its `facility`. */
export type Floor = ToteFloor | PalletFloor | CongestionDemoFloor;

/** True for a pallet floor's options (it has palletizers; no other floor does). */
export const isPalletFloor = (floor: Floor): floor is PalletFloor => 'palletizers' in floor;

/** True for a congestion floor's options (it has free cells; no other floor does). */
export const isCongestionFloor = (floor: Floor): floor is CongestionDemoFloor => 'freeCells' in floor;

/** True for a tote floor's options. */
export const isToteFloor = (floor: Floor): floor is ToteFloor => !isPalletFloor(floor) && !isCongestionFloor(floor);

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

/** Tote floor fields in the order forms and URLs list them. */
export const FLOOR_KEYS = [
	'width',
	'depth',
	'stations',
	'chargers',
	'podDensity',
	'cellSize'
] as const satisfies readonly (keyof ToteG2POptions)[];

/** Pallet floor fields in the order forms and URLs list them. */
export const PALLET_FLOOR_KEYS = [
	'width',
	'depth',
	'inboundDocks',
	'outboundDocks',
	'depalletizers',
	'palletizers',
	'chargers',
	'cellSize'
] as const satisfies readonly (keyof PalletShipOptions)[];

/** Congestion floor fields in the order forms and URLs list them. */
export const CONGESTION_FLOOR_KEYS = ['width', 'depth', 'freeCells', 'cellSize'] as const satisfies readonly (keyof CongestionOptions)[];

export type FloorKey = (typeof FLOOR_KEYS)[number] | (typeof PALLET_FLOOR_KEYS)[number] | (typeof CONGESTION_FLOOR_KEYS)[number];

/** The floor fields of a facility, in the order forms and URLs list them. */
export function floorKeys(facility: FacilityKind): readonly FloorKey[] {
	return facility === 'palletShip' ? PALLET_FLOOR_KEYS : facility === 'congestion' ? CONGESTION_FLOOR_KEYS : FLOOR_KEYS;
}

/** The floor presets of a facility. */
export function floorPresets(facility: FacilityKind): readonly string[] {
	return facility === 'palletShip' ? PALLET_PRESETS : facility === 'congestion' ? CONGESTION_PRESETS : LAYOUT_PRESETS;
}

/**
 * Why `value` is not valid for floor field `key` on its own, or null. Limits that depend on the width
 * are checked with the whole floor. Congestion floors have their own size limits.
 */
export function floorFieldProblem(key: FloorKey, value: unknown, facility: FacilityKind = DEFAULT_FACILITY): string | null {
	const whole = key !== 'podDensity' && key !== 'cellSize';
	if (typeof value !== 'number' || !Number.isFinite(value) || (whole && !Number.isInteger(value))) {
		return `must be a ${whole ? 'whole number' : 'number'}`;
	}
	const { maxCellSize } = FLOOR_LIMITS;
	const [minCells, maxCells] =
		facility === 'congestion' ? [MIN_CONGESTION_CELLS, MAX_CONGESTION_CELLS] : [FLOOR_LIMITS.minCells, FLOOR_LIMITS.maxCells];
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

const floorSchema = (kind: FacilityKind) =>
	z
		.object({
			preset: z.enum(floorPresets(kind) as [string, ...string[]]).optional(),
			...(Object.fromEntries(floorKeys(kind).map((k) => [k, checked<number>((v) => floorFieldProblem(k, v, kind))])) as Record<
				string,
				z.ZodType<number>
			>)
		})
		.strict();

const settingsSchema = (keys: readonly (keyof SimSettings)[]) =>
	z
		.object(Object.fromEntries(keys.map((k) => [k, checked<unknown>((v) => settingProblem(k, v)).optional()])))
		.strict()
		// A setting is either given or left out; one present as `undefined` would replace its default.
		.superRefine((settings, ctx) => {
			for (const [key, value] of Object.entries(settings)) {
				if (value === undefined) ctx.addIssue({ code: 'custom', path: [key], message: 'must be a value; leave it out for the default' });
			}
		});

/** Each facility's floor and settings schemas: a scenario may only set the settings its facility reads. */
const FACILITY_SCHEMAS = Object.fromEntries(
	FACILITY_KINDS.map((kind) => [kind, { floor: floorSchema(kind), settings: settingsSchema(FACILITIES[kind].settingKeys) }])
) as unknown as Record<FacilityKind, { floor: z.ZodType; settings: z.ZodType }>;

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
		floor: z.unknown(),
		settings: z.unknown()
	})
	.strict()
	// The floor and settings are checked as the scenario's facility's (tote G2P when it names none).
	.superRefine((scenario, ctx) => {
		const kind = scenario.facility ?? DEFAULT_FACILITY;
		if (!Object.hasOwn(FACILITY_SCHEMAS, kind)) return;
		for (const part of ['floor', 'settings'] as const) {
			const result = FACILITY_SCHEMAS[kind][part].safeParse(scenario[part]);
			if (result.success) continue;
			for (const issue of result.error.issues) ctx.addIssue({ code: 'custom', path: [part, ...issue.path], message: issue.message });
		}
	});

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
	const kind = scenarioFacility(scenario);
	const floor = isPalletFloor(scenario.floor)
		? palletShipProblem(scenario.floor)
		: isCongestionFloor(scenario.floor)
			? congestionProblem(scenario.floor)
			: toteG2PProblem(scenario.floor);
	if (floor) return [{ path: ['floor', floor.key], message: floor.problem }];
	const settings = effectiveSettings(scenario);
	const cross = crossSettingProblem(settings, scenario.tickMs);
	if (cross) return [{ path: ['settings', cross.key], message: cross.problem }];
	const seed = FACILITIES[kind].seedProblem(floorLayout(scenario.floor), settings);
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

/** A pallet floor preset's default scenario: seed 42, the pallet floor's default settings, real time. */
export function palletPresetScenario(preset: PalletPreset): Scenario {
	return {
		format: SCENARIO_FORMAT,
		version: SCENARIO_VERSION,
		facility: 'palletShip',
		seed: 42,
		tickMs: DEFAULT_TICK_MS,
		speed: 1,
		floor: { preset, ...palletPresetOptions(preset) },
		settings: {}
	};
}

/** A congestion floor preset's default scenario: seed 42, the congestion floor's default settings, real time. */
export function congestionPresetScenario(preset: CongestionPreset): Scenario {
	return {
		format: SCENARIO_FORMAT,
		version: SCENARIO_VERSION,
		facility: 'congestion',
		seed: 42,
		tickMs: DEFAULT_TICK_MS,
		speed: 1,
		floor: { preset, ...congestionPresetOptions(preset) },
		settings: {}
	};
}

/** The default scenario of a facility on one of its floor presets. */
export function facilityPresetScenario(facility: FacilityKind, preset: string): Scenario {
	if (facility === 'palletShip') return palletPresetScenario(preset as PalletPreset);
	if (facility === 'congestion') return congestionPresetScenario(preset as CongestionPreset);
	return presetScenario(preset as LayoutPreset);
}

/** The floor options of a facility's preset. */
export function floorPresetOptions(facility: FacilityKind, preset: string): Floor {
	if (facility === 'palletShip') return palletPresetOptions(preset as PalletPreset);
	if (facility === 'congestion') return congestionPresetOptions(preset as CongestionPreset);
	return presetOptions(preset as LayoutPreset);
}

/** The settings a run of this scenario starts with: the engine's defaults, its facility's, then the scenario's own. */
export function effectiveSettings(scenario: Pick<Scenario, 'settings' | 'facility'>): SimSettings {
	return { ...DEFAULT_SETTINGS, ...FACILITIES[scenarioFacility(scenario)].defaultSettings, ...scenario.settings };
}

/** Floors generated recently, by their options: layouts are immutable, and callers cache per layout object. */
const layouts = new Map<string, Layout>();
const MAX_CACHED_LAYOUTS = 8;

/** The layout a floor generates. The same options give the same (shared, read-only) object while it is cached. */
export function floorLayout(floor: Floor): Layout {
	if (isPalletFloor(floor)) {
		const { width, depth, cellSize, inboundDocks, outboundDocks, depalletizers, palletizers, chargers } = floor;
		const options = { width, depth, cellSize, inboundDocks, outboundDocks, depalletizers, palletizers, chargers };
		return cached(JSON.stringify(['palletShip', options]), () => generatePalletShip(options));
	}
	if (isCongestionFloor(floor)) {
		const { width, depth, cellSize, freeCells } = floor;
		const options = { width, depth, cellSize, freeCells };
		return cached(JSON.stringify(['congestion', options]), () => generateCongestion(options));
	}
	const { width, depth, cellSize, podDensity, stations, chargers } = floor;
	return cached(JSON.stringify([width, depth, cellSize, podDensity, stations, chargers]), () =>
		generateToteG2P({ width, depth, cellSize, podDensity, stations, chargers })
	);
}

function cached(key: string, make: () => Layout): Layout {
	let layout = layouts.get(key);
	if (!layout) {
		layout = make();
		if (layouts.size >= MAX_CACHED_LAYOUTS) layouts.delete(layouts.keys().next().value as string);
		layouts.set(key, layout);
	}
	return layout;
}

/** The kind of warehouse a scenario runs: the one it names, or tote G2P. */
export function scenarioFacility(scenario: Pick<Scenario, 'facility'>): FacilityKind {
	return scenario.facility ?? DEFAULT_FACILITY;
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
