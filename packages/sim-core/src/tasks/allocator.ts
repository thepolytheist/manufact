/**
 * Task allocation: which robot does which open task. `TaskAllocator` is the strategy interface;
 * the `allocator` setting picks one from `ALLOCATORS`, or `createSim({ allocator })` swaps in
 * another. Allocators only propose; the sim checks every assignment before applying it.
 */
import type { Robot, Task, World } from '../model';
import { manhattan } from '../nav/graph';

export interface AllocatorView {
	now: number;
	/** Open tasks, oldest first. */
	tasks: readonly Task[];
	/** Robots free to take a task, by ID. */
	robots: readonly Robot[];
	world: World;
}

export interface Assignment {
	taskId: number;
	robotId: number;
}

export interface TaskAllocator {
	readonly name: string;
	assign(view: AllocatorView): Assignment[];
}

/** Where a task's robot has to go first. */
export function taskStart(task: Task, world: World) {
	const pod = task.podId === null ? undefined : world.pod.rows[task.podId];
	return pod?.cell ?? null;
}

/** Oldest task first, each to the nearest free robot (Manhattan distance, then lowest ID). */
export const greedyNearestIdle: TaskAllocator = {
	name: 'greedy',
	assign({ tasks, robots, world }) {
		const free = [...robots];
		const out: Assignment[] = [];
		for (const task of tasks) {
			const start = taskStart(task, world);
			if (!start || free.length === 0) continue;
			let best = 0;
			for (let i = 1; i < free.length; i++) {
				if (manhattan((free[i] as Robot).cell, start) < manhattan((free[best] as Robot).cell, start)) best = i;
			}
			const [robot] = free.splice(best, 1) as [Robot];
			out.push({ taskId: task.id, robotId: robot.id });
		}
		return out;
	}
};

export const ALLOCATORS: Readonly<Record<string, TaskAllocator>> = { greedy: greedyNearestIdle };
