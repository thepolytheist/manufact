import { parseLayout, presetLayout } from '@manufact/layouts';
import { describe, expect, it } from 'vitest';
import { createSim, idleDrain, insert, type Plan, rows, runTicks, type SimEvent, type TaskAllocator } from '../index';
import { createWorld } from '../model';
import { Rng } from '../rng';
import { seedWorld } from '../seed';
import { DEFAULT_SETTINGS } from '../settings';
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
		expect(story(sim.events.since(0), taskId)).toEqual(['TaskCreated', 'PodAssigned', 'TaskAssigned', 'TaskCompleted']);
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
		const sim = createSim({ seed: 1, layout, settings: { ordersPerHour: 0 } });
		sim.step(1500);
		const spots = parkingSpots(layout);
		for (const robot of rows(sim.state.world.robot)) {
			const parked = spots.some((s) => s.x === robot.cell.x && s.z === robot.cell.z);
			const docked = rows(sim.state.world.charger).some((c) => c.robotId === robot.id);
			expect(parked || docked, `robot ${robot.id} at (${robot.cell.x}, ${robot.cell.z})`).toBe(true);
		}
		sim.enqueue({ type: 'updateSettings', settings: { ordersPerHour: 3600 } });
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
	it('charges only per metre on the tick a run arrives', () => {
		const sim = createSim({ seed: 1, layout, settings: { ordersPerHour: 0 } });
		const robot = sim.state.world.robot.rows[5]!;
		robot.battery = 1;
		const from = robot.cell;
		const to = { x: from.x + 1, z: from.z };
		const times = runTicks(1, layout.cellSize, robot.kin, sim.state.clock.tickMs);
		robot.plan = {
			from,
			heading: 1,
			start: 0,
			segments: [{ kind: 'run', heading: 1, cells: [to], times }],
			goal: to,
			end: times[1] as number
		};
		sim.step(times[1] as number);
		expect(robot.cell).toEqual(to);
		expect(robot.battery).toBeCloseTo(1 - layout.cellSize * sim.state.settings.drainPerMeter, 12);
	});

	it('drains the idle rate while a robot waits or turns on its plan', () => {
		const sim = createSim({ seed: 1, layout, settings: { ordersPerHour: 0 } });
		const robot = sim.state.world.robot.rows[5]!;
		robot.battery = 1;
		// Waits until tick 20, then turns in place.
		robot.plan = {
			from: robot.cell,
			heading: robot.heading,
			start: 0,
			segments: [{ kind: 'turn', heading: 1, start: 20, end: 35 }],
			goal: robot.cell,
			end: 35
		};
		sim.step(30);
		expect(robot.battery).toBeCloseTo(1 - 30 * idleDrain(sim.state.clock.tickMs, sim.state.settings), 12);
	});
});

describe('charging policy', () => {
	/** A sim with robot 5 (on the highway, not docked) given a pod trip in `phase`, at `battery`. */
	function setup(phase: 'toPod' | 'toStation', battery: number) {
		const sim = createSim({ seed: 1, layout, settings: { ordersPerHour: 0 } });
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
			picks: [],
			pickDue: null,
			graspFails: 0,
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
		const sim = createSim({ seed: 1, layout, settings: { ordersPerHour: 0 } });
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
	it('hands back a charge claim when the battery runs out before it docks', () => {
		const sim = createSim({ seed: 1, layout, settings: { ordersPerHour: 0 } });
		const { world } = sim.state;
		const robot = world.robot.rows[5]!;
		const charger = rows(world.charger)[0]!;
		charger.robotId = null;
		const task = insert(world.task, {
			kind: 'charge',
			status: 'assigned',
			robotId: robot.id,
			phase: 'toCharger',
			podId: null,
			stationId: null,
			chargerId: charger.id,
			spot: null,
			picks: [],
			pickDue: null,
			graspFails: 0,
			createdTick: 0
		});
		robot.taskId = task.id;
		robot.battery = 1e-12;
		robot.retryAt = 1000;
		sim.step();
		expect(robot.state).toBe('faulted');
		expect(sim.events.ofType('TaskReleased').map((e) => [e.refs[0]?.id, e.reason])).toEqual([[task.id, 'battery depleted']]);
		expect(world.task.rows[task.id]).toBeUndefined();
		expect(robot.taskId).toBeNull();
	});

	it('hands a single charger between two robots without blocking it', () => {
		const loop = parseLayout(`
X.C.X.X.X.X.
HvH<H<H<H<H<
HvP.S.S.X.H^
H>H>H+H>H>H^
X.X.QvQ^X.X.
X.X.T>Q^X.X.
`);
		const sim = createSim({
			seed: 2,
			layout: loop,
			settings: { robots: 2, skus: 5, ordersPerHour: 0, chargeThreshold: 0.8, idleDrainPerHour: 1 }
		});
		sim.step(36_000 * 2);
		expect(sim.events.ofType('BatteryDepleted')).toEqual([]);
		const charged = new Set(sim.events.ofType('ChargingFinished').map((e) => e.refs[0]?.id));
		expect([...charged].sort()).toEqual([1, 2]);
	});

	it('refuses a fleet bigger than the parking spots, chargers aside', () => {
		const loop = parseLayout(`
X.C.X.X.X.X.
HvH<H<H<H<H<
HvP.S.X.X.H^
H>H>H+H>H>H^
X.X.QvQ^X.X.
X.X.T>Q^X.X.
`);
		expect(() => createSim({ seed: 2, layout: loop, settings: { robots: 2 } })).toThrow(/1 parking spots, too few for 2 robots/);
	});

	it('refuses a fleet before seeding anything, so the world and streams are untouched', () => {
		const world = createWorld();
		const rng = Rng.stream(1, 'inventory');
		const before = [...rng.state];
		expect(() => seedWorld(world, layout, { ...DEFAULT_SETTINGS, robots: 10_000 }, rng, Rng.stream(1, 'robots'))).toThrow(RangeError);
		expect(world).toEqual(createWorld());
		expect(rng.state).toEqual(before);
	});

	it('lets a robot resting on a free charger take that charger', () => {
		const sim = createSim({ seed: 1, layout, settings: { ordersPerHour: 0 } });
		const { world } = sim.state;
		const charger = rows(world.charger)[0]!;
		const robot = world.robot.rows[charger.robotId as number]!;
		// It has just finished charging, but is low again and still sitting there.
		charger.robotId = null;
		robot.state = 'idle';
		robot.battery = 0.1;
		sim.step();
		const task = world.task.rows[robot.taskId as number];
		expect(task?.kind).toBe('charge');
		expect(task?.chargerId).toBe(charger.id);
	});

	it('refuses a layout without stations with that reason', () => {
		expect(() => createSim({ seed: 1, layout: parseLayout('C.S.S.S.'), settings: { robots: 1 } })).toThrow(/no stations/);
	});
});
