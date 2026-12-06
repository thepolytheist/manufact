/**
 * Motion: robots follow their plans to the next tick. Moving drains the battery per metre;
 * standing still (waiting, turning or idle) drains it slowly. A robot at rest with an empty
 * battery is faulted, hands back any task it isn't carrying a pod for, and gets a battery fault so
 * a technician comes. A battery fault drains faster (see faults/robot.ts).
 */

import { addFault } from '../faults';
import { drainFactor } from '../faults/robot';
import { manhattan } from '../nav/graph';
import { poseAt } from '../nav/plan';
import { idleDrain } from '../robots/kinematics';
import { emit, releaseTask, robotRef, type SystemContext, taskOf } from './context';

export function move(ctx: SystemContext): void {
	const { world, settings, clock } = ctx.state;
	const next = ctx.now + 1;
	const docked = new Set(Object.values(world.charger.rows).map((c) => c.robotId));
	for (const robot of Object.values(world.robot.rows)) {
		const plan = robot.plan;
		if (plan) {
			const pose = poseAt(plan, next);
			const metres = manhattan(pose.cell, robot.cell) * ctx.layout.cellSize;
			if (metres > 0) {
				robot.odometer += metres;
				robot.battery -= metres * settings.drainPerMeter * drainFactor(ctx.state, robot);
				robot.cell = pose.cell;
				const pod = robot.podId === null ? undefined : world.pod.rows[robot.podId];
				if (pod) pod.cell = { ...pose.cell };
			}
			// Waiting for a cell to free up, or turning in place, still costs the idle drain. The tick a
			// run arrives on already paid per metre.
			if (metres === 0 && !pose.moving && !docked.has(robot.id))
				robot.battery -= idleDrain(clock.tickMs, settings) * drainFactor(ctx.state, robot);
			robot.heading = pose.heading;
			robot.state = pose.turning ? 'turning' : 'moving';
			if (next >= plan.end) {
				robot.plan = null;
				robot.state = 'idle';
				emit(ctx, 'RobotArrived', [robotRef(robot)], { x: robot.cell.x, z: robot.cell.z });
			}
		} else if (!docked.has(robot.id) && robot.state !== 'faulted') {
			robot.battery -= idleDrain(clock.tickMs, settings) * drainFactor(ctx.state, robot);
		}
		if (robot.battery <= 0) {
			robot.battery = 0;
			if (robot.plan === null && robot.state !== 'faulted') {
				robot.state = 'faulted';
				emit(ctx, 'BatteryDepleted', [robotRef(robot)], {});
				// Hand back what it can't finish, so its charger or pod isn't held forever. A robot
				// with a pod on board keeps its task: the pod stays with it until a technician comes.
				const task = taskOf(ctx, robot);
				if (task && robot.podId === null) releaseTask(ctx, robot, task, 'battery depleted');
				// A flat battery is a battery fault, noticed at once; a robot already under repair gets a new battery with it.
				if (robot.faultId === null) addFault(ctx.state, 'batteryFault', robotRef(robot), next, 'system');
			}
		}
	}
}
