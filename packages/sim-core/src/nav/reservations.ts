/**
 * The reservation table: for every cell, the stretches of time robots hold it. Planners consult
 * it so a new plan never overlaps an existing one. It is derived from the robots' plans, not
 * stored in the state: `fromRobots` rebuilds it, so a reloaded state gets the same table.
 */
import { type Cell, cellIndex, type Layout } from '@manufact/layouts';
import type { Robot } from '../model';
import { occupancy, type Plan } from './plan';

export interface Reservation {
	from: number;
	/** null: held with no end (a robot resting there). */
	to: number | null;
	robotId: number;
}

export interface SafeInterval {
	start: number;
	/** null: free from `start` on. */
	end: number | null;
}

const overlaps = (r: Reservation, from: number, to: number | null) =>
	r.from <= (to ?? Number.POSITIVE_INFINITY) && from <= (r.to ?? Number.POSITIVE_INFINITY);

export class Reservations {
	private readonly cells = new Map<number, Reservation[]>();

	constructor(readonly layout: Layout) {}

	/** Rebuilds the table from every robot's plan (or its resting cell), dropping holds that ended before `now`. */
	static fromRobots(layout: Layout, robots: readonly Robot[], plans: (robot: Robot) => Plan | null, now: number): Reservations {
		const table = new Reservations(layout);
		for (const robot of robots) table.addRobot(robot, plans(robot), now);
		return table;
	}

	addRobot(robot: Robot, plan: Plan | null, now: number): void {
		if (!plan) {
			this.add(robot.cell, { from: now, to: null, robotId: robot.id });
			return;
		}
		for (const o of occupancy(plan)) {
			if (o.to !== null && o.to < now) continue;
			this.add(o.cell, { from: Math.max(o.from, now), to: o.to, robotId: robot.id });
		}
	}

	/** Drops every hold of `robotId`, e.g. its rest, before adding its new plan. */
	removeRobot(robotId: number): void {
		for (const [key, list] of this.cells) {
			const kept = list.filter((r) => r.robotId !== robotId);
			if (kept.length === 0) this.cells.delete(key);
			else this.cells.set(key, kept);
		}
	}

	add(cell: Cell, r: Reservation): void {
		const key = cellIndex(this.layout, cell);
		const list = this.cells.get(key);
		if (!list) {
			this.cells.set(key, [r]);
			return;
		}
		let i = list.length;
		while (i > 0 && (list[i - 1] as Reservation).from > r.from) i--;
		list.splice(i, 0, r);
	}

	/** Every robot's holds on `cell`, in order of start. */
	at(cell: Cell): readonly Reservation[] {
		return this.cells.get(cellIndex(this.layout, cell)) ?? [];
	}

	/** The first hold by another robot on `cell` that overlaps [from, to], if any. */
	conflict(cell: Cell, from: number, to: number | null, self: number): Reservation | null {
		for (const r of this.at(cell)) if (r.robotId !== self && overlaps(r, from, to)) return r;
		return null;
	}

	/** The stretch of free time on `cell` around tick `t`, ignoring `self`'s holds; null if another robot holds it at `t`. */
	safeInterval(cell: Cell, t: number, self: number): SafeInterval | null {
		let start = 0;
		let end: number | null = null;
		for (const r of this.at(cell)) {
			if (r.robotId === self) continue;
			if (overlaps(r, t, t)) return null;
			if (r.to !== null && r.to < t) start = Math.max(start, r.to + 1);
			else if (r.from > t) end = end === null ? r.from - 1 : Math.min(end, r.from - 1);
		}
		return { start, end };
	}
}
