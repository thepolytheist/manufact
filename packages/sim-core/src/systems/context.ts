/** What every system gets: the state, the event log and the tick being run. */
import type { Cell, Layout } from '@manufact/layouts';
import type { EventLog, EventPayloads, EventType } from '../events';
import type { FacilityModule } from '../facility';
import type { SimState } from '../index';
import type { EntityRef, Robot, Task, TaskKind } from '../model';
import type { PathPlanner } from '../nav/planner';
import { insert, remove } from '../store';
import type { TaskAllocator } from '../tasks/allocator';

export interface SystemContext {
	state: SimState;
	events: EventLog;
	/** The kind of warehouse being run: its systems, seeding and metrics. */
	facility: FacilityModule;
	layout: Layout;
	/** The tick being run: systems turn the state at `now` into the state at `now + 1`. */
	now: number;
	planner: PathPlanner;
	allocator: TaskAllocator;
}

/** Emits an event stamped with the tick this one produces. */
export function emit<T extends EventType>(ctx: SystemContext, type: T, refs: EntityRef[], payload: EventPayloads[T]): void {
	ctx.events.emit(ctx.now + 1, type, refs, payload);
}

export const robotRef = (r: Robot): EntityRef => ({ kind: 'robot', id: r.id });
export const taskRef = (t: Task): EntityRef => ({ kind: 'task', id: t.id });

export function taskOf(ctx: SystemContext, robot: Robot): Task | null {
	return robot.taskId === null ? null : (ctx.state.world.task.rows[robot.taskId] ?? null);
}

/** Creates a task already assigned to `robot`. */
export function assignNew(ctx: SystemContext, robot: Robot, kind: TaskKind, init: Partial<Omit<Task, 'id' | 'kind'>>): Task {
	const task = insert(ctx.state.world.task, {
		kind,
		status: 'assigned',
		robotId: robot.id,
		phase: 'toSpot',
		podId: null,
		stationId: null,
		chargerId: null,
		spot: null,
		picks: [],
		pickDue: null,
		graspFails: 0,
		createdTick: ctx.now,
		...init
	});
	robot.taskId = task.id;
	emit(ctx, 'TaskCreated', [taskRef(task), robotRef(robot)], { kind });
	return task;
}

/** Finishes a robot's task: removes it and leaves the robot idle. */
export function completeTask(ctx: SystemContext, robot: Robot, task: Task): void {
	remove(ctx.state.world.task, task.id);
	robot.taskId = null;
	robot.state = 'idle';
	emit(ctx, 'TaskCompleted', [taskRef(task), robotRef(robot)], { kind: task.kind, picks: task.picks.length });
}

/** Drops a robot's task without finishing it: back to the pool if it is real work (a pod trip, a pallet move), gone if not. */
export function releaseTask(ctx: SystemContext, robot: Robot, task: Task, reason: string): void {
	robot.taskId = null;
	emit(ctx, 'TaskReleased', [taskRef(task), robotRef(robot)], { kind: task.kind, reason });
	if (task.kind === 'fetchPod' || task.kind === 'movePallet') {
		task.status = 'open';
		task.robotId = null;
		task.phase = 'toPod';
	} else {
		remove(ctx.state.world.task, task.id);
	}
}

export const at = (a: Cell, b: Cell): boolean => a.x === b.x && a.z === b.z;
