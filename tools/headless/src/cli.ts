import { LAYOUT_PRESETS, type LayoutPreset } from '@manufact/layouts';
import { parseScenario, presetScenario, type Scenario, simOptions } from '@manufact/protocol';
import {
	type CommandRecord,
	count,
	createSim,
	ENGINE_VERSION,
	ENTITY_KINDS,
	isSimCommand,
	type MetricsSummary,
	metricsSummary,
	type SimSettings
} from '@manufact/sim-core';

export interface Options {
	preset: LayoutPreset;
	seed: number;
	/** How long to run, in ticks. With `--hours`, this is the count at the default 100 ms tick; `run` recounts it for the scenario's tick. */
	ticks: number;
	/** How long to run in sim hours, from `--hours`. */
	hours?: number;
	/** Path of a JSONL command log to replay, one CommandRecord per line. */
	commands?: string;
	/** Settings over the defaults, from `--robots` and `--orders-per-hour`. */
	settings?: Partial<SimSettings>;
	/** Path of a scenario file to run instead of `--preset`, `--seed` and the settings flags. */
	scenario?: string;
}

/** What a run prints: enough to compare two runs at a glance. */
export interface Summary {
	engine: string;
	/** The floor's preset, or 'custom' for a floor of its own. */
	preset: LayoutPreset | 'custom';
	/** The scenario's name, if it has one. */
	scenario: string | null;
	seed: number;
	ticks: number;
	simSeconds: number;
	entities: Record<string, number>;
	/** Commands applied during the run. */
	commands: number;
	/** Commands in the replay log, and how many the run did not reach. Non-zero remaining means a partial replay. */
	replaySupplied: number;
	replayRemaining: number;
	events: number;
	/** Pod trips finished. */
	tasksDone: number;
	/** Lowest battery any robot had at any tick, 0 to 1. */
	minBattery: number;
	/** Robots that ran flat. */
	depleted: number;
	/** Orders, throughput, cycle time, utilization: see `metricsSummary`. */
	metrics: MetricsSummary;
	stateHash: string;
}

const USAGE = `Usage: pnpm headless [--preset ${LAYOUT_PRESETS.join('|')}] [--seed N] [--robots N] [--orders-per-hour N] [--ticks N | --hours H] [--commands log.jsonl]
       pnpm headless --scenario file.json [--ticks N | --hours H] [--commands log.jsonl]`;

const FLAGS = ['--preset', '--seed', '--ticks', '--hours', '--commands', '--robots', '--orders-per-hour', '--scenario'];
/** Flags a scenario file sets itself. */
const SCENARIO_FLAGS = ['--preset', '--seed', '--robots', '--orders-per-hour'];

/** Ticks per simulated hour at the default 100 ms tick. */
const DEFAULT_TICK_MS = 100;

/** Sim hours as whole ticks of `tickMs`. */
export function hoursToTicks(hours: number, tickMs: number): number {
	return Math.round((hours * 3_600_000) / tickMs);
}

function number(flag: string, value: string, check: (n: number) => boolean, what: string): number {
	// Number('') and Number('  ') are 0, so reject blank operands before converting.
	const n = value.trim() === '' ? Number.NaN : Number(value);
	if (!check(n)) throw new Error(`${flag} must be ${what}.\n${USAGE}`);
	return n;
}

/** Parse CLI arguments. Throws an Error whose message is suitable for the user. */
export function parseArgs(argv: readonly string[]): Options {
	const opts: Options = { preset: 'small', seed: 1, ticks: 600 };
	let duration: string | undefined;
	const seen = new Set<string>();
	for (let i = 0; i < argv.length; i++) {
		const flag = argv[i] as string;
		const value = argv[i + 1];
		if (value === undefined || !FLAGS.includes(flag)) {
			throw new Error(`Unexpected argument "${flag}".\n${USAGE}`);
		}
		i++;
		seen.add(flag);
		if (flag === '--scenario') {
			if (value.trim() === '') throw new Error(`--scenario needs a file path.\n${USAGE}`);
			opts.scenario = value;
		} else if (flag === '--preset') {
			if (!(LAYOUT_PRESETS as string[]).includes(value)) throw new Error(`Unknown preset "${value}".\n${USAGE}`);
			opts.preset = value as LayoutPreset;
		} else if (flag === '--seed') {
			opts.seed = number(flag, value, Number.isSafeInteger, 'an integer');
		} else if (flag === '--robots') {
			opts.settings = { ...opts.settings, robots: number(flag, value, (n) => Number.isSafeInteger(n) && n >= 1, 'a positive integer') };
		} else if (flag === '--orders-per-hour') {
			opts.settings = {
				...opts.settings,
				ordersPerHour: number(flag, value, (n) => Number.isFinite(n) && n >= 0, 'a non-negative number')
			};
		} else if (flag === '--commands') {
			if (value.trim() === '') throw new Error(`--commands needs a file path.\n${USAGE}`);
			opts.commands = value;
		} else {
			if (duration && duration !== flag) throw new Error(`Use --ticks or --hours, not both.\n${USAGE}`);
			duration = flag;
			if (flag === '--ticks') {
				opts.ticks = number(flag, value, (n) => Number.isSafeInteger(n) && n >= 0, 'a non-negative integer up to 2^53 - 1');
			} else {
				opts.hours = number(flag, value, (n) => Number.isFinite(n) && n >= 0, 'a non-negative number');
				opts.ticks = hoursToTicks(opts.hours, DEFAULT_TICK_MS);
				if (!Number.isSafeInteger(opts.ticks)) throw new Error(`${flag} ${value} is too long a run.\n${USAGE}`);
			}
		}
	}
	const clash = SCENARIO_FLAGS.find((f) => seen.has(f));
	if (opts.scenario !== undefined && clash)
		throw new Error(`--scenario sets the floor, seed and settings itself; drop ${clash}.\n${USAGE}`);
	return opts;
}

/** The scenario the flags describe: the preset floor with the seed and settings given. */
export function scenarioFromFlags(opts: Options): Scenario {
	return { ...presetScenario(opts.preset), seed: opts.seed, settings: { ...opts.settings } };
}

/** Reads a scenario file. Throws an Error listing every problem, by field. */
export function readScenario(text: string, name = 'scenario file'): Scenario {
	const result = parseScenario(text);
	if (!result.ok) throw new Error(`${name} is not a valid scenario:\n  ${result.problems.join('\n  ')}`);
	return result.scenario;
}

/** Parse a JSONL command log. Throws with the line number of the first bad line. */
export function parseCommandLog(text: string): CommandRecord[] {
	return text
		.split('\n')
		.map((line, i) => [line.trim(), i + 1] as const)
		.filter(([line]) => line !== '')
		.map(([line, n]) => {
			let record: unknown;
			try {
				record = JSON.parse(line);
			} catch {
				throw new Error(`command log line ${n} is not JSON`);
			}
			const r = (typeof record === 'object' && record !== null ? record : {}) as Partial<CommandRecord>;
			if (!Number.isInteger(r.tick) || !Number.isInteger(r.seq) || !isSimCommand(r.command)) {
				throw new Error(`command log line ${n} is not a {tick, seq, command} record`);
			}
			return r as CommandRecord;
		});
}

/** Run a headless simulation of `scenario` (by default the one the flags describe) and return its summary. */
export function run(opts: Options, replay: readonly CommandRecord[] = [], scenario: Scenario = scenarioFromFlags(opts)): Summary {
	// Hours count in the scenario's own tick, which a scenario file may set to something other than 100 ms.
	const ticks = opts.hours === undefined ? opts.ticks : hoursToTicks(opts.hours, scenario.tickMs);
	if (!Number.isSafeInteger(ticks) || ticks < 0) {
		throw new RangeError(`ticks must be a non-negative safe integer, got ${ticks}`);
	}
	const sim = createSim({ ...simOptions(scenario), replay });
	// A scenario's speed only paces a live view; headless runs as fast as it can, so it is ignored.
	const lowest = () => Math.min(1, ...Object.values(sim.state.world.robot.rows).map((r) => r.battery));
	let minBattery = lowest();
	// One tick at a time, to catch the lowest battery level along the way.
	for (let i = 0; i < ticks; i++) {
		sim.step();
		minBattery = Math.min(minBattery, lowest());
	}
	// Apply commands recorded at the final tick too (for example a closing pause), without another tick.
	sim.flush();
	return {
		engine: ENGINE_VERSION,
		preset: scenario.floor.preset ?? 'custom',
		scenario: scenario.name ?? null,
		seed: scenario.seed,
		ticks: sim.state.clock.tick,
		simSeconds: sim.elapsedMs() / 1000,
		entities: Object.fromEntries(ENTITY_KINDS.map((kind) => [kind, count(sim.state.world[kind])])),
		commands: sim.state.commands.length,
		replaySupplied: replay.length,
		replayRemaining: sim.replayRemaining,
		events: sim.events.length,
		tasksDone: sim.events.ofType('TaskCompleted').filter((e) => e.kind === 'fetchPod').length,
		minBattery: Math.round(minBattery * 1000) / 1000,
		depleted: sim.events.ofType('BatteryDepleted').length,
		metrics: metricsSummary(sim.state),
		stateHash: sim.hash()
	};
}
