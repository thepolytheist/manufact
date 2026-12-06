import { presetLayout } from '@manufact/layouts';
import { describe, expect, it } from 'vitest';
import { createSim, insert, type Plan, rows, runTicks, type SimEvent, type TaskAllocator } from '../index';
import { parkingSpots } from './spots';

const layout = presetLayout('small');

/** Events about one task, in order. */
const story = (events: readonly SimEvent[], taskId: number) =>
	events.filter((e) => e.refs.some((r) => r.kind === 'task' && r.id === taskId) || false).map((e) => e.type);

describe('tasks', () => {
	it('carries a pod to a station and back home', () => {
		const sim = createSim({ seed: 5, layout });
		let done: SimEvent | undefined;
		for (let i = 0; i < 200 && !done; i++) {
			sim.step(100);
			done = sim.events.ofType('TaskCompleted').find((e) => e.kind === 'fetchPod');
		}
		expect(done).toBeDefined();
		const taskId = done?.refs[0]?.id as number;
		expect(story(sim.events.since(0), taskId)).toEqual(['TaskCreated', 'TaskAssigned', 'TaskCompleted']);
		const robotId = done?.refs[1]?.id as number;
		const robotStory = sim.events
			.since(0)
			.filter((e) => e.tick <= (done?.tick as number) && e.refs[0]?.kind === 'robot' && e.refs[0].id === robotId)
			.map((e) => e.type)
			.filter((t) => t === 'PodLifted' || t === 'PodLowered');
		expect(robotStory.slice(-2)).toEqual(['PodLifted', 'PodLowered']);
		// The task is gone; its pod is home and free.
		expect(sim.state.world.task.rows[taskId]).toBeUndefined();
		const podId = sim.events.ofType('PodLowered').find((e) => e.refs[0]?.id === robotId)?.refs[1]?.id as number;
		const pod = sim.state.world.pod.rows[podId];
		expect(pod?.carriedBy === null || pod?.carriedBy !== robotId).toBe(true);
	});

	it('parks idle robots off the highway, then gives them work', () => {
		const sim = createSim({ seed: 1, layout, settings: { podVisitsPerHour: 0 } });
		sim.step(1500);
		const spots = parkingSpots(layout);
		for (const robot of rows(sim.state.world.robot)) {
			const parked = spots.some((s) => s.x === robot.cell.x && s.z === robot.cell.z);
			const docked = rows(sim.state.world.charger).some((c) => c.robotId === robot.id);
			expect(parked || docked, `robot ${robot.id} at (${robot.cell.x}, ${robot.cell.z})`).toBe(true);
		}
		sim.enqueue({ type: 'updateSettings', settings: { podVisitsPerHour: 3600 } });
		sim.step(200);
		expect(sim.events.ofType('TaskAssigned').some((e) => e.kind === 'fetchPod')).toBe(true);
	});

	it('uses a swapped-in allocator, and ignores assignments that make no sense', () => {
		const picks: number[] = [];
		const lowestId: TaskAllocator = {
			name: 'lowest-id',
			assign({ tasks, robots }) {
				const [task] = tasks;
				const [robot] = robots;
				if (!task || !robot) return [];
				picks.push(robot.id);
				// The second and third are invalid: a robot twice, and a task that doesn't exist.
				return [
					{ taskId: task.id, robotId: robot.id },
					{ taskId: task.id, robotId: robot.id },
					{ taskId: 9999, robotId: robot.id }
				];
			}
		};
		const sim = createSim({ seed: 2, layout, allocator: lowestId });
		sim.step(3000);
		const assigned = sim.events.ofType('TaskAssigned').filter((e) => e.kind === 'fetchPod');
		expect(assigned.length).toBeGreaterThan(0);
		expect(assigned.map((e) => e.refs[1]?.id)).toEqual(picks.slice(0, assigned.length));
	});

	it('moves robots on the kinematic schedule and drains their batteries', () => {
		const sim = createSim({ seed: 3, layout });
		let plan: Plan | null = null;
		let robotId = 0;
		while (!plan) {
			sim.step();
			const moving = rows(sim.state.world.robot).find((r) => r.plan?.segments.some((s) => s.kind === 'run'));
			if (moving) {
				plan = JSON.parse(JSON.stringify(moving.plan)) as Plan;
				robotId = moving.id;
			}
		}
		const start = sim.state.world.robot.rows[robotId];
		const before = { battery: start?.battery as number, odometer: start?.odometer as number };
		for (const seg of plan.segments) {
			if (seg.kind !== 'run') continue;
			const offsets = runTicks(seg.cells.length, layout.cellSize, start?.kin as never, sim.state.clock.tickMs);
			expect(seg.times.map((t) => t - (seg.times[0] as number))).toEqual(offsets);
		}
		sim.step(plan.end - sim.state.clock.tick);
		const arrived = sim.events.ofType('RobotArrived').filter((e) => e.refs[0]?.id === robotId);
		expect(arrived.at(-1)?.tick).toBe(plan.end);
		const robot = sim.state.world.robot.rows[robotId];
		expect(robot?.cell).toEqual(plan.goal);
		const metres = (robot?.odometer as number) - before.odometer;
		expect(metres).toBeGreaterThan(0);
		expect(robot?.battery).toBeLessThan(before.battery - metres * sim.state.settings.drainPerMeter + 1e-9);
	});
});

describe('charging policy', () => {
	/** A sim with robot 5 (on the highway, not docked) given a pod trip in `phase`, at `battery`. */
	function setup(phase: 'toPod' | 'toStation', battery: number) {
		const sim = createSim({ seed: 1, layout, settings: { podVisitsPerHour: 0 } });
		const { world } = sim.state;
		const robot = world.robot.rows[5]!;
		const pod = rows(world.pod)[0]!;
		const task = insert(world.task, {
			kind: 'fetchPod',
			status: 'assigned',
			robotId: robot.id,
			phase,
			podId: pod.id,
			stationId: 1,
			chargerId: null,
			spot: null,
			createdTick: 0
		});
		if (phase === 'toStation') {
			robot.podId = pod.id;
			pod.carriedBy = robot.id;
		}
		robot.taskId = task.id;
		robot.battery = battery;
		return { sim, robot, task };
	}

	it('hands back a trip to a pod when the battery is very low, and goes to charge', () => {
		const { sim, robot, task } = setup('toPod', 0.1);
		sim.step();
		expect(sim.events.ofType('TaskReleased').map((e) => e.refs[0]?.id)).toEqual([task.id]);
		// Back in the pool, so the allocator may already have given it to another robot.
		expect(sim.state.world.task.rows[task.id]?.robotId).not.toBe(robot.id);
		expect(sim.state.world.task.rows[robot.taskId as number]?.kind).toBe('charge');
	});

	it('finishes a trip with a pod on board before charging', () => {
		const { sim, robot, task } = setup('toStation', 0.1);
		sim.step();
		expect(sim.events.ofType('TaskReleased')).toEqual([]);
		expect(robot.taskId).toBe(task.id);
	});

	it('sends a low idle robot to the nearest free charger, then back to work when full', () => {
		const sim = createSim({ seed: 1, layout, settings: { podVisitsPerHour: 0 } });
		const robot = sim.state.world.robot.rows[5]!;
		robot.battery = 0.25;
		let started = false;
		let finished = false;
		for (let i = 0; i < 40_000 && !finished; i++) {
			sim.step();
			started ||= sim.events.ofType('ChargingStarted').some((e) => e.refs[0]?.id === 5);
			finished = sim.events.ofType('ChargingFinished').some((e) => e.refs[0]?.id === 5);
		}
		expect(started && finished).toBe(true);
		expect(robot.battery).toBeGreaterThanOrEqual(sim.state.settings.chargeTarget);
		expect(rows(sim.state.world.charger).some((c) => c.robotId === 5)).toBe(false);
	});
});
