/**
 * Robot faults. Every one takes hold when the robot next comes to rest (no plan, nothing in
 * progress), so a robot never stops in the middle of a move other robots have planned around: the
 * last cell of a plan is already held with no end, so stopping there blocks nobody's existing plan.
 *
 * - Stopping faults (motor stall, localization loss, comms loss) halt the robot at its next rest;
 *   the fleet manager notices `faultDetectMs` later, when its heartbeat goes missing.
 * - Degraded faults (slow robot, battery fault) act at once: the robot plans at 40 % of its top
 *   speed, or drains its battery eight times as fast. They are noticed once `faultDetectMs` has
 *   passed and the robot is at rest, and it is then taken out of service where it stands.
 *
 * Once noticed, a robot carrying no pod hands its task back so another robot can take it; one with
 * a pod keeps it (the pod can't move without it) and carries on after the repair. A battery that
 * runs flat is a battery fault noticed at once.
 */
import type { SimState } from '../index';
import type { Fault, Robot } from '../model';
import { type Kinematics, ticksFor } from '../robots/kinematics';
import { get } from '../store';
import { emit, releaseTask, robotRef, type SystemContext, taskOf } from '../systems/context';
import type { FaultHandler } from './handlers';

/** Top speed of a slow robot, as a share of its normal top speed. */
export const SLOW_FACTOR = 0.4;
/** How many times faster a faulty battery drains. */
export const BATTERY_FAULT_DRAIN = 8;

const robotOf = (state: SimState, f: Fault): Robot | undefined => get(state.world.robot, f.target.id);

/** The fault in effect on `robot`, if any (taken effect and not yet resolved). */
export function robotFault(state: SimState, robot: Robot): Fault | undefined {
	if (robot.faultId === null) return undefined;
	const f = get(state.world.fault, robot.faultId);
	return f && f.phase !== 'scheduled' && f.phase !== 'resolved' ? f : undefined;
}

/** The kinematics `robot` plans with: its own, slowed while it has a slow-robot fault. */
export function effectiveKin(state: SimState, robot: Robot): Kinematics {
	if (robotFault(state, robot)?.type !== 'slowRobot') return robot.kin;
	return { ...robot.kin, maxSpeed: robot.kin.maxSpeed * SLOW_FACTOR };
}

/** The factor on `robot`'s battery drain: higher while it has a battery fault. */
export function drainFactor(state: SimState, robot: Robot): number {
	return robotFault(state, robot)?.type === 'batteryFault' ? BATTERY_FAULT_DRAIN : 1;
}

const atRest = (r: Robot): boolean => r.plan === null && r.busyUntil === null;

/** Stops the robot where it is. */
function halt(robot: Robot): void {
	robot.state = 'faulted';
	robot.retryAt = 0;
	robot.stuckSince = null;
}

/** Back in service after a repair; a flat battery is swapped while the robot is being seen to. */
function restart(robot: Robot): void {
	if (robot.battery <= 0) robot.battery = 1;
	if (robot.state === 'faulted') robot.state = 'idle';
}

function handBack(ctx: SystemContext, robot: Robot): void {
	const task = taskOf(ctx, robot);
	if (task && robot.podId === null) releaseTask(ctx, robot, task, 'robot fault');
}

/** Stall, localization loss, comms loss: stop at the next rest, noticed `faultDetectMs` after that. */
const stopping: FaultHandler = {
	detect(ctx, f) {
		const robot = robotOf(ctx.state, f);
		if (!robot) return true;
		if (f.cell === null) {
			// A robot stopped by a flat battery mid-lift is at rest as far as moving goes: stop it here.
			if (!atRest(robot) && robot.state !== 'faulted') return false;
			// It stops here: this is when the fault takes effect, and where the technician will come.
			halt(robot);
			f.cell = { ...robot.cell };
			f.startTick = ctx.now;
			emit(ctx, 'RobotStopped', [robotRef(robot), { kind: 'fault', id: f.id }], { fault: f.type });
			return false;
		}
		return ctx.now - f.startTick >= ticksFor(ctx.state.settings.faultDetectMs, ctx.state.clock.tickMs);
	},
	onDetected(ctx, f) {
		const robot = robotOf(ctx.state, f);
		if (robot) handBack(ctx, robot);
	},
	recover(ctx, f) {
		const robot = robotOf(ctx.state, f);
		if (robot) restart(robot);
	}
};

/** Slow robot, battery fault: in effect at once, noticed at the first rest after `faultDetectMs`. */
const degraded: FaultHandler = {
	detect(ctx, f) {
		const robot = robotOf(ctx.state, f);
		if (!robot) return true;
		// A flat battery is noticed at once.
		if (robot.state === 'faulted') return true;
		return atRest(robot) && ctx.now - f.startTick >= ticksFor(ctx.state.settings.faultDetectMs, ctx.state.clock.tickMs);
	},
	onDetected(ctx, f) {
		const robot = robotOf(ctx.state, f);
		if (!robot) return;
		halt(robot);
		f.cell = { ...robot.cell };
		handBack(ctx, robot);
	},
	recover(ctx, f) {
		const robot = robotOf(ctx.state, f);
		if (!robot) return;
		if (f.type === 'batteryFault') robot.battery = 1;
		restart(robot);
	}
};

export const ROBOT_HANDLERS = {
	robotStall: stopping,
	localizationLoss: stopping,
	commsLoss: stopping,
	slowRobot: degraded,
	batteryFault: degraded
} as const satisfies Record<string, FaultHandler>;
