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
 * Within a stretch at one speed, the pacer fixes the budget once and counts the ticks paid from
 * it, rather than subtracting each tick's cost: repeated subtraction drifts, and over a long frame
 * the drift can swallow a whole tick. Every tick raises the count, so a frame always finishes.
 *
 * Use: `add(wallMs)`, then at each tick boundary apply commands and call `take(clock)`; run a
 * tick while it returns true.
 */
/** A run of ticks paid at one speed: its budget in sim ms, fixed when it opens, and the ticks paid from it. */
interface Stretch {
	speed: number;
	tickMs: number;
	budgetMs: number;
	ticks: number;
}

export class TickPacer {
	/** Sim milliseconds earned toward the next tick in earlier frames. */
	private carryMs = 0;
	/** Wall milliseconds of the current frame not yet in a stretch. */
	private wallMs = 0;
	private stretch: Stretch | null = null;

	add(wallMs: number): void {
		if (!Number.isFinite(wallMs) || wallMs < 0) throw new RangeError(`wallMs must be a finite non-negative number, got ${wallMs}`);
		this.wallMs += wallMs;
	}

	/** True if the remaining frame time pays for one more tick at the clock's current speed. */
	take(clock: ClockState): boolean {
		if (clock.paused) {
			this.stretch = null;
			this.carryMs = 0;
			this.wallMs = 0;
			return false;
		}
		if (this.stretch && (this.stretch.speed !== clock.speed || this.stretch.tickMs !== clock.tickMs)) this.closeStretch();
		if (!this.stretch) {
			this.stretch = { speed: clock.speed, tickMs: clock.tickMs, budgetMs: this.carryMs + this.wallMs * clock.speed, ticks: 0 };
		}
		const s = this.stretch;
		if ((s.ticks + 1) * s.tickMs <= s.budgetMs + s.tickMs * TICK_EPSILON) {
			s.ticks++;
			return true;
		}
		// End of frame: what is left becomes the carry for the next one.
		this.carryMs = Math.max(0, s.budgetMs - s.ticks * s.tickMs);
		this.wallMs = 0;
		this.stretch = null;
		return false;
	}

	/** Speed changed mid-frame: turn what the stretch has left back into wall time at its own speed. */
	private closeStretch(): void {
		const s = this.stretch as Stretch;
		this.stretch = null;
		// No tick paid yet: carry and wall time are untouched.
		if (s.ticks === 0) return;
		this.wallMs = Math.max(0, s.budgetMs - s.ticks * s.tickMs) / s.speed;
		this.carryMs = 0;
	}
}
