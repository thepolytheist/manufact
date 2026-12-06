import { presetLayout } from '@manufact/layouts';
import { describe, expect, it } from 'vitest';
import { createSim, type Sim } from '../index';
import type { Robot } from '../model';
import { runMs } from '../robots/kinematics';
import type { SimSettings } from '../settings';
import { get, rows } from '../store';
import { BATTERY_FAULT_DRAIN, effectiveKin, SLOW_FACTOR } from './robot';

const layout = presetLayout('small');
const sim = (settings: Partial<SimSettings> = {}) => createSim({ layout, seed: 11, settings });

function until(s: Sim, done: () => boolean, limit = 30_000): void {
	for (let i = 0; i < limit; i++) {
		if (done()) return;
		s.step();
	}
	throw new Error('condition not reached');
}

const robot = (s: Sim, id: number) => get(s.state.world.robot, id) as Robot;
const fault = (s: Sim, id = 1) => get(s.state.world.fault, id);

describe('stopping faults', () => {
	it('stop a moving robot only when it next comes to rest', () => {
		const s = sim();
		until(s, () => rows(s.state.world.robot).some((r) => r.plan !== null && r.plan.end > s.state.clock.tick + 20));
		const moving = rows(s.state.world.robot).find((r) => r.plan !== null && r.plan.end > s.state.clock.tick + 20) as Robot;
		const end = moving.plan?.end as number;
		s.enqueue({ type: 'injectFault', fault: 'robotStall', target: { kind: 'robot', id: moving.id } });
		s.step();
		expect(robot(s, moving.id).state).not.toBe('faulted');
		until(s, () => robot(s, moving.id).state === 'faulted');
		expect(s.state.clock.tick).toBeGreaterThanOrEqual(end);
		expect(fault(s)?.cell).toEqual(robot(s, moving.id).cell);
	});

	it("hand a stopped robot's trip to another robot before the repair is done", () => {
		const s = sim();
		const fetching = () =>
			rows(s.state.world.robot).find((r) => {
				const task = r.taskId === null ? undefined : get(s.state.world.task, r.taskId);
				return task?.kind === 'fetchPod' && task.phase === 'toPod' && r.podId === null;
			});
		until(s, () => fetching() !== undefined);
		const victim = fetching() as Robot;
		const taskId = victim.taskId as number;
		s.enqueue({ type: 'injectFault', fault: 'localizationLoss', target: { kind: 'robot', id: victim.id } });
		until(s, () => fault(s)?.phase === 'detected');
		expect(robot(s, victim.id).taskId).toBeNull();
		expect(s.events.ofType('TaskReleased').some((e) => e.reason === 'robot fault')).toBe(true);
		until(s, () => {
			const task = get(s.state.world.task, taskId);
			return task === undefined || (task.robotId !== null && task.robotId !== victim.id);
		});
		expect(fault(s)?.phase).not.toBe('resolved');
		until(s, () => fault(s)?.phase === 'resolved');
		expect(robot(s, victim.id).state).not.toBe('faulted');
	});

	it('take hold on a robot whose battery ran flat in the middle of a lift', () => {
		const s = sim();
		const lifting = () => rows(s.state.world.robot).find((r) => r.state === 'lifting' && (r.busyUntil ?? 0) > s.state.clock.tick + 3);
		until(s, () => lifting() !== undefined);
		const victim = lifting() as Robot;
		s.enqueue({ type: 'injectFault', fault: 'robotStall', target: { kind: 'robot', id: victim.id } });
		// The battery gives out before the lift ends.
		robot(s, victim.id).battery = 1e-9;
		s.step();
		expect(robot(s, victim.id).state).toBe('faulted');
		expect(robot(s, victim.id).busyUntil).not.toBeNull();
		until(s, () => fault(s)?.phase === 'resolved');
		expect(fault(s)?.cancelled).toBe(false);
		until(s, () => robot(s, victim.id).busyUntil === null && robot(s, victim.id).state !== 'faulted');
		expect(robot(s, victim.id).battery).toBeGreaterThan(0.5);
	});

	it('a robot carrying a pod keeps its trip and finishes it after the repair', () => {
		const s = sim();
		const carrying = () => rows(s.state.world.robot).find((r) => r.podId !== null && r.plan !== null);
		until(s, () => carrying() !== undefined);
		const victim = carrying() as Robot;
		const taskId = victim.taskId as number;
		s.enqueue({ type: 'injectFault', fault: 'robotStall', target: { kind: 'robot', id: victim.id } });
		until(s, () => fault(s)?.phase === 'detected');
		expect(robot(s, victim.id).taskId).toBe(taskId);
		until(s, () => fault(s)?.phase === 'resolved');
		until(s, () => get(s.state.world.task, taskId) === undefined);
		expect(s.events.ofType('TaskCompleted').some((e) => e.refs.some((r) => r.kind === 'task' && r.id === taskId))).toBe(true);
	});
});

describe('degraded faults', () => {
	it('slow a robot to 40 % of its top speed until it is repaired', () => {
		const s = sim({ ordersPerHour: 0 });
		const r = robot(s, 1);
		s.enqueue({ type: 'injectFault', fault: 'slowRobot', target: { kind: 'robot', id: 1 } });
		s.step();
		const slow = effectiveKin(s.state, r);
		expect(slow.maxSpeed).toBeCloseTo(r.kin.maxSpeed * SLOW_FACTOR);
		// A long run is close to 2.5× as long; acceleration makes it a little less.
		const ratio = runMs(50, slow) / runMs(50, r.kin);
		expect(ratio).toBeGreaterThan(2.2);
		expect(ratio).toBeLessThanOrEqual(1 / SLOW_FACTOR);
		until(s, () => fault(s)?.phase === 'resolved');
		expect(effectiveKin(s.state, r)).toBe(r.kin);
	});

	it('drain a faulty battery faster, and leave it full after the repair', () => {
		const s = sim({ ordersPerHour: 0, faultDetectMs: 600_000 });
		s.step(200);
		// Two robots parked off the chargers, so both only drain.
		const docked = new Set(rows(s.state.world.charger).map((c) => c.robotId));
		const [a, b] = rows(s.state.world.robot).filter((r) => !docked.has(r.id) && r.plan === null && r.taskId === null) as [Robot, Robot];
		const before = [a.battery, b.battery];
		s.enqueue({ type: 'injectFault', fault: 'batteryFault', target: { kind: 'robot', id: a.id } });
		s.step(1_000);
		const usedA = (before[0] as number) - a.battery;
		const usedB = (before[1] as number) - b.battery;
		expect(usedB).toBeGreaterThan(0);
		expect(usedA / usedB).toBeCloseTo(BATTERY_FAULT_DRAIN, 0);
		s.enqueue({ type: 'updateSettings', settings: { faultDetectMs: 0 } });
		until(s, () => fault(s)?.phase === 'resolved');
		// Swapped: full, less a tick or two of idle drain.
		expect(a.battery).toBeCloseTo(1, 4);
		expect(a.state).not.toBe('faulted');
	});

	it('rescue a robot whose battery ran flat', () => {
		const s = sim({ ordersPerHour: 0 });
		const r = robot(s, 3);
		s.step(50);
		r.battery = 1e-6;
		until(s, () => s.events.ofType('BatteryDepleted').length > 0);
		expect(r.state).toBe('faulted');
		until(s, () => fault(s)?.phase === 'detected');
		expect(fault(s)).toMatchObject({ type: 'batteryFault', source: 'system', target: { kind: 'robot', id: 3 } });
		until(s, () => fault(s)?.phase === 'resolved');
		expect(r.battery).toBeCloseTo(1, 4);
		expect(r.state).not.toBe('faulted');
		expect(r.faultId).toBeNull();
	});
});
