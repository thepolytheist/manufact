/**
 * Task progress: moves each robot's task through its phases when the robot is at rest, and says
 * where it has to go next (`goalsFor`, read by the planning system).
 *
 * fetchPod: toPod → lift → toStation → atStation (the station picks) → toHome → lower → done.
 * charge: awaitCharger (parked) → toCharger → charging → done (the charging system ends it).
 * park and yield: toSpot → done.
 * movePallet (pallet floors): toPod → lift → toStation (a dock or cell station) → lower there → done.
 */
import type { Cell } from '@manufact/layouts';
import type { Robot, Task } from '../model';
import { EMPTY, type Mode, manhattan } from '../nav/graph';
import { ticksFor } from '../robots/kinematics';
import { must } from '../store';
import { at, completeTask, emit, robotRef, type SystemContext, taskOf } from '../systems/context';
import { parkingSpots } from './spots';

export function progress(ctx: SystemContext): void {
	const { world } = ctx.state;
	for (const robot of Object.values(world.robot.rows)) {
		if (robot.state === 'faulted' || robot.plan !== null) continue;
		if (robot.busyUntil !== null) {
			if (ctx.now < robot.busyUntil) continue;
			robot.busyUntil = null;
		}
		const task = taskOf(ctx, robot);
		if (task) advance(ctx, robot, task);
	}
}

function advance(ctx: SystemContext, robot: Robot, task: Task): void {
	const { world, settings, clock } = ctx.state;
	const busy = (ms: number, state: Robot['state']) => {
		robot.busyUntil = ctx.now + ticksFor(ms, clock.tickMs);
		robot.state = state;
	};
	switch (task.phase) {
		case 'toPod': {
			const pod = must(world.pod, task.podId as number);
			if (!at(robot.cell, pod.cell)) return;
			task.phase = 'lift';
			busy(robot.kin.liftMs, 'lifting');
			return;
		}
		case 'lift': {
			const pod = must(world.pod, task.podId as number);
			robot.podId = pod.id;
			pod.carriedBy = robot.id;
			robot.battery -= settings.drainPerLift;
			// A pallet belongs where it is going from the moment it leaves the floor, so a dropped one is put
			// back there, not on the dock or lane it came from, which may already hold the next pallet.
			if (task.kind === 'movePallet') pod.home = { ...must(world.station, task.stationId as number).cell };
			emit(ctx, 'PodLifted', [robotRef(robot), { kind: 'pod', id: pod.id }], {});
			task.phase = 'toStation';
			robot.state = 'idle';
			advance(ctx, robot, task);
			return;
		}
		case 'toStation': {
			const station = must(world.station, task.stationId as number);
			if (!at(robot.cell, station.cell)) return;
			if (task.kind === 'movePallet') {
				// Set the pallet down where it is going; the floor's systems take it from there.
				task.phase = 'lower';
				busy(robot.kin.lowerMs, 'lowering');
				return;
			}
			// The station's picker takes over (systems/stations.ts) and sends the pod home when done.
			task.phase = 'atStation';
			robot.state = 'atStation';
			return;
		}
		case 'atStation':
			return;
		case 'toHome': {
			const pod = must(world.pod, task.podId as number);
			if (!at(robot.cell, pod.home)) return;
			task.phase = 'lower';
			busy(robot.kin.lowerMs, 'lowering');
			return;
		}
		case 'lower': {
			const pod = must(world.pod, task.podId as number);
			robot.podId = null;
			pod.carriedBy = null;
			// A pallet stays where it was set down, and that is now where it belongs.
			if (task.kind === 'movePallet') pod.home = { ...robot.cell };
			pod.cell = { ...pod.home };
			robot.battery -= settings.drainPerLift;
			emit(ctx, 'PodLowered', [robotRef(robot), { kind: 'pod', id: pod.id }], {});
			completeTask(ctx, robot, task);
			return;
		}
		case 'awaitCharger':
			if (task.spot === null && !restingOffHighway(ctx, robot)) task.spot = freeSpot(ctx, robot.cell);
			return;
		case 'toCharger': {
			const charger = must(world.charger, task.chargerId as number);
			if (!at(robot.cell, charger.cell)) return;
			task.phase = 'charging';
			charger.robotId = robot.id;
			robot.state = 'charging';
			emit(ctx, 'ChargingStarted', [robotRef(robot), { kind: 'charger', id: charger.id }], { battery: robot.battery });
			return;
		}
		case 'charging':
			return;
		case 'toSpot':
			if (task.spot === null || at(robot.cell, task.spot)) completeTask(ctx, robot, task);
			return;
	}
}

/** Where a robot at rest has to go for its task, best first, and how it drives; null if it stays put. */
export function goalsFor(ctx: SystemContext, robot: Robot, task: Task): { goals: Cell[]; mode: Mode } | null {
	const { world } = ctx.state;
	switch (task.phase) {
		case 'toPod':
			return { goals: [must(world.pod, task.podId as number).cell], mode: EMPTY };
		case 'toStation': {
			const station = must(world.station, task.stationId as number);
			// The station, else the queue cell nearest it, but never back past where the robot already is.
			const queue = [...station.queue].reverse();
			const here = queue.findIndex((q) => at(q, robot.cell));
			const ahead = here < 0 ? queue : queue.slice(0, here);
			return { goals: [station.cell, ...ahead], mode: { carrying: true, dropAt: null } };
		}
		case 'toHome': {
			const home = must(world.pod, task.podId as number).home;
			return { goals: [home], mode: { carrying: true, dropAt: home } };
		}
		case 'toCharger':
			return { goals: [must(world.charger, task.chargerId as number).cell], mode: EMPTY };
		case 'awaitCharger':
		case 'toSpot':
			return task.spot && !at(robot.cell, task.spot) ? { goals: [task.spot], mode: EMPTY } : null;
		default:
			return null;
	}
}

/** True if the robot is on a parking spot (where it may wait without blocking anyone). */
export function onParkingSpot(ctx: SystemContext, robot: Robot): boolean {
	return parkingSpots(ctx.layout).some((s) => at(s, robot.cell));
}

function restingOffHighway(ctx: SystemContext, robot: Robot): boolean {
	return onParkingSpot(ctx, robot);
}

/** The nearest parking spot nobody holds, is heading for or has claimed; null if all are taken. */
export function freeSpot(ctx: SystemContext, from: Cell, avoid: (c: Cell) => boolean = () => false): Cell | null {
	return freeSpots(ctx, from, avoid)[0] ?? null;
}

/** Every parking spot nobody holds, is heading for or has claimed, nearest first (ties in row-major order). */
export function freeSpots(ctx: SystemContext, from: Cell, avoid: (c: Cell) => boolean = () => false): Cell[] {
	const { world } = ctx.state;
	const taken = (c: Cell) =>
		Object.values(world.task.rows).some((t) => t.spot !== null && at(t.spot, c)) ||
		Object.values(world.robot.rows).some((r) => at(r.plan ? r.plan.goal : r.cell, c));
	return parkingSpots(ctx.layout)
		.filter((spot) => !taken(spot) && !avoid(spot))
		.sort((a, b) => manhattan(from, a) - manhattan(from, b));
}
