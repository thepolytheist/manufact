/**
 * Allocation: hands open tasks to free robots through the configured `TaskAllocator`, then sends
 * robots with nothing to do to a parking spot.
 */
import { podDown } from '../faults/physical';
import type { Robot } from '../model';
import { freeSpot, onParkingSpot } from '../tasks/progress';
import { assignNew, emit, robotRef, type SystemContext, taskOf, taskRef } from './context';

export function allocate(ctx: SystemContext): void {
	const { world, settings } = ctx.state;
	const robots = Object.values(world.robot.rows);
	const docked = new Set(Object.values(world.charger.rows).map((c) => c.robotId));
	const atRest = (r: Robot) => r.plan === null && r.busyUntil === null && r.state !== 'faulted';
	const available = robots.filter((r) => {
		if (!atRest(r) || docked.has(r.id) || r.battery < settings.chargeThreshold) return false;
		const task = taskOf(ctx, r);
		return task === null || task.kind === 'park';
	});
	// A trip whose pod lies on the floor waits for a technician to put it back.
	const open = Object.values(world.task.rows).filter((t) => t.status === 'open' && (t.podId === null || !podDown(world, t.podId)));

	if (open.length > 0 && available.length > 0) {
		const used = new Set<number>();
		for (const { taskId, robotId } of ctx.allocator.assign({ now: ctx.now, tasks: open, robots: available, world })) {
			// Allocators only propose: apply an assignment only if it still makes sense.
			const task = world.task.rows[taskId];
			const robot = available.find((r) => r.id === robotId);
			if (task?.status !== 'open' || !robot || used.has(robotId)) continue;
			used.add(robotId);
			const parked = taskOf(ctx, robot);
			if (parked) delete world.task.rows[parked.id];
			task.status = 'assigned';
			task.robotId = robot.id;
			robot.taskId = task.id;
			emit(ctx, 'TaskAssigned', [taskRef(task), robotRef(robot)], { kind: task.kind });
		}
	}

	// Idle robots off a parking spot go and park.
	for (const robot of robots) {
		if (!atRest(robot) || robot.taskId !== null || docked.has(robot.id) || onParkingSpot(ctx, robot)) continue;
		const spot = freeSpot(ctx, robot.cell);
		if (spot) assignNew(ctx, robot, 'park', { phase: 'toSpot', spot });
	}
}
