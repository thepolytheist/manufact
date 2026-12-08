import { resolve } from 'node:path';
import {
	type Checkpoint,
	facilityPresetScenario,
	floorPresets,
	parseReplay,
	parseScenario,
	type Replay,
	type Scenario,
	scenarioFacility,
	simOptions
} from '@manufact/protocol';
import { timedPlanner } from '@manufact/runner';
import {
	type CommandRecord,
	CooperativeAStar,
	count,
	createSim,
	DEFAULT_FACILITY,
	ENGINE_VERSION,
	FACILITIES,
	FACILITY_KINDS,
	type FacilityKind,
	isSimCommand,
	type MetricsSummary,
	metricsSummary,
	type SimSettings
} from '@manufact/sim-core';

export interface Options {
	/** The kind of facility to run, from `--facility`; tote G2P when left out. */
	facility?: FacilityKind;
	/** A floor preset of that facility. */
	preset: string;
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
	/** Path of a replay file to play and verify, instead of a scenario and a command log. */
	replay?: string;
	/** Set when `--ticks` or `--hours` was given; a replay otherwise runs to its end. */
	duration?: 'ticks' | 'hours';
}

/** What a run prints: enough to compare two runs at a glance. */
export interface Summary {
	engine: string;
	/** The floor's preset, or 'custom' for a floor of its own. */
	preset: string;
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
	/** Pod trips (tote), pallet moves or charger-to-charger trips (congestion) finished. */
	tasksDone: number;
	/** Lowest battery any robot had at any tick, 0 to 1. */
	minBattery: number;
	/** Robots that ran flat. */
	depleted: number;
	/** Orders, throughput, cycle time, utilization: see `metricsSummary`. */
	metrics: MetricsSummary;
	stateHash: string;
	/** For a replay: the checkpoints reached and any whose hash differs from the recording's. */
	verified?: Verified;
	/**
	 * Congestion floors only: wall-clock time the planner took on this machine, in ms. It varies run
	 * to run, unlike everything else here; the planning counts are in `metrics.planning`.
	 */
	planningWall?: { calls: number; ms: number; msPerCall: number; maxMs: number; runMs: number };
}

/** The kind of task that counts as work done on each facility. */
const WORK: Record<FacilityKind, string> = { toteG2P: 'fetchPod', palletShip: 'movePallet', congestion: 'shuttle' };

export interface Verified {
	checked: number;
	/** Of `checked`, every checkpoint in the file, the one at its end included: the whole run was verified. */
	total: number;
	/** True when every checkpoint was checked; false for a run cut short with --ticks or --hours. */
	complete: boolean;
	mismatches: { tick: number; expected: string; actual: string }[];
}

const USAGE = `Usage: pnpm headless [--facility ${FACILITY_KINDS.join('|')}] [--preset ${floorPresets('toteG2P').join('|')} (pallet: ${floorPresets('palletShip').join('|')}; congestion: ${floorPresets('congestion').join('|')})] [--seed N] [--robots N] [--orders-per-hour N] [--ticks N | --hours H] [--commands log.jsonl]
       pnpm headless --scenario file.json [--ticks N | --hours H] [--commands log.jsonl]
       pnpm headless --replay replay.json [--ticks N | --hours H]`;

const FLAGS = [
	'--facility',
	'--preset',
	'--seed',
	'--ticks',
	'--hours',
	'--commands',
	'--robots',
	'--orders-per-hour',
	'--scenario',
	'--replay'
];
/** Flags a scenario file sets itself. */
const SCENARIO_FLAGS = ['--facility', '--preset', '--seed', '--robots', '--orders-per-hour'];
/** Flags a replay file sets itself: its scenario and its command log. */
const REPLAY_FLAGS = [...SCENARIO_FLAGS, '--scenario', '--commands'];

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
		if (flag === '--replay') {
			if (value.trim() === '') throw new Error(`--replay needs a file path.\n${USAGE}`);
			opts.replay = value;
		} else if (flag === '--scenario') {
			if (value.trim() === '') throw new Error(`--scenario needs a file path.\n${USAGE}`);
			opts.scenario = value;
		} else if (flag === '--facility') {
			if (!(FACILITY_KINDS as readonly string[]).includes(value)) throw new Error(`Unknown facility "${value}".\n${USAGE}`);
			opts.facility = value as FacilityKind;
		} else if (flag === '--preset') {
			opts.preset = value;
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
			opts.duration = flag === '--ticks' ? 'ticks' : 'hours';
			if (flag === '--ticks') {
				opts.ticks = number(flag, value, (n) => Number.isSafeInteger(n) && n >= 0, 'a non-negative integer up to 2^53 - 1');
			} else {
				opts.hours = number(flag, value, (n) => Number.isFinite(n) && n >= 0, 'a non-negative number');
				opts.ticks = hoursToTicks(opts.hours, DEFAULT_TICK_MS);
				if (!Number.isSafeInteger(opts.ticks)) throw new Error(`${flag} ${value} is too long a run.\n${USAGE}`);
			}
		}
	}
	// Checked once every flag is read: which presets there are depends on the facility.
	const presets = floorPresets(opts.facility ?? DEFAULT_FACILITY);
	if (!presets.includes(opts.preset))
		throw new Error(`Unknown preset "${opts.preset}" for this facility; use ${presets.join(', ')}.\n${USAGE}`);
	const replayClash = REPLAY_FLAGS.find((f) => seen.has(f));
	if (opts.replay !== undefined && replayClash)
		throw new Error(`--replay holds its own scenario and command log; drop ${replayClash}.\n${USAGE}`);
	const clash = SCENARIO_FLAGS.find((f) => seen.has(f));
	if (opts.scenario !== undefined && clash)
		throw new Error(`--scenario sets the floor, seed and settings itself; drop ${clash}.\n${USAGE}`);
	return opts;
}

/** The scenario the flags describe: the preset floor with the seed and settings given. */
export function scenarioFromFlags(opts: Options): Scenario {
	// Tote G2P is what a scenario without a facility runs, so its scenario names none and its files stay as they were.
	const base = facilityPresetScenario(opts.facility ?? DEFAULT_FACILITY, opts.preset);
	const scenario: Scenario = { ...base, seed: opts.seed, settings: { ...opts.settings } };
	return scenario;
}

/** Reads a scenario file. Throws an Error listing every problem, by field. */
export function readScenario(text: string, name = 'scenario file'): Scenario {
	const result = parseScenario(text);
	if (!result.ok) throw new Error(`${name} is not a valid scenario:\n  ${result.problems.join('\n  ')}`);
	return result.scenario;
}

/** Reads a replay file. Throws an Error listing every problem (another engine's replay is refused). */
export function readReplay(text: string, name = 'replay file'): Replay {
	const result = parseReplay(text);
	if (!result.ok) throw new Error(`${name} can't be replayed:\n  ${result.problems.join('\n  ')}`);
	return result.replay;
}

/**
 * Plays a replay and checks its hashes: to its end, or for as long as `--ticks`/`--hours` say.
 * `verified.mismatches` lists each checkpoint whose hash differs from the recording's.
 */
export function runReplay(opts: Options, replay: Replay): Summary {
	// Without --ticks or --hours, to the end of the recording.
	const { hours: _, ...rest } = opts;
	const duration = opts.duration === undefined ? { ...rest, ticks: replay.endTick } : opts;
	return run(duration, replay.commands, replay.scenario, replay.checkpoints);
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
export function run(
	opts: Options,
	replay: readonly CommandRecord[] = [],
	scenario: Scenario = scenarioFromFlags(opts),
	checkpoints?: readonly Checkpoint[]
): Summary {
	// Hours count in the scenario's own tick, which a scenario file may set to something other than 100 ms.
	const ticks = opts.hours === undefined ? opts.ticks : hoursToTicks(opts.hours, scenario.tickMs);
	if (!Number.isSafeInteger(ticks) || ticks < 0) {
		throw new RangeError(`ticks must be a non-negative safe integer, got ${ticks}`);
	}
	const facility = scenarioFacility(scenario);
	// On a congestion floor, time the planner; elsewhere leave the default one alone.
	const planner = facility === 'congestion' ? timedPlanner(new CooperativeAStar(), () => performance.now()) : undefined;
	const sim = createSim({ ...simOptions(scenario), replay, ...(planner ? { planner } : {}) });
	// A scenario's speed only paces a live view; headless runs as fast as it can, so it is ignored.
	const lowest = () => Math.min(1, ...Object.values(sim.state.world.robot.rows).map((r) => r.battery));
	let minBattery = lowest();
	// A checkpoint is the hash once every command of its tick is applied: flush, then compare.
	const expected = new Map((checkpoints ?? []).map((c) => [c.tick, c.hash]));
	const verified: Verified = { checked: 0, total: expected.size, complete: false, mismatches: [] };
	const check = () => {
		const tick = sim.state.clock.tick;
		const hash = expected.get(tick);
		if (hash === undefined) return;
		sim.flush();
		verified.checked++;
		const actual = sim.hash();
		if (actual !== hash) verified.mismatches.push({ tick, expected: hash, actual });
	};
	check();
	const started = performance.now();
	// One tick at a time, to catch the lowest battery level along the way.
	for (let i = 0; i < ticks; i++) {
		sim.step();
		minBattery = Math.min(minBattery, lowest());
		check();
	}
	// Apply commands recorded at the final tick too (for example a closing pause), without another tick.
	sim.flush();
	verified.complete = verified.checked === verified.total;
	return {
		engine: ENGINE_VERSION,
		preset: scenario.floor.preset ?? 'custom',
		scenario: scenario.name ?? null,
		seed: scenario.seed,
		ticks: sim.state.clock.tick,
		simSeconds: sim.elapsedMs() / 1000,
		entities: Object.fromEntries(FACILITIES[facility].entityKinds.map((kind) => [kind, count(sim.state.world[kind])])),
		commands: sim.state.commands.length,
		replaySupplied: replay.length,
		replayRemaining: sim.replayRemaining,
		events: sim.events.length,
		// Trips that carried a pod (tote) or a pallet: what the fleet got done.
		tasksDone: sim.events.ofType('TaskCompleted').filter((e) => e.kind === WORK[facility]).length,
		minBattery: Math.round(minBattery * 1000) / 1000,
		depleted: sim.events.ofType('BatteryDepleted').length,
		metrics: metricsSummary(sim.state),
		stateHash: sim.hash(),
		...(checkpoints ? { verified } : {}),
		...(planner
			? {
					planningWall: {
						calls: planner.timing.calls,
						ms: Math.round(planner.timing.ms),
						msPerCall: planner.timing.calls === 0 ? 0 : Math.round((planner.timing.ms / planner.timing.calls) * 1000) / 1000,
						maxMs: Math.round(planner.timing.maxMs * 100) / 100,
						// The whole run's stepping, for comparison: the rest is motion, deadlock checks and metrics.
						runMs: Math.round(performance.now() - started)
					}
				}
			: {})
	};
}

/** What `main` needs from the outside world, so tests can stand in for the file system and console. */
/**
 * Where an input file named on the command line is: a relative path is taken from the directory the
 * command was started in (`startedIn`, pnpm's INIT_CWD), else from the working directory.
 */
export function inputPath(path: string, startedIn: string | undefined, cwd: string): string {
	return resolve(startedIn || cwd, path);
}

export interface Io {
	readFile(path: string): string;
	out(line: string): void;
	err(line: string): void;
}

/**
 * The CLI: parses `argv`, runs, prints the summary, and returns the exit code. A replay whose
 * hashes don't match its recording exits with 1, so scripts and CI can rely on it.
 */
export function main(argv: readonly string[], io: Io): number {
	try {
		const opts = parseArgs(argv);
		if (opts.replay) {
			const summary = runReplay(opts, readReplay(io.readFile(opts.replay), opts.replay));
			io.out(JSON.stringify(summary));
			const verified = summary.verified as Verified;
			// Shortening a run is the caller's choice, so it isn't a failure; but it isn't a verification of the whole run either.
			if (!verified.complete)
				io.err(
					`replay cut short at tick ${summary.ticks}: ${verified.checked} of ${verified.total} checkpoints checked; the end was not verified`
				);
			return verified.mismatches.length > 0 ? 1 : 0;
		}
		const replay = opts.commands ? parseCommandLog(io.readFile(opts.commands)) : [];
		const scenario = opts.scenario ? readScenario(io.readFile(opts.scenario), opts.scenario) : scenarioFromFlags(opts);
		io.out(JSON.stringify(run(opts, replay, scenario)));
		return 0;
	} catch (error) {
		io.err(error instanceof Error ? error.message : String(error));
		return 1;
	}
}
