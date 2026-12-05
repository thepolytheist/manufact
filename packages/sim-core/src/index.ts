/**
 * Manufact simulation core. Pure, deterministic TypeScript with no DOM or Node APIs:
 * the same seed and command log must always produce the same state.
 */

/** Version of the simulation engine, recorded in scenarios and replays. */
export const ENGINE_VERSION = '0.0.0';

/** Simulated milliseconds per tick. */
export const DEFAULT_TICK_MS = 100;

export interface SimState {
	/** Number of ticks run so far. */
	tick: number;
}

export interface Sim {
	readonly state: SimState;
	/** Advance the simulation by `ticks` fixed steps (default 1). */
	step(ticks?: number): SimState;
	/** Simulated time elapsed, in milliseconds. */
	elapsedMs(): number;
}

/** Creates an empty simulation. Systems arrive in M1/M2; for now it only counts ticks. */
export function createSim(tickMs: number = DEFAULT_TICK_MS): Sim {
	if (!Number.isFinite(tickMs) || tickMs <= 0) throw new RangeError(`tickMs must be a finite positive number, got ${tickMs}`);
	const state: SimState = { tick: 0 };
	return {
		state,
		step(ticks = 1) {
			if (!Number.isInteger(ticks) || ticks < 0) throw new RangeError(`ticks must be a non-negative integer, got ${ticks}`);
			state.tick += ticks;
			return state;
		},
		elapsedMs: () => state.tick * tickMs
	};
}
