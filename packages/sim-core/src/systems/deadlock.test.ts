import { type Cell, parseLayout } from '@manufact/layouts';
import { describe, expect, it } from 'vitest';
import { createSim, insert, parkingSpots, rows, type Sim } from '../index';
import { STUCK_TICKS } from './deadlock';

/**
 * A loop with a dead-end storage pocket at (1..3, 3), entered only from (0, 3), and two parking
 * spots elsewhere at (5, 2) and, in a dead end of its own, (4, 4).
 */
const layout = parseLayout(`
X.C.X.X.X.X.X.
HvH<H<H<H<H<H<
HvX.X.X.X.S.H^
HvS.S.S.X.X.H^
HvX.X.X.S.X.H^
H>H>H+H>H>H>H^
X.X.QvQ^X.X.X.
X.X.T>Q^X.X.X.
`);

/** Two robots placed by hand, each with a park task to `goal`, or none. */
function scene(a: { at: Cell; goal: Cell | null }, b: { at: Cell; goal: Cell | null }, floor = layout): Sim {
	const sim = createSim({ seed: 1, layout: floor, settings: { robots: 2, ordersPerHour: 0 } });
	const { world } = sim.state;
	for (const charger of rows(world.charger)) charger.robotId = null;
	[a, b].forEach(({ at, goal }, i) => {
		const robot = world.robot.rows[i + 1]!;
		robot.cell = at;
		robot.battery = 1;
		robot.state = 'idle';
		if (goal) {
			const task = insert(world.task, {
				kind: 'park',
				status: 'assigned',
				robotId: robot.id,
				phase: 'toSpot',
				podId: null,
				stationId: null,
				chargerId: null,
				spot: goal,
				picks: [],
				pickDue: null,
				graspFails: 0,
				createdTick: 0
			});
			robot.taskId = task.id;
		}
	});
	return sim;
}

const cellOf = (sim: Sim, id: number) => sim.state.world.robot.rows[id]!.cell;

describe('deadlock recovery', () => {
	it('moves an idle robot out of the only way to another robot goal', () => {
		// Robot 2 sits idle in the middle of the pocket; robot 1 wants its far end.
		const sim = scene({ at: { x: 0, z: 1 }, goal: { x: 3, z: 3 } }, { at: { x: 2, z: 3 }, goal: null });
		sim.step(STUCK_TICKS + 600);
		expect(sim.events.ofType('RobotStuck').map((e) => e.refs[0]?.id)).toEqual([1]);
		expect(sim.events.ofType('RobotYielded').map((e) => [e.refs[0]?.id, e.forRobot])).toEqual([[2, 1]]);
		expect(cellOf(sim, 1)).toEqual({ x: 3, z: 3 });
		expect([
			{ x: 5, z: 2 },
			{ x: 4, z: 4 }
		]).toContainEqual(cellOf(sim, 2));
	});

	it('breaks a cycle of robots waiting on each other', () => {
		// Robot 1 is deep in the pocket and wants out; robot 2 blocks its way and wants robot 1's cell.
		const sim = scene({ at: { x: 3, z: 3 }, goal: { x: 5, z: 2 } }, { at: { x: 2, z: 3 }, goal: { x: 3, z: 3 } });
		sim.step(STUCK_TICKS + 900);
		expect(sim.events.ofType('DeadlockDetected').map((e) => e.robots)).toEqual([[1, 2]]);
		// The higher ID gives way; then robot 1 gets out.
		expect(sim.events.ofType('RobotYielded').map((e) => e.refs[0]?.id)).toEqual([2]);
		expect(cellOf(sim, 1)).toEqual({ x: 5, z: 2 });
		expect(rows(sim.state.world.robot).every((r) => r.plan === null && r.stuckSince === null)).toBe(true);
	});

	it('breaks a cycle with a robot that can get out, not just the highest ID', () => {
		// Robot 2 is deep in the pocket and wants out; robot 1 blocks its way and wants robot 2's cell.
		// Robot 2 can't leave past robot 1, so robot 1 gives way instead.
		const sim = scene({ at: { x: 2, z: 3 }, goal: { x: 3, z: 3 } }, { at: { x: 3, z: 3 }, goal: { x: 5, z: 2 } });
		sim.step(STUCK_TICKS + 900);
		expect(sim.events.ofType('DeadlockDetected').map((e) => e.robots)).toEqual([[1, 2]]);
		expect(sim.events.ofType('RobotYielded').map((e) => e.refs[0]?.id)).toEqual([1]);
		expect(cellOf(sim, 2)).toEqual({ x: 5, z: 2 });
	});

	it('only parks robots where they can get to and back from', () => {
		// Without the move north from (4, 5), the dead end at (4, 4) can't be reached.
		const blind = JSON.parse(JSON.stringify(layout)) as typeof layout;
		blind.ways[5 * blind.width + 4] = (blind.ways[5 * blind.width + 4] as number) & ~1;
		expect(parkingSpots(blind)).not.toContainEqual({ x: 4, z: 4 });
		expect(parkingSpots(blind)).toContainEqual({ x: 5, z: 2 });
		const sim = scene({ at: { x: 0, z: 1 }, goal: { x: 3, z: 3 } }, { at: { x: 2, z: 3 }, goal: null }, blind);
		sim.step(STUCK_TICKS + 600);
		expect(cellOf(sim, 1)).toEqual({ x: 3, z: 3 });
		expect(cellOf(sim, 2)).toEqual({ x: 5, z: 2 });
	});

	it('never asks a faulted robot to yield', () => {
		const sim = scene({ at: { x: 0, z: 1 }, goal: { x: 3, z: 3 } }, { at: { x: 2, z: 3 }, goal: null });
		const dead = sim.state.world.robot.rows[2]!;
		dead.state = 'faulted';
		sim.step(STUCK_TICKS + 600);
		expect(sim.events.ofType('RobotYielded')).toEqual([]);
		expect(dead.taskId).toBeNull();
		expect(cellOf(sim, 2)).toEqual({ x: 2, z: 3 });
	});
});
