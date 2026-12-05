/**
 * The simulation clock. Sim time moves in fixed ticks of `tickMs`; wall time only decides how
 * many ticks to run. That keeps the simulation's result independent of frame rate and machine speed.
 */

export interface ClockState {
	/** Ticks run so far. */
	tick: number;
	/** Simulated milliseconds per tick. */
	tickMs: number;
	/** While paused, `advance` runs no ticks; `step` still does (single-stepping). */
	paused: boolean;
	/** Sim milliseconds per wall millisecond. 1 is real time. */
	speed: number;
}

/** Simulated milliseconds per tick. */
export const DEFAULT_TICK_MS = 100;

export function createClock(tickMs: number = DEFAULT_TICK_MS): ClockState {
	if (!Number.isFinite(tickMs) || tickMs <= 0) throw new RangeError(`tickMs must be a finite positive number, got ${tickMs}`);
	return { tick: 0, tickMs, paused: false, speed: 1 };
}

export function assertSpeed(speed: number): void {
	if (!Number.isFinite(speed) || speed <= 0) throw new RangeError(`speed must be a finite positive number, got ${speed}`);
}

export function assertTicks(ticks: number): void {
	if (!Number.isInteger(ticks) || ticks < 0) throw new RangeError(`ticks must be a non-negative integer, got ${ticks}`);
}

/**
 * Turns elapsed wall time into a whole number of ticks at the clock's speed. The remainder is
 * carried over, so many small frames add up to the same ticks as one large one.
 */
export class TickPacer {
	private carryMs = 0;

	ticksFor(clock: ClockState, wallMs: number): number {
		if (!Number.isFinite(wallMs) || wallMs < 0) throw new RangeError(`wallMs must be a finite non-negative number, got ${wallMs}`);
		if (clock.paused) {
			this.carryMs = 0;
			return 0;
		}
		const simMs = this.carryMs + wallMs * clock.speed;
		const ticks = Math.floor(simMs / clock.tickMs);
		this.carryMs = simMs - ticks * clock.tickMs;
		return ticks;
	}
}
