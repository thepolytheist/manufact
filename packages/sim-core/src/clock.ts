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

/** Relative slack when deciding whether banked time covers a tick, so 0.3 ms at 0.1 ms/tick is 3 ticks, not 2. */
const TICK_EPSILON = 1e-9;

/**
 * Turns elapsed wall time into whole ticks at the clock's speed, one tick at a time, so a pause
 * or speed change applied at a tick boundary affects the rest of the frame. Unspent time is
 * carried over as sim milliseconds, so many small frames add up to the same ticks as one large one.
 *
 * Use: `add(wallMs)`, then at each tick boundary apply commands and call `take(clock)`; run a
 * tick while it returns true.
 */
export class TickPacer {
	/** Sim milliseconds already earned toward the next tick. */
	private carryMs = 0;
	/** Wall milliseconds from the current frame not yet spent. */
	private wallLeftMs = 0;

	add(wallMs: number): void {
		if (!Number.isFinite(wallMs) || wallMs < 0) throw new RangeError(`wallMs must be a finite non-negative number, got ${wallMs}`);
		this.wallLeftMs += wallMs;
	}

	/** True if the remaining frame time pays for one more tick at the clock's current speed. */
	take(clock: ClockState): boolean {
		if (clock.paused) {
			this.carryMs = 0;
			this.wallLeftMs = 0;
			return false;
		}
		const needWallMs = (clock.tickMs - this.carryMs) / clock.speed;
		if (this.wallLeftMs >= needWallMs - (clock.tickMs / clock.speed) * TICK_EPSILON) {
			this.wallLeftMs = Math.max(0, this.wallLeftMs - needWallMs);
			this.carryMs = 0;
			return true;
		}
		this.carryMs += this.wallLeftMs * clock.speed;
		this.wallLeftMs = 0;
		return false;
	}
}
