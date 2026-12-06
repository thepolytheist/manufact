import { describe, expect, it } from 'vitest';
import { EventLog, type SimEvent } from './events';
import { createSim } from './index';

const order = { kind: 'order', id: 1 } as const;
const robot = { kind: 'robot', id: 3 } as const;
const pod = { kind: 'pod', id: 9 } as const;

function sampleLog(): EventLog {
	const log = new EventLog();
	log.emit(0, 'OrderCreated', [order], { lines: 2, priority: 0 });
	log.emit(5, 'PodAssigned', [pod, robot], { stationId: 1 });
	log.emit(12, 'RobotArrived', [robot], { x: 4, z: 7 });
	log.emit(20, 'ItemPicked', [order, pod], { skuId: 17, qty: 1 });
	return log;
}

describe('EventLog', () => {
	it('numbers events in order and carries tick and entity references', () => {
		const events = sampleLog().since(0);
		expect(events.map((e) => e.seq)).toEqual([0, 1, 2, 3]);
		expect(events[1]).toEqual({ seq: 1, tick: 5, type: 'PodAssigned', refs: [pod, robot], stationId: 1 });
	});

	it('answers per-entity timeline queries', () => {
		const log = sampleLog();
		expect(log.timeline(robot).map((e) => e.type)).toEqual(['PodAssigned', 'RobotArrived']);
		expect(log.timeline(order).map((e) => e.type)).toEqual(['OrderCreated', 'ItemPicked']);
		expect(log.timeline({ kind: 'robot', id: 99 })).toEqual([]);
		expect(log.timeline(order, 1).map((e) => e.type)).toEqual(['ItemPicked']);
		expect(log.timeline(order, 5).map((e) => e.type)).toEqual(['OrderCreated', 'ItemPicked']);
		expect(log.timeline(order, 0)).toEqual([]);
	});

	it('lists an entity named twice in one event once', () => {
		const log = new EventLog();
		log.emit(0, 'RobotArrived', [robot, robot], { x: 0, z: 0 });
		expect(log.timeline(robot)).toHaveLength(1);
	});

	it('returns events since a position and by type', () => {
		const log = sampleLog();
		expect(log.since(3).map((e) => e.type)).toEqual(['ItemPicked']);
		expect(log.ofType('RobotArrived').map((e) => e.x)).toEqual([4]);
	});

	it('notifies subscribers until they unsubscribe', () => {
		const log = new EventLog();
		const seen: SimEvent[] = [];
		const off = log.subscribe((e) => seen.push(e));
		log.emit(1, 'OrderShipped', [order], { late: false });
		off();
		log.emit(2, 'OrderShipped', [order], { late: false });
		expect(seen.map((e) => e.tick)).toEqual([1]);
	});

	it('stores frozen copies, so callers and readers cannot change the log', () => {
		const log = new EventLog();
		const refs = [{ kind: 'robot' as const, id: 3 }];
		log.emit(0, 'RobotArrived', refs, { x: 1, z: 2 });
		refs[0]!.id = 99;
		expect(log.timeline(robot)).toHaveLength(1);
		expect(log.since(0)[0]?.refs).toEqual([robot]);
		expect(() => {
			(log.since(0)[0] as { tick: number }).tick = 7;
		}).toThrow(TypeError);
	});

	it('notifies every subscriber even if one throws, then reports the errors', () => {
		const seen: number[] = [];
		const log = new EventLog();
		log.subscribe(() => {
			throw new Error('first');
		});
		log.subscribe((e) => seen.push(e.seq));
		expect(() => log.emit(0, 'OrderShipped', [order], { late: false })).toThrow(AggregateError);
		expect(seen).toEqual([0]);
		expect(log.length).toBe(1);

		const reported: unknown[] = [];
		const handled = new EventLog((error) => reported.push(error));
		handled.subscribe(() => {
			throw new Error('second');
		});
		handled.emit(0, 'OrderShipped', [order], { late: false });
		expect(reported).toHaveLength(1);
	});

	it('round-trips through JSON with its index', () => {
		const log = sampleLog();
		const copy = EventLog.fromJSON(JSON.parse(JSON.stringify(log)));
		expect(copy.toJSON()).toEqual(log.toJSON());
		expect(copy.timeline(robot)).toEqual(log.timeline(robot));
		expect(() => EventLog.fromJSON([{ ...log.toJSON()[1]! }])).toThrow();
	});
});

describe('sim events', () => {
	it('starts every run with SimStarted', () => {
		expect(createSim({ seed: 5 }).events.since(0)).toEqual([
			{ seq: 0, tick: 0, type: 'SimStarted', refs: [], seed: 5, engineVersion: expect.any(String) }
		]);
	});
});
