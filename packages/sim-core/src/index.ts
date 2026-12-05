/**
 * Manufact simulation core. Pure, deterministic TypeScript with no DOM or Node APIs:
 * the same seed and command log must always produce the same state.
 */
import type { Layout } from '@manufact/layouts';
import { assertTicks, type ClockState, createClock, DEFAULT_TICK_MS, TickPacer } from './clock';
import type { CommandRecord, SimCommand } from './commands';
import { EventLog } from './events';
import { hashValue } from './hash';
import { applyCommand, assertCommand } from './intake';
import { createWorld, type World } from './model';
import { Rng, type RngState } from './rng';
import { DEFAULT_SETTINGS, type SimSettings, seedWorld } from './seed';

export * from './clock';
export * from './commands';
export * from './events';
export * from './hash';
export * from './model';
export * from './rng';
export * from './seed';
export * from './store';

/** Version of the simulation engine, recorded in scenarios and replays. */
export const ENGINE_VERSION = '0.1.0';

/** Everything that defines a run at a given tick. Plain JSON: clone it, post it, save it. */
export interface SimState {
	engineVersion: string;
	seed: number;
	settings: SimSettings;
	clock: ClockState;
	/** Positions of the named random streams in use. */
	rng: Record<string, RngState>;
	world: World;
	/** Every command applied so far: with the seed, enough to replay the run. */
	commands: CommandRecord[];
}

export interface SimOptions {
	seed?: number;
	tickMs?: number;
	/** The floor to build. Without one the world starts empty. */
	layout?: Layout;
	settings?: Partial<SimSettings>;
	/** A command log to replay: each command is applied at its recorded tick. */
	replay?: readonly CommandRecord[];
}

export interface Sim {
	readonly state: SimState;
	/** What happened so far. Not part of the state hash. */
	readonly events: EventLog;
	/** Queue a command for the next tick boundary. Throws if it is malformed. */
	enqueue(command: SimCommand): void;
	/** Advance by exactly `ticks` fixed steps (default 1), even while paused. */
	step(ticks?: number): SimState;
	/** Advance by however many ticks `wallMs` of real time covers at the current speed. Returns the ticks run. */
	advance(wallMs: number): number;
	/** Shorthands that enqueue the matching command. */
	pause(): void;
	resume(): void;
	setSpeed(speed: number): void;
	/** Simulated time elapsed, in milliseconds. */
	elapsedMs(): number;
	/** Hash of the whole state: equal hashes mean the runs agree. */
	hash(): string;
}

/** The named random stream `name`, created from the seed on first use. Advancing it updates the state. */
export function stream(state: SimState, name: string): Rng {
	state.rng[name] ??= Rng.stream(state.seed, name).state;
	return new Rng(state.rng[name]);
}

export function createSim(options: SimOptions = {}): Sim {
	const seed = options.seed ?? 1;
	if (!Number.isInteger(seed)) throw new RangeError(`seed must be an integer, got ${seed}`);
	const state: SimState = {
		engineVersion: ENGINE_VERSION,
		seed,
		settings: { ...DEFAULT_SETTINGS, ...options.settings },
		clock: createClock(options.tickMs ?? DEFAULT_TICK_MS),
		rng: {},
		world: createWorld(),
		commands: []
	};
	if (options.layout) seedWorld(state.world, options.layout, state.settings, stream(state, 'inventory'), stream(state, 'robots'));

	const events = new EventLog();
	events.emit(0, 'SimStarted', [], { seed, engineVersion: ENGINE_VERSION });

	// Live commands wait here until the next tick boundary; replayed ones are applied at their recorded tick.
	const pending: SimCommand[] = [];
	const scheduled = [...(options.replay ?? [])].sort((a, b) => a.seq - b.seq);
	for (const r of scheduled) {
		assertCommand(r.command);
		assertTicks(r.tick);
	}
	let nextScheduled = 0;

	/** CommandIntake: runs at every tick boundary, before the tick's systems. */
	function applyCommands(): void {
		const tick = state.clock.tick;
		while (nextScheduled < scheduled.length && (scheduled[nextScheduled] as CommandRecord).tick <= tick) {
			const record = scheduled[nextScheduled++] as CommandRecord;
			if (record.tick < tick) throw new Error(`replayed command ${record.seq} is for tick ${record.tick}, but the sim is at ${tick}`);
			applyCommand(state, events, record.command);
		}
		for (const command of pending.splice(0)) applyCommand(state, events, command);
	}

	const pacer = new TickPacer();
	const sim: Sim = {
		state,
		events,
		enqueue(command) {
			assertCommand(command);
			pending.push(command);
		},
		step(ticks = 1) {
			assertTicks(ticks);
			for (let i = 0; i < ticks; i++) {
				applyCommands();
				// M2 onwards: run the systems here, in their fixed order.
				state.clock.tick++;
			}
			return state;
		},
		advance(wallMs) {
			// Apply first, so a resume or speed change takes effect for this frame.
			applyCommands();
			const ticks = pacer.ticksFor(state.clock, wallMs);
			sim.step(ticks);
			return ticks;
		},
		pause: () => sim.enqueue({ type: 'pause' }),
		resume: () => sim.enqueue({ type: 'resume' }),
		setSpeed: (speed) => sim.enqueue({ type: 'setSpeed', speed }),
		elapsedMs: () => state.clock.tick * state.clock.tickMs,
		hash: () => hashValue(state)
	};
	return sim;
}
