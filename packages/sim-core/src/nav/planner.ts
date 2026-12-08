/**
 * Path planning. `PathPlanner` is the interface the sim calls; `CooperativeAStar` is the first
 * implementation.
 *
 * Cooperative A*: robots plan one at a time, and each plan avoids every hold already in the
 * reservation table, then adds its own. The search runs over (cell, heading, safe interval):
 * a safe interval is a stretch of time a cell is free, and arriving earlier in the same stretch
 * is always at least as good, because the robot can wait there. This is safe-interval path
 * planning (SIPP), the standard way to make space-time A* cheap.
 *
 * Moves are turns in place and straight runs of one or more cells. A run starts and ends at rest
 * and follows the kinematic profile, so its timing is exact; the search picks the earliest
 * departure at which every cell the run passes is free, which folds waiting into the move.
 *
 * A goal counts only if the robot can stay there indefinitely (nothing reserved after it
 * arrives). So every plan ends in a safe rest, and no two plans ever conflict.
 */
import { type Cell, cellIndex, type Layout } from '@manufact/layouts';
import type { Heading } from '../model';
import { type Kinematics, runTicks, turnTicks } from '../robots/kinematics';
import { type Mode, manhattan, route, sameCell, step } from './graph';
import { MinHeap } from './heap';
import type { Plan, Segment } from './plan';
import type { Reservations } from './reservations';

export interface PlanRequest {
	robotId: number;
	from: Cell;
	heading: Heading;
	/** The tick the plan starts at; the robot is at rest on `from`. */
	now: number;
	/** Acceptable goals, best first. The first one reachable wins. */
	goals: Cell[];
	mode: Mode;
	kin: Kinematics;
}

export interface PlanContext {
	layout: Layout;
	reservations: Reservations;
	tickMs: number;
	/** When given, the planner counts its work here. Counting never changes a plan. */
	stats?: PlanStats | undefined;
}

/**
 * What a planner did, as running totals. A call (`plan`) tries each goal in turn with one search;
 * a search ends with a plan or one failure reason. A planner other than cooperative A* may count
 * only `calls`, `found` and `failed`.
 */
export interface PlanStats {
	/** `plan` calls, and how many returned a plan or none. */
	calls: number;
	found: number;
	failed: number;
	/** Searches, one per goal tried. */
	searches: number;
	/** Searches that failed because the robot's own cell is held by someone else right now. */
	failNoStart: number;
	/** Searches skipped because another robot rests on the goal with no end planned. */
	failGoalHeld: number;
	/** Searches skipped because robots resting in the way wall the goal off (the BFS prune). */
	failWalledOff: number;
	/** Searches that hit the expansion limit. */
	failLimit: number;
	/** Searches that ran out of nodes (or past the horizon) without reaching the goal. */
	failExhausted: number;
	/** Nodes expanded over all searches, and the most in one call. */
	expansions: number;
	maxExpansions: number;
}

export function createPlanStats(): PlanStats {
	return {
		calls: 0,
		found: 0,
		failed: 0,
		searches: 0,
		failNoStart: 0,
		failGoalHeld: 0,
		failWalledOff: 0,
		failLimit: 0,
		failExhausted: 0,
		expansions: 0,
		maxExpansions: 0
	};
}

/** The reasons a search fails, as the `PlanStats` field each counts in. */
type FailReason = 'failNoStart' | 'failGoalHeld' | 'failWalledOff' | 'failLimit' | 'failExhausted';

export interface PathPlanner {
	readonly name: string;
	/** A plan to the first reachable goal, or null if none can be found within the planner's limits. */
	plan(request: PlanRequest, ctx: PlanContext): Plan | null;
}

export interface SearchLimits {
	/** Nodes expanded per goal before giving up. */
	maxExpansions: number;
	/** How far past `now`, in ticks, a plan may reach. */
	horizon: number;
	/** Longest straight run considered, in cells. */
	maxRun: number;
}

export const DEFAULT_LIMITS: SearchLimits = { maxExpansions: 20_000, horizon: 18_000, maxRun: 40 };

interface Node {
	cell: Cell;
	heading: Heading;
	/** Tick the robot is at rest here, ready to move. */
	t: number;
	/** The safe interval it is in. */
	ivStart: number;
	ivEnd: number | null;
	parent: number;
	segment: Segment | null;
}

/** A departure is impossible for this run or any longer one: a cell on it is held from now on, forever. */
const BLOCKED = -1;

export class CooperativeAStar implements PathPlanner {
	readonly name = 'cooperative-astar';

	constructor(private readonly limits: SearchLimits = DEFAULT_LIMITS) {}

	plan(request: PlanRequest, ctx: PlanContext): Plan | null {
		const stats = ctx.stats;
		if (stats) stats.calls++;
		let expanded = 0;
		let plan: Plan | null = null;
		for (const goal of request.goals) {
			const result = this.search(request, ctx, goal);
			expanded += result.expanded;
			if (stats) {
				stats.searches++;
				if (result.fail) stats[result.fail]++;
			}
			if (result.plan) {
				plan = result.plan;
				break;
			}
		}
		if (stats) {
			if (plan) stats.found++;
			else stats.failed++;
			stats.expansions += expanded;
			stats.maxExpansions = Math.max(stats.maxExpansions, expanded);
		}
		return plan;
	}

	private search(req: PlanRequest, ctx: PlanContext, goal: Cell): { plan: Plan | null; fail: FailReason | null; expanded: number } {
		const fail = (reason: FailReason, expanded = 0) => ({ plan: null, fail: reason, expanded });
		const { layout, reservations, tickMs } = ctx;
		const { robotId, kin, mode } = req;
		const startIv = reservations.safeInterval(req.from, req.now, robotId);
		if (!startIv) return fail('failNoStart');
		// Someone rests on the goal with no end planned: it can never be ours to stop on.
		if (reservations.at(goal).some((r) => r.robotId !== robotId && r.to === null)) return fail('failGoalHeld');
		const turnT = turnTicks(1, kin, tickMs);
		const msPerCell = ((layout.cellSize / kin.maxSpeed) * 1000) / tickMs;
		const h = (c: Cell) => Math.floor(manhattan(c, goal) * msPerCell);
		// A robot that will rest on a cell with no end planned walls it off from the start of that
		// rest. This robot can't get to a cell's centre sooner than `now` plus the top-speed time
		// for the Manhattan distance, and it holds the cell at least until then, so a rest starting
		// by that tick blocks every way through. If those walls cut the goal off, the search would
		// fail anyway, only after exhausting its expansions; a flat BFS finds that out cheaply.
		// It only skips searches that can't succeed, so plans are unchanged.
		const walled = (c: Cell) => {
			const reach = req.now + Math.floor(manhattan(req.from, c) * msPerCell);
			return reservations.at(c).some((r) => r.robotId !== robotId && r.to === null && r.from <= reach);
		};
		if (!route(layout, req.from, goal, mode, (c) => !walled(c))) return fail('failWalledOff');
		const runs = new Map<number, number[]>();
		const offsets = (k: number) => {
			let o = runs.get(k);
			if (!o) {
				o = runTicks(k, layout.cellSize, kin, tickMs);
				runs.set(k, o);
			}
			return o;
		};

		const nodes: Node[] = [];
		const best = new Map<string, number>();
		const open = new MinHeap<number>();
		const push = (n: Node) => {
			const key = `${cellIndex(layout, n.cell)}:${n.heading}:${n.ivStart}`;
			const seen = best.get(key);
			if (seen !== undefined && seen <= n.t) return;
			best.set(key, n.t);
			nodes.push(n);
			open.push(n.t + h(n.cell), nodes.length - 1);
		};
		push({ cell: req.from, heading: req.heading, t: req.now, ivStart: startIv.start, ivEnd: startIv.end, parent: -1, segment: null });

		const deadline = req.now + this.limits.horizon;
		let expanded = 0;
		for (; open.size > 0; expanded++) {
			if (expanded >= this.limits.maxExpansions) return fail('failLimit', expanded);
			const id = open.pop() as number;
			const n = nodes[id] as Node;
			if (best.get(`${cellIndex(layout, n.cell)}:${n.heading}:${n.ivStart}`) !== n.t) continue;
			if (n.t > deadline) continue;
			if (sameCell(n.cell, goal) && n.ivEnd === null) return { plan: this.build(req, goal, nodes, id), fail: null, expanded };

			for (const dh of [1, 3] as const) {
				const t = n.t + turnT;
				if (n.ivEnd !== null && t > n.ivEnd) continue;
				const heading = ((n.heading + dh) % 4) as Heading;
				push({ ...n, heading, t, parent: id, segment: { kind: 'turn', heading, start: n.t, end: t } });
			}

			const cells: Cell[] = [];
			let at = n.cell;
			for (let k = 1; k <= this.limits.maxRun; k++) {
				const next = step(layout, at, n.heading, mode);
				if (!next) break;
				cells.push(next);
				at = next;
				const off = offsets(k);
				const last = cells[k - 1] as Cell;
				const enter = off[k - 1] as number;
				// The earliest arrival, then one in each later safe interval of the last cell: an early
				// arrival can land in a stretch that ends, where a later one may rest for good. Each pass
				// starts after the stretch the last one reached, so this ends by the deadline at the latest.
				let earliest = n.t;
				let blocked = false;
				for (;;) {
					const d = this.depart(n, cells, off, reservations, robotId, earliest);
					if (d === BLOCKED) blocked = true;
					if (d === BLOCKED || d === null || d > deadline) break;
					const iv = reservations.safeInterval(last, d + enter, robotId);
					if (!iv) break;
					const times = off.map((o) => d + o);
					push({
						cell: last,
						heading: n.heading,
						t: times[k] as number,
						ivStart: iv.start,
						ivEnd: iv.end,
						parent: id,
						segment: { kind: 'run', heading: n.heading, cells: [...cells], times }
					});
					if (iv.end === null) break;
					earliest = iv.end + 1 - enter;
				}
				if (blocked) break;
			}
		}
		return fail('failExhausted', expanded);
	}

	/**
	 * The earliest tick, from `earliest` on, a run through `cells` can set off from node `n`; null
	 * if it can't within the node's safe interval, or BLOCKED if a cell on it is already held
	 * forever, so no run through it can ever pass. A hold that starts later and never ends gives
	 * null instead: a longer run moves faster and may pass before it starts.
	 */
	private depart(n: Node, cells: Cell[], off: number[], res: Reservations, self: number, earliest: number): number | null {
		const k = cells.length;
		let d = Math.max(n.t, earliest);
		for (let guard = 0; guard < 10_000; guard++) {
			// The robot holds its start cell until it reaches the next centre.
			if (n.ivEnd !== null && d + (off[1] as number) > n.ivEnd) return null;
			let moved = false;
			for (let i = 1; i <= k; i++) {
				const from = d + (off[i - 1] as number);
				const to = d + (off[i < k ? i + 1 : k] as number);
				const hit = res.conflict(cells[i - 1] as Cell, from, to, self);
				if (!hit) continue;
				if (hit.to === null) return hit.from <= n.t ? BLOCKED : null;
				d = hit.to + 1 - (off[i - 1] as number);
				moved = true;
				break;
			}
			if (!moved) return d;
		}
		return null;
	}

	private build(req: PlanRequest, goal: Cell, nodes: Node[], id: number): Plan {
		const segments: Segment[] = [];
		const end = (nodes[id] as Node).t;
		for (let i = id; i >= 0; i = (nodes[i] as Node).parent) {
			const seg = (nodes[i] as Node).segment;
			if (seg) segments.push(seg);
		}
		segments.reverse();
		return { from: req.from, heading: req.heading, start: req.now, segments, goal, end };
	}
}
