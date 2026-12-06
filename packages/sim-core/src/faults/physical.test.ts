import { generateToteG2P, presetLayout } from '@manufact/layouts';
import { describe, expect, it } from 'vitest';
import { createSim, type Sim } from '../index';
import type { Robot } from '../model';
import { occupancy } from '../nav/plan';
import { Reservations } from '../nav/reservations';
import { get, rows } from '../store';
import { at } from '../systems/context';
import { DROPPED_POD, wallOff } from '../systems/planning';
import { blockedCells } from './physical';

const layout = presetLayout('small');

function until(s: Sim, done: () => boolean, limit = 40_000): void {
	for (let i = 0; i < limit; i++) {
		if (done()) return;
		s.step();
	}
	throw new Error('condition not reached');
}

const fault = (s: Sim, id = 1) => get(s.state.world.fault, id);

describe('dropped pod', () => {
	it('blocks its cell for new plans until a technician puts it home, then its trip completes', () => {
		const s = createSim({ layout, seed: 5 });
		const driving = () =>
			rows(s.state.world.robot).find((r) => r.podId !== null && r.plan !== null && r.plan.end > s.state.clock.tick + 10);
		until(s, () => driving() !== undefined);
		const carrier = driving() as Robot;
		const podId = carrier.podId as number;
		const taskId = carrier.taskId as number;
		// Plans made before the drop; any other plan is made after it.
		const before = new Set(rows(s.state.world.robot).flatMap((r) => (r.plan ? [r.plan] : [])));
		s.enqueue({ type: 'injectFault', fault: 'droppedPod', target: { kind: 'pod', id: podId } });
		s.step();
		const crossesAfterDrop = () =>
			rows(s.state.world.robot).some(
				(r) => r.plan !== null && !before.has(r.plan) && occupancy(r.plan).some((o) => at(o.cell, cell as { x: number; z: number }))
			);

		const pod = get(s.state.world.pod, podId);
		const cell = fault(s)?.cell;
		expect(cell).not.toBeNull();
		expect(pod?.carriedBy).toBeNull();
		expect(pod?.cell).toEqual(cell);
		expect(carrier.podId).toBeNull();
		expect(fault(s)?.phase).toBe('detected');
		expect(get(s.state.world.task, taskId)?.status).toBe('open');

		// Plans made before the drop may still cross the cell; none made after it may.
		const lastCrossing = Math.max(
			s.state.clock.tick,
			...rows(s.state.world.robot).flatMap((r) =>
				r.plan
					? occupancy(r.plan)
							.filter((o) => at(o.cell, cell as { x: number; z: number }))
							.map((o) => o.to ?? Infinity)
					: []
			)
		);
		expect(Number.isFinite(lastCrossing)).toBe(true);
		expect(crossesAfterDrop()).toBe(false);
		while (fault(s)?.phase !== 'resolved') {
			s.step();
			expect(crossesAfterDrop()).toBe(false);
			if (s.state.clock.tick > lastCrossing) {
				for (const r of rows(s.state.world.robot)) expect(at(r.cell, cell as { x: number; z: number })).toBe(false);
			}
			// Nobody is sent for a pod on the floor.
			expect(get(s.state.world.task, taskId)?.robotId ?? null).toBeNull();
		}
		expect(pod?.cell).toEqual(pod?.home);
		until(s, () => get(s.state.world.task, taskId) === undefined);
		expect(s.events.ofType('TaskCompleted').some((e) => e.refs.some((r) => r.kind === 'task' && r.id === taskId))).toBe(true);
	});

	it('is never crossed by a plan made after it fell', () => {
		for (const seed of [1, 2]) {
			const s = createSim({ layout, seed, settings: { ordersPerHour: 900, podDropsPerHour: 120 } });
			for (let i = 0; i < 6_000; i++) {
				const before = new Set(rows(s.state.world.robot).flatMap((r) => (r.plan ? [r.plan] : [])));
				s.step();
				const down = blockedCells(s.state);
				for (const r of rows(s.state.world.robot)) {
					if (r.plan === null || before.has(r.plan)) continue;
					for (const o of occupancy(r.plan))
						expect(
							down.some((c) => at(c, o.cell)),
							`robot ${r.id} plans over a fallen pod at tick ${s.state.clock.tick}`
						).toBe(false);
				}
			}
			expect(s.events.ofType('FaultInjected').length).toBeGreaterThan(0);
		}
	}, 60_000);

	it('walls its cell off from the drop, even in a gap before a crossing planned earlier', () => {
		const res = new Reservations(layout);
		const cell = { x: 3, z: 1 };
		// Another robot planned before the drop to cross the cell from tick 150 to 160.
		res.add(cell, { from: 150, to: 160, robotId: 2 });
		wallOff(res, [cell], 100);
		expect(res.safeInterval(cell, 110, 1)).toBeNull();
		expect(res.conflict(cell, 105, 108, 1)?.robotId).toBe(DROPPED_POD);
	});

	it('is refused for a pod that is not being driven', () => {
		const s = createSim({ layout, seed: 5 });
		s.enqueue({ type: 'injectFault', fault: 'droppedPod', target: { kind: 'pod', id: 1 } });
		expect(() => s.step()).toThrow(/not on a robot/);
	});
});

describe('station down', () => {
	it('moves only what fits on the other put walls; the rest waits, and no trip serves another station', () => {
		const slots = 3;
		const s = createSim({ layout, seed: 9, settings: { ordersPerHour: 900, slotsPerStation: slots } });
		const isOpen = (o: { status: string }) => o.status === 'allocated' || o.status === 'picking';
		const openAt = (id: number) => rows(s.state.world.order).filter((o) => o.stationId === id && isOpen(o));
		until(s, () => openAt(1).length === slots && openAt(2).length === slots);
		const waiting = openAt(1).map((o) => o.id);
		s.enqueue({ type: 'injectFault', fault: 'stationDown', target: { kind: 'station', id: 1 } });
		const check = () => {
			for (const id of [1, 2]) expect(openAt(id).length).toBeLessThanOrEqual(slots);
			for (const task of rows(s.state.world.task)) {
				if (task.kind !== 'fetchPod') continue;
				for (const p of task.picks) if (!p.done) expect(get(s.state.world.order, p.orderId)?.stationId).toBe(task.stationId);
			}
		};
		s.step();
		// The other wall was full: nothing moved.
		expect(s.events.ofType('OrderRerouted')).toHaveLength(0);
		for (const id of waiting) expect(get(s.state.world.order, id)?.stationId).toBe(1);
		until(s, () => {
			check();
			return fault(s)?.phase === 'resolved' && waiting.every((id) => get(s.state.world.order, id)?.status === 'shipped');
		});
	}, 60_000);

	it('splits a shared trip when only one of its orders fits on the other put wall', () => {
		const s = createSim({ layout, seed: 9, settings: { ordersPerHour: 900, slotsPerStation: 4 } });
		const isOpen = (o: { status: string }) => o.status === 'allocated' || o.status === 'picking';
		const openAt = (id: number) => rows(s.state.world.order).filter((o) => o.stationId === id && isOpen(o));
		// A trip to station 1 whose undone picks serve its oldest open order and one other.
		const shared = () => {
			const oldest = openAt(1)[0];
			if (!oldest) return undefined;
			return rows(s.state.world.task).find((t) => {
				if (t.kind !== 'fetchPod' || t.stationId !== 1 || t.phase === 'atStation') return false;
				const orders = new Set(t.picks.filter((p) => !p.done).map((p) => p.orderId));
				return orders.size === 2 && orders.has(oldest.id);
			});
		};
		until(s, () => shared() !== undefined);
		const task = shared() as NonNullable<ReturnType<typeof shared>>;
		const lead = openAt(1)[0]?.id as number;
		const other = task.picks.find((p) => !p.done && p.orderId !== lead)?.orderId as number;
		// Leave exactly one free slot on station 2's put wall.
		s.enqueue({ type: 'updateSettings', settings: { slotsPerStation: openAt(2).length + 1 } });
		s.enqueue({ type: 'injectFault', fault: 'stationDown', target: { kind: 'station', id: 1 } });
		s.step();

		expect(s.events.ofType('OrderRerouted')).toHaveLength(1);
		expect(get(s.state.world.order, lead)?.stationId).toBe(2);
		expect(get(s.state.world.order, other)?.stationId).toBe(1);
		expect(task.stationId).toBe(2);
		const left = task.picks.filter((p) => !p.done);
		expect(left.length).toBeGreaterThan(0);
		expect(left.every((p) => p.orderId === lead)).toBe(true);
		// The other order's picks are off the trip and waiting to be booked again.
		const otherOrder = get(s.state.world.order, other);
		const unbooked = otherOrder?.lines.flatMap((l) => l.allocs).filter((a) => !a.scheduled) ?? [];
		expect(unbooked.length).toBeGreaterThan(0);

		until(s, () => [lead, other].every((id) => get(s.state.world.order, id)?.status === 'shipped'));
		expect(fault(s)?.phase).toBe('resolved');
	}, 60_000);

	it('moves its orders and trips to another station; none are released to it until repaired', () => {
		// Room on the other station's put wall for everything that moves.
		const s = createSim({ layout, seed: 9, settings: { ordersPerHour: 600, slotsPerStation: 20 } });
		const openAt = (id: number) =>
			rows(s.state.world.order).filter((o) => o.stationId === id && (o.status === 'allocated' || o.status === 'picking'));
		until(s, () => openAt(1).length >= 2 && rows(s.state.world.task).some((t) => t.stationId === 1 && t.phase === 'atStation'));
		const moved = openAt(1).map((o) => o.id);
		s.enqueue({ type: 'injectFault', fault: 'stationDown', target: { kind: 'station', id: 1 } });
		s.step();
		expect(openAt(1)).toEqual([]);
		for (const id of moved) expect(get(s.state.world.order, id)?.stationId).toBe(2);
		expect(rows(s.state.world.task).filter((t) => t.stationId === 1)).toEqual([]);
		expect(s.events.ofType('OrderRerouted')).toHaveLength(moved.length);

		for (;;) {
			s.step();
			// The tick the repair finishes, the station takes orders again.
			if (fault(s)?.phase === 'resolved') break;
			expect(openAt(1)).toEqual([]);
		}
		until(s, () => moved.every((id) => get(s.state.world.order, id)?.status === 'shipped'));
		until(s, () => openAt(1).length > 0);
	}, 60_000);

	it('with no other station, holds orders and pods until the repair', () => {
		const one = generateToteG2P({ width: 16, depth: 14, cellSize: 1.2, podDensity: 0.7, stations: 1, chargers: 4 });
		const s = createSim({ layout: one, seed: 3, settings: { robots: 6, skus: 100, ordersPerHour: 300 } });
		until(s, () => s.events.ofType('ItemPicked').length > 0);
		s.enqueue({ type: 'injectFault', fault: 'stationDown', target: { kind: 'station', id: 1 } });
		s.step();
		const picked = s.events.ofType('ItemPicked').length;
		const shippedBefore = s.events.ofType('OrderShipped').length;
		until(s, () => fault(s)?.phase === 'resolved');
		expect(s.events.ofType('ItemPicked').length).toBe(picked);
		expect(s.events.ofType('OrderRerouted')).toEqual([]);
		until(s, () => s.events.ofType('ItemPicked').length > picked);
		until(s, () => s.events.ofType('OrderShipped').length > shippedBefore + 2);
	});
});
