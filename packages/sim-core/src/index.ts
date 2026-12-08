/**
 * Manufact simulation core. Pure, deterministic TypeScript with no DOM or Node APIs:
 * the same seed and command log must always produce the same state.
 */
import type { Layout } from '@manufact/layouts';
import { assertTicks, type ClockState, createClock, DEFAULT_TICK_MS, MAX_TICKS_PER_ADVANCE, TickPacer } from './clock';
import type { CommandRecord, SimCommand } from './commands';
import { EventLog, type SimEvent } from './events';
import { FACILITIES, facilityOf } from './facilities';
import { DEFAULT_FACILITY, type FacilityKind } from './facility';
import { hashValue } from './hash';
import { applyCommand, assertCommand } from './intake';
import { cloneJson } from './json';
import type { Metrics } from './metrics';
import { createWorld, type World } from './model';
import { CooperativeAStar, type PathPlanner } from './nav/planner';
import { Rng, type RngState } from './rng';
import { DEFAULT_SETTINGS, type SimSettings, validateSettings } from './settings';
import { runSystems } from './systems';
import { ALLOCATORS, type TaskAllocator } from './tasks/allocator';

export * from './clock';
export * from './commands';
export * from './events';
export { FACILITIES, facilityOf } from './facilities';
export { CONGESTION_DEFAULTS, primaryRobot } from './facilities/congestion';
export {
	BUFFER_TARGET,
	conveyorOf,
	inboundLoad,
	jammed,
	MAX_YARD,
	PALLET_DEFAULTS,
	palletAt,
	palletCases,
	palletizerOrder,
	trailerAt
} from './facilities/pallet';
export * from './facility';
export { faultProblem, TECH_SPEED, techCell } from './faults';
export * from './faults/catalog';
export { stationDown } from './faults/physical';
export * from './hash';
export * from './metrics';
export * from './model';
export * from './nav/graph';
export * from './nav/plan';
export * from './nav/planner';
export * from './nav/reservations';
export * from './orders/popularity';
export * from './orders/sample';
export * from './rng';
export * from './robots/kinematics';
export * from './robots/pose';
export * from './seed';
export * from './settings';
export * from './store';
export * from './tasks/allocator';
export * from './tasks/spots';

/** Version of the simulation engine, recorded in scenarios and replays. */
export const ENGINE_VERSION = '0.8.0';

/** Everything that defines a run at a given tick. Plain JSON: clone it, post it, save it. */
export interface SimState {
	engineVersion: string;
	/** The kind of warehouse, when it isn't tote G2P (the default, which leaves this out). */
	facility?: FacilityKind;
	seed: number;
	settings: SimSettings;
	/** The floor, or null for an empty world. Robots navigate it. */
	layout: Layout | null;
	clock: ClockState;
	/** Positions of the named random streams in use. */
	rng: Record<string, RngState>;
	world: World;
	/** Every command applied so far: with the seed, enough to replay the run. */
	commands: CommandRecord[];
	/** Running totals for throughput, cycle time and utilization; see `metricsSummary`. */
	metrics: Metrics;
}

export interface SimOptions {
	/** The kind of warehouse; tote G2P by default. */
	facility?: FacilityKind;
	seed?: number;
	tickMs?: number;
	/** The floor to build. Without one the world starts empty. */
	layout?: Layout;
	settings?: Partial<SimSettings>;
	/** A command log to replay: each command is applied at its recorded tick. */
	replay?: readonly CommandRecord[];
	/** Keep only about this many of the newest events (see `EventLogOptions.retain`). Unlimited by default. */
	retainEvents?: number;
	/**
	 * Use this task allocator instead of the one the `allocator` setting names. Its proposals are
	 * checked before they are applied.
	 *
	 * Strategies are trusted code. If one throws, the tick stops part-way: earlier systems have
	 * already changed the state, but the clock has not moved. Discard such a sim, and don't
	 * step it again.
	 */
	allocator?: TaskAllocator;
	/**
	 * Use this path planner instead of cooperative A*. Its plans are installed as they are, so it
	 * must keep them clear of the reservation table and on legal moves, as cooperative A* does.
	 * The same rule about throwing applies as for `allocator`.
	 */
	planner?: PathPlanner;
}

/** How to bring a saved state back to life: see `restoreSim`. */
export interface RestoreOptions {
	/** The floor, when the snapshot was saved without it (it never changes during a run). */
	layout?: Layout;
	/** The rest of the command log to replay: seq carries on from the snapshot's `commands.length`. */
	replay?: readonly CommandRecord[];
	/** Events from before the snapshot, for timelines; contiguous, ending just before `nextEventSeq`. */
	events?: readonly SimEvent[];
	/** The seq the restored sim's next event gets: the event log's length when the snapshot was taken. */
	nextEventSeq?: number;
	retainEvents?: number;
	allocator?: TaskAllocator;
	planner?: PathPlanner;
}

export interface Sim {
	readonly state: SimState;
	/** What happened so far. Not part of the state hash. */
	readonly events: EventLog;
	/** Replayed commands not applied yet. 0 once a replay is complete. */
	readonly replayRemaining: number;
	/**
	 * Stop replaying: drops the replay records not applied yet and returns them. Live commands
	 * then decide what happens next; this is how a replayed run branches. Throws if called from an event subscriber.
	 */
	endReplay(): CommandRecord[];
	/** Queue a copy of a command for the next tick boundary. Throws if it is malformed. */
	enqueue(command: SimCommand): void;
	/** Advance by exactly `ticks` fixed steps (default 1), even while paused. */
	step(ticks?: number): SimState;
	/**
	 * Advance by however many ticks `wallMs` of real time covers at the current speed. A pause or
	 * speed change applied at a boundary along the way affects the rest of the frame. Returns the ticks run.
	 * One call runs at most `MAX_TICKS_PER_ADVANCE` ticks; past that, the frame's remaining time is dropped.
	 */
	advance(wallMs: number): number;
	/**
	 * Apply the commands due at the current tick boundary without running a tick. A replay ends
	 * with this, so commands recorded at its last tick (for example a final pause) are applied too.
	 */
	flush(): void;
	/** Shorthands that enqueue the matching command. */
	pause(): void;
	resume(): void;
	setSpeed(speed: number): void;
	/** Simulated time elapsed, in milliseconds. */
	elapsedMs(): number;
	/** Hash of the whole state: equal hashes mean the runs agree. */
	hash(): string;
}

/**
 * Thrown by `step`, `advance` and `flush` when event subscribers threw during the call. The call
 * itself finished: the state is consistent, and `result` is what it would have returned (the ticks
 * `advance` ran, or the state), so a caller can tell the frame was accepted and must not resend it.
 */
export class SubscriberError<T = unknown> extends AggregateError {
	constructor(
		errors: unknown[],
		readonly result: T
	) {
		super(errors, `${errors.length} event subscriber(s) threw; the sim state is intact`);
		this.name = 'SubscriberError';
	}
}

/** The named random stream `name`, created from the seed on first use. Advancing it updates the state. */
export function stream(state: SimState, name: string): Rng {
	// Own properties only, so names like 'toString' or '__proto__' get a stream of their own.
	if (!Object.hasOwn(state.rng, name)) {
		Object.defineProperty(state.rng, name, {
			value: Rng.stream(state.seed, name).state,
			enumerable: true,
			writable: true,
			configurable: true
		});
	}
	return new Rng(state.rng[name] as RngState);
}

/**
 * Checks a replay log as a whole: seq runs on from `firstSeq` (0, 1, 2, … for a new run), and ticks
 * never go backwards or start before `fromTick`.
 */
function checkReplay(records: readonly CommandRecord[], firstSeq = 0, fromTick = 0): CommandRecord[] {
	const sorted = cloneJson([...records]).sort((a, b) => a.seq - b.seq);
	sorted.forEach((r, i) => {
		assertCommand(r.command);
		assertTicks(r.tick);
		if (r.seq !== firstSeq + i)
			throw new RangeError(`replay log seq must run ${firstSeq}, ${firstSeq + 1}, …; found ${r.seq} at position ${i}`);
		const prev = sorted[i - 1];
		if (prev && r.tick < prev.tick)
			throw new RangeError(`replay log goes back in time: seq ${r.seq} is at tick ${r.tick}, after tick ${prev.tick}`);
		if (r.tick < fromTick) throw new RangeError(`replay record seq ${r.seq} is at tick ${r.tick}, before the snapshot's tick ${fromTick}`);
	});
	return sorted;
}

export function createSim(options: SimOptions = {}): Sim {
	const seed = options.seed ?? 1;
	if (!Number.isInteger(seed)) throw new RangeError(`seed must be an integer, got ${seed}`);
	const kind = options.facility ?? DEFAULT_FACILITY;
	const facility = FACILITIES[kind];
	if (!Object.hasOwn(FACILITIES, kind)) throw new RangeError(`unknown facility ${JSON.stringify(kind)}`);
	const world = createWorld(facility.entityKinds);
	const state: SimState = {
		engineVersion: ENGINE_VERSION,
		// Only a facility other than the default is written down, so default states stay as they were.
		...(kind === DEFAULT_FACILITY ? {} : { facility: kind }),
		seed,
		settings: { ...DEFAULT_SETTINGS, ...facility.defaultSettings, ...options.settings },
		layout: options.layout ? cloneJson(options.layout) : null,
		clock: createClock(options.tickMs ?? DEFAULT_TICK_MS),
		rng: {},
		world,
		commands: [],
		metrics: facility.createMetrics(world)
	};
	// Without a floor no systems run, so the order rate can't outpace the tick.
	validateSettings(state.settings, state.layout ? state.clock.tickMs : undefined);
	if (state.layout) facility.seed(state, state.layout, (name) => stream(state, name));
	state.metrics = facility.createMetrics(state.world);

	const sim = build(state, checkReplay(options.replay ?? []), options, (onListenerError) =>
		EventLog.fromJSON([], { onListenerError, retain: options.retainEvents })
	);
	sim.events.emit(0, 'SimStarted', [], { seed, engineVersion: ENGINE_VERSION });
	return sim;
}

/**
 * A sim that carries on from a saved state (a snapshot), as if it had never stopped: stepping it
 * gives the same states and events as the run it was saved from, given the same rest of the
 * command log in `replay`. The snapshot is copied, not adopted. Refuses a state saved by another
 * engine version, which wouldn't carry on the same way.
 */
export function restoreSim(snapshot: SimState, options: RestoreOptions = {}): Sim {
	if (snapshot.engineVersion !== ENGINE_VERSION)
		throw new RangeError(`the snapshot was saved by engine ${snapshot.engineVersion}; this is ${ENGINE_VERSION}`);
	if (snapshot.facility !== undefined && !Object.hasOwn(FACILITIES, snapshot.facility))
		throw new RangeError(`the snapshot is of facility ${JSON.stringify(snapshot.facility)}, which this engine doesn't know`);
	const state = cloneJson(snapshot);
	if (options.layout) state.layout = cloneJson(options.layout);
	const scheduled = checkReplay(options.replay ?? [], state.commands.length, state.clock.tick);
	return build(state, scheduled, options, (onListenerError) => {
		const log = EventLog.fromJSON(options.events ?? [], {
			onListenerError,
			retain: options.retainEvents,
			startSeq: options.nextEventSeq
		});
		if (options.nextEventSeq !== undefined && log.length !== options.nextEventSeq)
			throw new RangeError(`the events given end at seq ${log.length - 1}, not just before ${options.nextEventSeq}`);
		return log;
	});
}

/** The machinery shared by a new sim and a restored one: command intake, ticks and the boundary guards. */
function build(
	state: SimState,
	scheduled: CommandRecord[],
	options: { allocator?: TaskAllocator; planner?: PathPlanner },
	makeLog: (onListenerError: (error: unknown) => void) => EventLog
): Sim {
	// Subscriber errors are held until the current call has finished updating the state, then thrown.
	const listenerErrors: unknown[] = [];
	const events = makeLog((error) => listenerErrors.push(error));

	// Live commands wait here until the next tick boundary; replayed ones are applied at their recorded tick.
	const pending: SimCommand[] = [];
	let nextScheduled = 0;

	/** CommandIntake: runs at every tick boundary, before the tick's systems. */
	function applyCommands(): void {
		const tick = state.clock.tick;
		// Only the live commands queued before this boundary: one a subscriber enqueues now, even in
		// response to a replayed command, waits for the next.
		let live = pending.length;
		while (nextScheduled < scheduled.length && (scheduled[nextScheduled] as CommandRecord).tick === tick) {
			// Count a record as replayed only once it applied: a refused one stays at the head, so
			// replayRemaining never reports a replay complete that skipped a command.
			applyCommand(state, events, (scheduled[nextScheduled] as CommandRecord).command);
			nextScheduled++;
		}
		// One at a time, so commands not yet applied stay queued if one fails.
		for (; live > 0 && pending.length > 0; live--) applyCommand(state, events, pending.shift() as SimCommand);
	}

	const planner = options.planner ?? new CooperativeAStar();
	function runTick(): void {
		if (state.layout) {
			const allocator = options.allocator ?? (ALLOCATORS[state.settings.allocator] as TaskAllocator);
			runSystems({ state, events, facility: facilityOf(state), layout: state.layout, now: state.clock.tick, planner, allocator });
		}
		state.clock.tick++;
	}

	/** True while a boundary call is running, so a subscriber can't start another one inside it. */
	let busy = false;

	/** Runs `body`, then throws any subscriber errors it caused, now that the state is consistent. */
	function guarded<T>(name: string, body: () => T): T {
		if (busy) throw new Error(`can't ${name} from an event subscriber; enqueue a command instead`);
		busy = true;
		let result: T;
		try {
			result = body();
		} finally {
			busy = false;
		}
		if (listenerErrors.length > 0) throw new SubscriberError(listenerErrors.splice(0), result);
		return result;
	}

	const pacer = new TickPacer();
	const sim: Sim = {
		state,
		events,
		get replayRemaining() {
			return scheduled.length - nextScheduled;
		},
		endReplay() {
			// Mid-boundary the cursor still points at the record being applied: changing the schedule then would corrupt it.
			if (busy) throw new Error("can't endReplay from an event subscriber; enqueue a command instead");
			return scheduled.splice(nextScheduled);
		},
		enqueue(command) {
			// Check the copy that will be queued, not the caller's object, so what passed is what runs.
			const copy = cloneJson(command);
			assertCommand(copy);
			pending.push(copy);
		},
		step(ticks = 1) {
			assertTicks(ticks);
			return guarded('step', () => {
				for (let i = 0; i < ticks; i++) {
					applyCommands();
					runTick();
				}
				return state;
			});
		},
		advance(wallMs) {
			return guarded('advance', () => {
				pacer.add(wallMs);
				let ticks = 0;
				for (;;) {
					// Apply first, so a resume or speed change takes effect for this frame.
					applyCommands();
					if (!pacer.take(state.clock)) return ticks;
					runTick();
					if (++ticks === MAX_TICKS_PER_ADVANCE) {
						// Bounded work per call; the rest of this frame's time is dropped.
						applyCommands();
						pacer.drop();
						return ticks;
					}
				}
			});
		},
		flush() {
			guarded('flush', () => {
				applyCommands();
				return state;
			});
		},
		pause: () => sim.enqueue({ type: 'pause' }),
		resume: () => sim.enqueue({ type: 'resume' }),
		setSpeed: (speed) => sim.enqueue({ type: 'setSpeed', speed }),
		elapsedMs: () => state.clock.tick * state.clock.tickMs,
		hash: () => hashValue(state)
	};
	return sim;
}
