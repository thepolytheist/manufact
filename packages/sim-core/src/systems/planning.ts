/**
 * Path planning for robots at rest that need to go somewhere. Robots plan one at a time, in ID
 * order, against a reservation table rebuilt from everyone's current plans; each new plan is added
 * before the next robot plans. A robot that can't find a path waits and tries again.
 */
import { type Cell, zoneAt } from '@manufact/layouts';
import { blockedCells } from '../faults/physical';
import { effectiveKin } from '../faults/robot';
import { Reservations } from '../nav/reservations';
import { goalsFor } from '../tasks/progress';
import { type SystemContext, taskOf } from './context';

/** Ticks to wait after a failed plan before trying again; the wait grows the longer a robot is stuck, up to MAX_RETRY_TICKS. */
export const RETRY_TICKS = 10;
export const MAX_RETRY_TICKS = 50;
/** The holder recorded for a dropped pod's cell in the reservation table: no robot has this id. */
export const DROPPED_POD = -1;

/**
 * Walls off cells where a pod lies on the floor, from `now` on. Plans made before the drop aren't
 * replanned, so robots already on their way through finish (the table allows their holds to
 * overlap the wall), and no new plan can enter or stop on the cell. A robot resting there already
 * covers it.
 */
export function wallOff(reservations: Reservations, cells: readonly Cell[], now: number): void {
	for (const cell of cells) {
		if (reservations.at(cell).some((h) => h.to === null)) continue;
		reservations.add(cell, { from: now, to: null, robotId: DROPPED_POD });
	}
}

export function planPaths(ctx: SystemContext): void {
	const { world, clock } = ctx.state;
	const robots = Object.values(world.robot.rows);
	const needs = robots.flatMap((robot) => {
		if (robot.plan !== null || robot.busyUntil !== null || robot.state === 'faulted' || robot.retryAt > ctx.now) return [];
		const task = taskOf(ctx, robot);
		const want = task && goalsFor(ctx, robot, task);
		return want ? [{ robot, ...want }] : [];
	});
	if (needs.length === 0) return;

	const reservations = Reservations.fromRobots(ctx.layout, robots, (r) => r.plan, ctx.now);
	wallOff(reservations, blockedCells(ctx.state), ctx.now);
	for (const { robot, goals, mode } of needs) {
		reservations.removeRobot(robot.id);
		const plan = ctx.planner.plan(
			{ robotId: robot.id, from: robot.cell, heading: robot.heading, now: ctx.now, goals, mode, kin: effectiveKin(ctx.state, robot) },
			{ layout: ctx.layout, reservations, tickMs: clock.tickMs, stats: ctx.state.metrics.planning?.planner }
		);
		if (plan && plan.segments.length > 0) {
			robot.plan = plan;
			robot.stuckSince = null;
			robot.state = 'moving';
			reservations.addRobot(robot, plan, ctx.now);
		} else {
			reservations.addRobot(robot, null, ctx.now);
			robot.stuckSince ??= ctx.now;
			// In a station queue the cell ahead frees up often, so keep trying; elsewhere back off.
			const queued = zoneAt(ctx.layout, robot.cell) === 'queue';
			const backoff = Math.floor((ctx.now - robot.stuckSince) / 2);
			robot.retryAt = ctx.now + (queued ? RETRY_TICKS : Math.max(RETRY_TICKS, Math.min(MAX_RETRY_TICKS, backoff)));
			robot.state = 'waiting';
		}
	}
}
