import { type Cell, parseLayout } from '@manufact/layouts';
import { describe, expect, it } from 'vitest';
import type { Heading, Robot } from '../model';
import { runTicks, turnTicks } from '../robots/kinematics';
import { EMPTY } from './graph';
import { occupancy, type Plan, poseAt } from './plan';
import { CooperativeAStar, createPlanStats, DEFAULT_LIMITS } from './planner';
import { Reservations } from './reservations';

const kin = { maxSpeed: 1.5, accel: 1, turnMs: 1500, liftMs: 1500, lowerMs: 1500 };
const tickMs = 100;
const planner = new CooperativeAStar();

/** An open floor: every cell drivable in every direction. */
const open = (w: number, d: number) => parseLayout(Array.from({ length: d }, () => 'H+'.repeat(w)).join('\n'));

function plan(layout: ReturnType<typeof open>, res: Reservations, robotId: number, from: Cell, heading: Heading, goals: Cell[], now = 0) {
	const p = planner.plan({ robotId, from, heading, now, goals, mode: EMPTY, kin }, { layout, reservations: res, tickMs });
	if (p) {
		res.removeRobot(robotId);
		res.addRobot({ id: robotId, cell: from } as Robot, p, now);
	}
	return p;
}

/** A table holding each robot resting on its start cell, as the sim builds it before planning. */
function resting(layout: ReturnType<typeof open>, starts: Cell[]) {
	const res = new Reservations(layout);
	starts.forEach((cell, i) => {
		res.addRobot({ id: i + 1, cell } as Robot, null, 0);
	});
	return res;
}

/** Fails if two plans hold the same cell at an overlapping time. */
function expectNoConflicts(plans: Plan[]) {
	const holds = plans.flatMap((p, robot) => occupancy(p).map((o) => ({ ...o, robot })));
	for (const a of holds) {
		for (const b of holds) {
			if (a.robot >= b.robot || a.cell.x !== b.cell.x || a.cell.z !== b.cell.z) continue;
			const overlap = a.from <= (b.to ?? Number.POSITIVE_INFINITY) && b.from <= (a.to ?? Number.POSITIVE_INFINITY);
			expect(overlap, `robots ${a.robot} and ${b.robot} both hold (${a.cell.x}, ${a.cell.z})`).toBe(false);
		}
	}
}

describe('CooperativeAStar', () => {
	it('drives a straight run in the kinematic time', () => {
		const layout = open(8, 1);
		const p = plan(layout, new Reservations(layout), 1, { x: 0, z: 0 }, 1, [{ x: 7, z: 0 }]);
		expect(p?.segments).toHaveLength(1);
		expect(p?.end).toBe(runTicks(7, 1, kin, tickMs)[7]);
	});

	it('turns before it drives', () => {
		const layout = open(3, 3);
		const p = plan(layout, new Reservations(layout), 1, { x: 0, z: 0 }, 0, [{ x: 0, z: 2 }]) as Plan;
		expect(p.segments.map((s) => s.kind)).toEqual(['turn', 'turn', 'run']);
		expect(p.end).toBe(turnTicks(2, kin, tickMs) + (runTicks(2, 1, kin, tickMs)[2] as number));
		expect(poseAt(p, p.end)).toMatchObject({ cell: { x: 0, z: 2 }, heading: 2, moving: false });
	});

	it('keeps head-on robots apart', () => {
		const layout = open(6, 2);
		const res = resting(layout, [
			{ x: 0, z: 0 },
			{ x: 5, z: 0 }
		]);
		const a = plan(layout, res, 1, { x: 0, z: 0 }, 1, [{ x: 4, z: 0 }]) as Plan;
		const b = plan(layout, res, 2, { x: 5, z: 0 }, 3, [{ x: 1, z: 0 }]) as Plan;
		expect(a && b).toBeTruthy();
		expectNoConflicts([a, b]);
	});

	it('keeps crossing robots apart', () => {
		const layout = open(5, 5);
		const res = resting(layout, [
			{ x: 0, z: 2 },
			{ x: 2, z: 0 }
		]);
		const a = plan(layout, res, 1, { x: 0, z: 2 }, 1, [{ x: 4, z: 2 }]) as Plan;
		const b = plan(layout, res, 2, { x: 2, z: 0 }, 2, [{ x: 2, z: 4 }]) as Plan;
		expectNoConflicts([a, b]);
	});

	it('waits behind a robot in a one-lane corridor instead of running into it', () => {
		const layout = parseLayout('H>H>H>H>H>H>H>H.');
		const res = resting(layout, [
			{ x: 2, z: 0 },
			{ x: 0, z: 0 }
		]);
		const a = plan(layout, res, 1, { x: 2, z: 0 }, 1, [{ x: 7, z: 0 }]) as Plan;
		const b = plan(layout, res, 2, { x: 0, z: 0 }, 1, [{ x: 6, z: 0 }]) as Plan;
		expectNoConflicts([a, b]);
		// Alone, b would arrive in one 6-cell run; behind a it has to wait.
		expect(b.end).toBeGreaterThan(runTicks(6, 1, kin, tickMs)[6] as number);
	});

	it('only stops where it can stay: a goal someone passes later is reached after they pass', () => {
		const layout = parseLayout('H>H>H>H>H.\nH^H.H.H.H.');
		const res = resting(layout, [
			{ x: 0, z: 0 },
			{ x: 0, z: 1 }
		]);
		const passer = plan(layout, res, 1, { x: 0, z: 0 }, 1, [{ x: 4, z: 0 }]) as Plan;
		const stopper = plan(layout, res, 2, { x: 0, z: 1 }, 0, [{ x: 0, z: 0 }]) as Plan;
		expectNoConflicts([passer, stopper]);
		const leaves = occupancy(passer).find((o) => o.cell.x === 0 && o.cell.z === 0)?.to as number;
		expect(stopper.end).toBeGreaterThan(leaves);
	});

	it('falls back to the next goal when the first is held forever', () => {
		const layout = open(4, 1);
		const res = new Reservations(layout);
		res.add({ x: 3, z: 0 }, { from: 0, to: null, robotId: 9 });
		const p = plan(layout, res, 1, { x: 0, z: 0 }, 1, [
			{ x: 3, z: 0 },
			{ x: 2, z: 0 }
		]);
		expect(p?.goal).toEqual({ x: 2, z: 0 });
	});

	it('rejects a goal reached after the horizon, and accepts one reached exactly on it', () => {
		const layout = parseLayout('H>H.');
		const arrive = runTicks(1, 1, kin, tickMs)[1] as number;
		const request = { robotId: 1, from: { x: 0, z: 0 }, heading: 1 as Heading, now: 0, goals: [{ x: 1, z: 0 }], mode: EMPTY, kin };
		const ctx = { layout, reservations: new Reservations(layout), tickMs };
		expect(new CooperativeAStar({ ...DEFAULT_LIMITS, horizon: arrive - 1 }).plan(request, ctx)).toBeNull();
		expect(new CooperativeAStar({ ...DEFAULT_LIMITS, horizon: arrive }).plan(request, ctx)?.end).toBe(arrive);
	});

	it('waits for a later free stretch at a goal that is busy for a while after the earliest arrival', () => {
		const layout = parseLayout('H>H.');
		const arrive = runTicks(1, 1, kin, tickMs)[1] as number;
		const res = new Reservations(layout);
		res.add({ x: 1, z: 0 }, { from: arrive + 10, to: arrive + 20, robotId: 9 });
		const p = plan(layout, res, 1, { x: 0, z: 0 }, 1, [{ x: 1, z: 0 }]) as Plan;
		expect(p).not.toBeNull();
		expect(
			occupancy(p)
				.filter((o) => o.cell.x === 1)
				.every((o) => o.from > arrive + 20)
		).toBe(true);
	});

	it('waits past many busy stretches at a goal', () => {
		const layout = parseLayout('H>H.');
		const res = new Reservations(layout);
		// Nine visitors in a row; the goal is free for good only after the last.
		for (let i = 0; i < 9; i++) res.add({ x: 1, z: 0 }, { from: 30 + 40 * i, to: 40 + 40 * i, robotId: 9 });
		const p = plan(layout, res, 1, { x: 0, z: 0 }, 1, [{ x: 1, z: 0 }]) as Plan;
		expect(p).not.toBeNull();
		expect(
			occupancy(p)
				.filter((o) => o.cell.x === 1)
				.every((o) => o.from > 30 + 40 * 8 + 10)
		).toBe(true);
	});

	it('tries a longer run when a shorter one meets a cell taken for good later on', () => {
		const layout = parseLayout('H>H>H>H.');
		const res = new Reservations(layout);
		// A robot arrives at (1, 0) at tick 25 and stays: a two-cell run would still be on it then.
		res.add({ x: 1, z: 0 }, { from: 25, to: null, robotId: 9 });
		const p = plan(layout, res, 1, { x: 0, z: 0 }, 1, [{ x: 3, z: 0 }]) as Plan;
		expect(p?.goal).toEqual({ x: 3, z: 0 });
		const onCell1 = occupancy(p).filter((o) => o.cell.x === 1);
		expect(onCell1.every((o) => o.to !== null && o.to < 25)).toBe(true);
	});

	it('returns null when every way is blocked', () => {
		const layout = parseLayout('H>H>H.');
		const res = new Reservations(layout);
		res.add({ x: 1, z: 0 }, { from: 0, to: null, robotId: 9 });
		expect(plan(layout, res, 1, { x: 0, z: 0 }, 1, [{ x: 2, z: 0 }])).toBeNull();
	});

	it('gives up at once on a goal walled off by robots resting around it', () => {
		const layout = open(20, 20);
		const res = resting(layout, [
			{ x: 9, z: 10 },
			{ x: 11, z: 10 },
			{ x: 10, z: 9 },
			{ x: 10, z: 11 }
		]);
		let probes = 0;
		const counted = Object.assign(Object.create(Object.getPrototypeOf(res)), res) as Reservations;
		counted.safeInterval = (...args) => {
			probes++;
			return res.safeInterval(...args);
		};
		expect(plan(layout, counted, 9, { x: 0, z: 0 }, 1, [{ x: 10, z: 10 }])).toBeNull();
		// Only the start cell is looked up: the search itself never runs.
		expect(probes).toBe(1);
	});

	it('still plans past a cell a robot will rest on, when it gets there before the rest starts', () => {
		const layout = open(8, 1);
		const later = new Reservations(layout);
		later.add({ x: 5, z: 0 }, { from: 1000, to: null, robotId: 2 });
		expect(plan(layout, later, 1, { x: 0, z: 0 }, 1, [{ x: 7, z: 0 }])).not.toBeNull();
		// A rest that starts before it could get there walls the corridor off.
		const soon = new Reservations(layout);
		soon.add({ x: 5, z: 0 }, { from: 5, to: null, robotId: 2 });
		expect(plan(layout, soon, 1, { x: 0, z: 0 }, 1, [{ x: 7, z: 0 }])).toBeNull();
	});

	it('plans many robots across a floor without conflicts', () => {
		const layout = open(10, 10);
		const res = resting(
			layout,
			Array.from({ length: 10 }, (_, i) => ({ x: i, z: 0 }))
		);
		const plans: Plan[] = [];
		for (let i = 0; i < 10; i++) {
			const p = plan(layout, res, i + 1, { x: i, z: 0 }, 2, [{ x: 9 - i, z: 9 }]);
			expect(p, `robot ${i + 1}`).not.toBeNull();
			plans.push(p as Plan);
		}
		expectNoConflicts(plans);
	});
});

describe('CooperativeAStar stats', () => {
	const layout = open(6, 3);
	const request = (goals: Cell[], from: Cell = { x: 0, z: 1 }) => ({
		robotId: 1,
		from,
		heading: 1 as Heading,
		now: 0,
		goals,
		mode: EMPTY,
		kin
	});

	it('counts a found plan and the nodes it expanded', () => {
		const stats = createPlanStats();
		const p = planner.plan(request([{ x: 5, z: 1 }]), { layout, reservations: new Reservations(layout), tickMs, stats });
		expect(p).not.toBeNull();
		expect(stats).toMatchObject({ calls: 1, found: 1, failed: 0, searches: 1 });
		expect(stats.expansions).toBeGreaterThan(0);
		expect(stats.maxExpansions).toBe(stats.expansions);
	});

	it('counts each failed search by its reason, one search per goal tried', () => {
		const stats = createPlanStats();
		// Robot 2 rests on the first goal; robots 3–5 wall off the second.
		const res = resting(layout, [{ x: 0, z: 0 }]);
		res.removeRobot(1);
		res.addRobot({ id: 2, cell: { x: 5, z: 1 } } as Robot, null, 0);
		for (const [id, z] of [
			[3, 0],
			[4, 1],
			[5, 2]
		] as const)
			res.addRobot({ id, cell: { x: 3, z } } as Robot, null, 0);
		const p = planner.plan(
			request([
				{ x: 5, z: 1 },
				{ x: 4, z: 0 }
			]),
			{ layout, reservations: res, tickMs, stats }
		);
		expect(p).toBeNull();
		expect(stats).toMatchObject({ calls: 1, found: 0, failed: 1, searches: 2, failGoalHeld: 1, failWalledOff: 1 });
	});

	it('counts a search that hits the expansion limit', () => {
		const stats = createPlanStats();
		const tight = new CooperativeAStar({ ...DEFAULT_LIMITS, maxExpansions: 1 });
		expect(tight.plan(request([{ x: 5, z: 2 }]), { layout, reservations: new Reservations(layout), tickMs, stats })).toBeNull();
		expect(stats).toMatchObject({ failed: 1, failLimit: 1, expansions: 1 });
	});

	it('plans the same with stats as without', () => {
		const res = resting(layout, [
			{ x: 0, z: 1 },
			{ x: 2, z: 1 }
		]);
		const goals = [{ x: 5, z: 1 }];
		const without = planner.plan(request(goals), { layout, reservations: res, tickMs });
		const withStats = planner.plan(request(goals), { layout, reservations: res, tickMs, stats: createPlanStats() });
		expect(withStats).toEqual(without);
	});
});
