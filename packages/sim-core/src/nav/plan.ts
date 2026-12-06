/**
 * Plans: what a robot will do, as plain JSON with absolute ticks, so it can live in the state.
 * A plan starts with the robot at rest and ends with it at rest on its goal, where it stays
 * until it gets a new plan.
 */
import type { Cell } from '@manufact/layouts';
import type { Heading } from '../model';

export type Segment =
	/** Turn in place to `heading`, from tick `start` to `end`. */
	| { kind: 'turn'; heading: Heading; start: number; end: number }
	/**
	 * Drive straight along `heading` through `cells` (not counting the cell it starts on).
	 * `times[i]` is the tick its centre reaches cell i, where cell 0 is the start cell: `times[0]`
	 * is when it sets off and the last entry when it stops.
	 */
	| { kind: 'run'; heading: Heading; cells: Cell[]; times: number[] };

export interface Plan {
	from: Cell;
	/** Heading at `from` when the plan starts. */
	heading: Heading;
	/** The tick it was made. The robot rests on `from` until its first segment. */
	start: number;
	segments: Segment[];
	goal: Cell;
	/** The tick the last segment ends: the robot is at rest on `goal` from then. */
	end: number;
}

/** A stretch of time a robot holds a cell. `to` null: it rests there with no end planned. */
export interface Occupancy {
	cell: Cell;
	from: number;
	to: number | null;
}

/**
 * The cells a plan holds and when. A moving robot holds a cell from the moment it leaves the
 * previous cell's centre until it reaches the next cell's centre, so consecutive cells overlap:
 * no two robots can share a cell or swap across an edge without their holds overlapping.
 */
export function occupancy(plan: Plan): Occupancy[] {
	const out: Occupancy[] = [];
	let cell = plan.from;
	let since = plan.start;
	for (const seg of plan.segments) {
		if (seg.kind !== 'run') continue;
		const { cells, times } = seg;
		out.push({ cell, from: since, to: times[1] as number });
		for (let i = 1; i < cells.length; i++) {
			out.push({ cell: cells[i - 1] as Cell, from: times[i - 1] as number, to: times[i + 1] as number });
		}
		cell = cells[cells.length - 1] as Cell;
		since = times[cells.length - 1] as number;
	}
	out.push({ cell, from: since, to: null });
	return out;
}

/** Where a robot following `plan` is at `tick`: the last cell centre it reached, and its heading. */
export function poseAt(plan: Plan, tick: number): { cell: Cell; heading: Heading; moving: boolean; turning: boolean } {
	let cell = plan.from;
	let heading = plan.heading;
	for (const seg of plan.segments) {
		if (seg.kind === 'turn') {
			if (tick < seg.start) return { cell, heading, moving: false, turning: false };
			if (tick < seg.end) return { cell, heading, moving: false, turning: true };
			heading = seg.heading;
			continue;
		}
		const { cells, times } = seg;
		if (tick < (times[0] as number)) return { cell, heading, moving: false, turning: false };
		heading = seg.heading;
		const last = times[cells.length] as number;
		let reached = 0;
		while (reached < cells.length && (times[reached + 1] as number) <= tick) reached++;
		if (reached > 0) cell = cells[reached - 1] as Cell;
		if (tick < last) return { cell, heading, moving: true, turning: false };
	}
	return { cell, heading, moving: false, turning: false };
}
