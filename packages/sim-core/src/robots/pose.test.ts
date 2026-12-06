import { describe, expect, it } from 'vitest';
import type { Robot } from '../model';
import type { Plan } from '../nav/plan';
import { robotPose } from './pose';

const KIN = { maxSpeed: 1.5, accel: 1, turnMs: 1500, liftMs: 1500, lowerMs: 1500 };

function robot(over: Partial<Robot> = {}): Robot {
	return {
		id: 1,
		cell: { x: 0, z: 0 },
		heading: 1,
		state: 'idle',
		battery: 1,
		podId: null,
		kin: KIN,
		odometer: 0,
		taskId: null,
		plan: null,
		busyUntil: null,
		retryAt: 0,
		stuckSince: null,
		faultId: null,
		...over
	};
}

/** East two cells, turn right to face south, then south one cell. */
const PLAN: Plan = {
	from: { x: 0, z: 0 },
	heading: 1,
	start: 5,
	segments: [
		{
			kind: 'run',
			heading: 1,
			cells: [
				{ x: 1, z: 0 },
				{ x: 2, z: 0 }
			],
			times: [10, 14, 18]
		},
		{ kind: 'turn', heading: 2, start: 18, end: 21 },
		{ kind: 'run', heading: 2, cells: [{ x: 2, z: 1 }], times: [21, 25] }
	],
	goal: { x: 2, z: 1 },
	end: 25
};

const at = (tick: number) => robotPose(robot({ plan: PLAN }), tick, 100);

describe('robotPose', () => {
	it('is the robot cell and heading without a plan', () => {
		expect(robotPose(robot({ cell: { x: 3, z: 4 }, heading: 2 }), 7.5, 100)).toEqual({ x: 3, z: 4, heading: 2, lift: 0 });
	});

	it('rests on the start cell until the first run sets off', () => {
		expect(at(5)).toMatchObject({ x: 0, z: 0, heading: 1 });
		expect(at(9.9)).toMatchObject({ x: 0, z: 0, heading: 1 });
	});

	it('is on a cell centre at each run time', () => {
		expect(at(10)).toMatchObject({ x: 0, z: 0 });
		expect(at(14)).toMatchObject({ x: 1, z: 0 });
		expect(at(18)).toMatchObject({ x: 2, z: 0 });
		expect(at(25)).toMatchObject({ x: 2, z: 1, heading: 2 });
		expect(at(40)).toMatchObject({ x: 2, z: 1, heading: 2 });
	});

	it('lies between centres during a run', () => {
		expect(at(12)).toMatchObject({ x: 0.5, z: 0 });
		expect(at(15)).toMatchObject({ x: 1.25, z: 0 });
		expect(at(23)).toMatchObject({ x: 2, z: 0.5 });
	});

	it('turns smoothly and ends a turn on its heading', () => {
		expect(at(19.5).heading).toBeCloseTo(1.5);
		expect(at(21).heading).toBe(2);
		expect(at(20)).toMatchObject({ x: 2, z: 0 });
	});

	it('turns the short way across north', () => {
		const plan: Plan = { ...PLAN, heading: 0, segments: [{ kind: 'turn', heading: 3, start: 0, end: 10 }], end: 10 };
		expect(robotPose(robot({ plan, heading: 0 }), 5, 100).heading).toBeCloseTo(3.5);
	});

	it('raises and lowers a pod over the lift time', () => {
		// 1500 ms at 100 ms a tick is 15 ticks, started at tick 10.
		const lifting = robot({ state: 'lifting', busyUntil: 25 });
		expect(robotPose(lifting, 10, 100).lift).toBe(0);
		expect(robotPose(lifting, 17.5, 100).lift).toBeCloseTo(0.5);
		expect(robotPose(lifting, 25, 100).lift).toBe(1);
		const lowering = robot({ state: 'lowering', busyUntil: 25, podId: 4 });
		expect(robotPose(lowering, 10, 100).lift).toBe(1);
		expect(robotPose(lowering, 22, 100).lift).toBeCloseTo(0.2);
		expect(robotPose(robot({ podId: 4 }), 0, 100).lift).toBe(1);
	});
});
