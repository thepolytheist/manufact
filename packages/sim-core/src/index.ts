/**
 * Manufact simulation core. Pure, deterministic TypeScript with no DOM or Node APIs:
 * the same seed and command log must always produce the same state.
 */
import { assertSpeed, assertTicks, type ClockState, createClock, DEFAULT_TICK_MS, TickPacer } from './clock';

export * from './clock';
export * from './rng';

/** Version of the simulation engine, recorded in scenarios and replays. */
export const ENGINE_VERSION = '0.1.0';

export interface SimState {
	clock: ClockState;
}

export interface Sim {
	readonly state: SimState;
	/** Advance by exactly `ticks` fixed steps (default 1), even while paused. */
	step(ticks?: number): SimState;
	/** Advance by however many ticks `wallMs` of real time covers at the current speed. Returns the ticks run. */
	advance(wallMs: number): number;
	pause(): void;
	resume(): void;
	setSpeed(speed: number): void;
	/** Simulated time elapsed, in milliseconds. */
	elapsedMs(): number;
}

/** Creates an empty simulation. Systems arrive in M1/M2; for now it only keeps time. */
export function createSim(tickMs: number = DEFAULT_TICK_MS): Sim {
	const state: SimState = { clock: createClock(tickMs) };
	const pacer = new TickPacer();
	const sim: Sim = {
		state,
		step(ticks = 1) {
			assertTicks(ticks);
			state.clock.tick += ticks;
			return state;
		},
		advance(wallMs) {
			const ticks = pacer.ticksFor(state.clock, wallMs);
			sim.step(ticks);
			return ticks;
		},
		pause: () => {
			state.clock.paused = true;
		},
		resume: () => {
			state.clock.paused = false;
		},
		setSpeed(speed) {
			assertSpeed(speed);
			state.clock.speed = speed;
		},
		elapsedMs: () => state.clock.tick * state.clock.tickMs
	};
	return sim;
}
