/**
 * Deadlock detection and recovery. Plans never collide, but a robot can still fail to find a
 * path for a long time: someone rests on the only way to its goal, or robots wait on each other
 * in a cycle. After STUCK_TICKS of failed plans:
 * - an idle or parked robot in the way (on the route the stuck robot would take if it were alone)
 *   is sent to a parking spot off that route (`RobotYielded`);
 * - if stuck robots wait on each other in a cycle (`DeadlockDetected`), the highest-ID one not
 *   carrying a pod gives up its task and yields.
 * A robot that has been helped waits another STUCK_TICKS before anything more is done for it.
 */
import type { Cell } from '@manufact/layouts';
import type { Robot } from '../model';
import { route } from '../nav/graph';
import { freeSpot, goalsFor } from '../tasks/progress';
import { assignNew, at, emit, releaseTask, robotRef, type SystemContext, taskOf } from './context';

/** Failed-plan time, in ticks, before a robot counts as stuck: 30 s at the default tick. */
export const STUCK_TICKS = 300;

export function resolveDeadlocks(ctx: SystemContext): void {
	const { world } = ctx.state;
	const robots = Object.values(world.robot.rows);
	const stuck = robots.filter(
		(r) => r.stuckSince !== null && r.plan === null && r.state !== 'faulted' && ctx.now - r.stuckSince >= STUCK_TICKS
	);
	if (stuck.length === 0) return;

	const resting = (c: Cell, except: number) => robots.find((r) => r.id !== except && r.plan === null && at(r.cell, c));
	const paths = new Map<number, Cell[]>();
	const waitsFor = new Map<number, Robot[]>();
	for (const robot of stuck) {
		if (ctx.now - (robot.stuckSince as number) === STUCK_TICKS) {
			emit(ctx, 'RobotStuck', [robotRef(robot)], { sinceTick: robot.stuckSince as number });
		}
		const task = taskOf(ctx, robot);
		const want = task && goalsFor(ctx, robot, task);
		const path = want && route(ctx.layout, robot.cell, want.goals[0] as Cell, want.mode);
		if (!path) continue;
		paths.set(robot.id, path);
		const blockers = path.slice(1).flatMap((c) => resting(c, robot.id) ?? []);
		waitsFor.set(robot.id, blockers);
	}

	const isStuck = (r: Robot) => stuck.includes(r);
	const avoidAll = (c: Cell) => [...paths.values()].some((p) => p.some((q) => at(q, c)));
	for (const robot of stuck) {
		let helped = false;
		for (const blocker of waitsFor.get(robot.id) ?? []) {
			const task = taskOf(ctx, blocker);
			const movable = blocker.busyUntil === null && blocker.podId === null && !isStuck(blocker) && (task === null || task.kind === 'park');
			if (!movable || !yieldRobot(ctx, blocker, robot.id, avoidAll)) continue;
			helped = true;
		}
		if (helped) robot.stuckSince = ctx.now;
	}

	// Cycles among stuck robots: follow wait-for edges from each stuck robot.
	const seen = new Set<number>();
	for (const start of stuck) {
		if (seen.has(start.id)) continue;
		const chain: Robot[] = [];
		let at_: Robot | undefined = start;
		while (at_ && !chain.includes(at_) && isStuck(at_)) {
			chain.push(at_);
			at_ = (waitsFor.get(at_.id) ?? []).find(isStuck);
		}
		for (const r of chain) seen.add(r.id);
		if (!at_ || !chain.includes(at_)) continue;
		const cycle = chain.slice(chain.indexOf(at_)).sort((a, b) => a.id - b.id);
		emit(ctx, 'DeadlockDetected', cycle.map(robotRef), { robots: cycle.map((r) => r.id) });
		const breaker = [...cycle].reverse().find((r) => r.podId === null && r.busyUntil === null);
		if (breaker) {
			const task = taskOf(ctx, breaker);
			if (task) releaseTask(ctx, breaker, task, 'deadlock');
			yieldRobot(ctx, breaker, (cycle.find((r) => r !== breaker) as Robot).id, avoidAll);
		}
		for (const r of cycle) r.stuckSince = ctx.now;
	}
}

/** Sends `robot` to a free parking spot `avoid` doesn't rule out. Returns false if there is none. */
function yieldRobot(ctx: SystemContext, robot: Robot, forRobot: number, avoid: (c: Cell) => boolean): boolean {
	const spot = freeSpot(ctx, robot.cell, avoid);
	if (!spot) return false;
	const task = taskOf(ctx, robot);
	if (task) delete ctx.state.world.task.rows[task.id];
	robot.taskId = null;
	robot.retryAt = ctx.now;
	robot.stuckSince = null;
	assignNew(ctx, robot, 'yield', { phase: 'toSpot', spot });
	emit(ctx, 'RobotYielded', [robotRef(robot), { kind: 'robot', id: forRobot }], { forRobot });
	return true;
}
