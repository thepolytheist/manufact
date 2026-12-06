import { type Cell, parseLayout } from '@manufact/layouts';
import { describe, expect, it } from 'vitest';
import type { Heading, Robot } from '../model';
import { runTicks, turnTicks } from '../robots/kinematics';
import { EMPTY } from './graph';
import { occupancy, type Plan, poseAt } from './plan';
import { CooperativeAStar } from './planner';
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
		expect(poseAt(p, 0, p.end)).toMatchObject({ cell: { x: 0, z: 2 }, heading: 2, moving: false });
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

	it('returns null when every way is blocked', () => {
		const layout = parseLayout('H>H>H.');
		const res = new Reservations(layout);
		res.add({ x: 1, z: 0 }, { from: 0, to: null, robotId: 9 });
		expect(plan(layout, res, 1, { x: 0, z: 0 }, 1, [{ x: 2, z: 0 }])).toBeNull();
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
