import { presetLayout } from '@manufact/layouts';
import { createSim, type EventType, type SimEvent } from '@manufact/sim-core';
import { describe, expect, it } from 'vitest';
import { describeEvent, timelineRows } from './timeline';

const ev = (type: string, fields: object, refs: SimEvent['refs'] = []) => ({ seq: 1, tick: 10, type, refs, ...fields }) as SimEvent;

describe('describeEvent', () => {
	// A 20,000-tick run: 2–4 s, so the 5 s default is too tight on a busy CI machine.
	it('describes every event a real run emits', { timeout: 60_000 }, () => {
		const sim = createSim({ seed: 2, layout: presetLayout('small'), settings: { ordersPerHour: 1200 } });
		sim.step(20_000);
		const seen = new Set<EventType>();
		for (const e of sim.events.toJSON()) {
			seen.add(e.type);
			const text = describeEvent(e, e.refs[0] ?? null);
			expect(text, e.type).toMatch(/\S/);
			expect(text, e.type).not.toMatch(/undefined|NaN|\[object/);
		}
		expect(seen.size).toBeGreaterThan(12);
	});

	it('names the other entities, not the subject or tasks', () => {
		const e = ev('PodLifted', {}, [
			{ kind: 'robot', id: 3 },
			{ kind: 'pod', id: 9 },
			{ kind: 'task', id: 4 }
		]);
		expect(describeEvent(e, { kind: 'robot', id: 3 })).toBe('Pod lifted (pod 9)');
		expect(describeEvent(e, { kind: 'pod', id: 9 })).toBe('Pod lifted (robot 3)');
	});

	it('words payloads plainly', () => {
		expect(describeEvent(ev('OrderStatusChanged', { from: 'pending', to: 'allocated' }))).toBe('Order pending → allocated');
		expect(describeEvent(ev('TaskCompleted', { kind: 'fetchPod', picks: 1 }))).toBe('Task done: fetchPod, 1 pick');
		expect(describeEvent(ev('ChargingFinished', { battery: 0.951 }))).toBe('Charged to 95%');
		expect(describeEvent(ev('OrderShipped', { late: true }))).toBe('Shipped, late');
		expect(describeEvent(ev('PackVerified', { ok: false, reason: 'wrong quantity' }))).toBe('Pack scan failed: wrong quantity');
		expect(describeEvent(ev('OrderCreated', { lines: 2, priority: 1 }))).toBe('Order created: 2 lines, express');
	});
});

describe('timelineRows', () => {
	it('adds the time of day', () => {
		const rows = timelineRows([ev('BatteryDepleted', {})], { kind: 'robot', id: 1 }, 100);
		expect(rows).toEqual([{ seq: 1, time: '00:00:01', text: 'Battery ran flat' }]);
	});
});
