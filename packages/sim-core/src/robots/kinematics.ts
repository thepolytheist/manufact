/**
 * Robot kinematics. A robot drives in straight runs that start and end at rest, with a
 * trapezoidal speed profile: accelerate at `accel` up to `maxSpeed`, cruise, brake at `accel`.
 * Short runs never reach top speed (a triangular profile). Turns, lifts and lowers happen in
 * place and take a fixed time.
 *
 * Everything here is plain arithmetic and `Math.sqrt`, which JavaScript computes identically on
 * every engine, so the timings are deterministic.
 */
import type { RuntimeSettings } from '../settings';

export interface Kinematics {
	/** Metres per second. */
	maxSpeed: number;
	/** Metres per second squared, for both speeding up and braking. */
	accel: number;
	/** Per 90° turn in place. */
	turnMs: number;
	liftMs: number;
	lowerMs: number;
}

export function kinematicsFrom(s: RuntimeSettings): Kinematics {
	return { maxSpeed: s.maxSpeed, accel: s.accel, turnMs: s.turnMs, liftMs: s.liftMs, lowerMs: s.lowerMs };
}

/** Time in ms to drive `metres` from rest to rest. */
export function runMs(metres: number, kin: Kinematics): number {
	return timeAt(metres, metres, kin);
}

/** Time in ms at which a run of `total` metres has covered `s` metres (0 ≤ s ≤ total). */
export function timeAt(s: number, total: number, { maxSpeed: v, accel: a }: Kinematics): number {
	if (total <= 0) return 0;
	const rampDistance = (v * v) / (2 * a);
	let seconds: number;
	if (total < 2 * rampDistance) {
		// Triangular: speeds up to the midpoint, brakes from there.
		const half = total / 2;
		const peak = Math.sqrt(total / a);
		seconds = s <= half ? Math.sqrt((2 * s) / a) : 2 * peak - Math.sqrt((2 * (total - s)) / a);
	} else {
		const ramp = v / a;
		const whole = total / v + ramp;
		if (s <= rampDistance) seconds = Math.sqrt((2 * s) / a);
		else if (s <= total - rampDistance) seconds = ramp + (s - rampDistance) / v;
		else seconds = whole - Math.sqrt((2 * (total - s)) / a);
	}
	return seconds * 1000;
}

/** Relative slack when converting ms to ticks, so 300 ms at 100 ms/tick is 3 ticks, not 4. */
const EPS = 1e-9;

/** Whole ticks needed to cover `ms`, rounding up. */
export const ticksFor = (ms: number, tickMs: number): number => Math.max(0, Math.ceil(ms / tickMs - EPS));

/** Whole ticks completed by `ms`, rounding down. */
export const ticksBy = (ms: number, tickMs: number): number => Math.max(0, Math.floor(ms / tickMs + EPS));

/**
 * Tick offsets, from the start of a run of `cells` cells, at which the robot's centre reaches each
 * cell centre along the way: index 0 is the start cell (0) and index `cells` the last (the run's
 * length in ticks). Arrivals round up, so a robot is never early.
 */
export function runTicks(cells: number, cellSize: number, kin: Kinematics, tickMs: number): number[] {
	const total = cells * cellSize;
	return Array.from({ length: cells + 1 }, (_, i) => ticksFor(timeAt(i * cellSize, total, kin), tickMs));
}

export function turnTicks(quarterTurns: number, kin: Kinematics, tickMs: number): number {
	return ticksFor(quarterTurns * kin.turnMs, tickMs);
}

/** Battery used by a run of `metres`. */
export const runDrain = (metres: number, s: Pick<RuntimeSettings, 'drainPerMeter'>): number => metres * s.drainPerMeter;

/** Battery used standing still for one tick. */
export const idleDrain = (tickMs: number, s: Pick<RuntimeSettings, 'idleDrainPerHour'>): number =>
	(s.idleDrainPerHour * tickMs) / 3_600_000;
