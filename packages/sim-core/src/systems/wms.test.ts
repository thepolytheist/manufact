import { presetLayout } from '@manufact/layouts';
import { describe, expect, it } from 'vitest';
import { createSim, insert, type Order, rows, type Sim } from '../index';

const layout = presetLayout('small');

function addOrder(sim: Sim, lines: { skuId: number; qty: number }[], priority = 0): Order {
	return insert(sim.state.world.order, {
		status: 'pending',
		priority,
		createdTick: sim.state.clock.tick,
		cutoffTick: null,
		lines: lines.map((l) => ({ ...l, picked: 0, allocs: [] })),
		stationId: null,
		toteId: null,
		releasedTick: null,
		shippedTick: null,
		repicks: 0
	});
}

/** A SKU stocked in exactly one bin, and that bin's record. */
function singleBinSku(sim: Sim) {
	const records = rows(sim.state.world.inventory);
	const sku = records.at(-1)?.skuId as number;
	const mine = records.filter((r) => r.skuId === sku);
	expect(mine).toHaveLength(1);
	return { sku, record: mine[0]! };
}

describe('WMS', () => {
	it('moves an order from pending to allocated to picking', () => {
		const sim = createSim({ seed: 3, layout, settings: { ordersPerHour: 0 } });
		const order = addOrder(sim, [{ skuId: 1, qty: 1 }]);
		sim.step();
		expect(order.status).toBe('allocated');
		expect(order.toteId).not.toBeNull();
		for (let i = 0; i < 100 && (order.status === 'allocated' || order.status === 'picking'); i++) sim.step(100);
		const changes = sim.events
			.ofType('OrderStatusChanged')
			.filter((e) => e.refs[0]?.id === order.id)
			.map((e) => `${e.from}>${e.to}`);
		expect(changes.slice(0, 2)).toEqual(['pending>allocated', 'allocated>picking']);
		expect(sim.events.ofType('ItemPicked').some((e) => e.refs[0]?.id === order.id)).toBe(true);
	});

	it('serves two orders at the same station with one pod visit', () => {
		const sim = createSim({ seed: 3, layout, settings: { ordersPerHour: 0 } });
		const { sku, record } = singleBinSku(sim);
		const first = addOrder(sim, [{ skuId: sku, qty: 1 }]);
		sim.step();
		const second = addOrder(sim, [{ skuId: sku, qty: 1 }]);
		sim.step();
		expect(second.stationId).toBe(first.stationId);
		const trips = rows(sim.state.world.task).filter((t) => t.kind === 'fetchPod');
		expect(trips).toHaveLength(1);
		expect(trips[0]?.podId).toBe(record.podId);
		expect(trips[0]?.picks.map((p) => p.orderId)).toEqual([first.id, second.id]);
		expect(record.reserved).toBe(2);
	});

	it('batches orders released in the same tick onto one pod visit', () => {
		const sim = createSim({ seed: 3, layout, settings: { ordersPerHour: 0 } });
		const { sku, record } = singleBinSku(sim);
		const first = addOrder(sim, [{ skuId: sku, qty: 1 }]);
		const second = addOrder(sim, [{ skuId: sku, qty: 1 }]);
		sim.step();
		expect(first.stationId).not.toBeNull();
		expect(second.stationId).toBe(first.stationId);
		const trips = rows(sim.state.world.task).filter((t) => t.kind === 'fetchPod');
		expect(trips).toHaveLength(1);
		expect(trips[0]?.podId).toBe(record.podId);
		expect(trips[0]?.picks.map((p) => p.orderId)).toEqual([first.id, second.id]);
	});

	it('sends a shared pod to the station of its most urgent orders, whatever their ids', () => {
		const sim = createSim({ seed: 3, layout, settings: { ordersPerHour: 0, slotsPerStation: 2 } });
		const { sku, record } = singleBinSku(sim);
		expect(record.qty).toBeGreaterThanOrEqual(3);
		const low = addOrder(sim, [{ skuId: sku, qty: 1 }]);
		const urgent = [addOrder(sim, [{ skuId: sku, qty: 1 }], 1), addOrder(sim, [{ skuId: sku, qty: 1 }], 1)];
		sim.step();
		expect(urgent[1]?.stationId).toBe(urgent[0]?.stationId);
		expect(low.stationId).not.toBe(urgent[0]?.stationId);
		const trips = rows(sim.state.world.task).filter((t) => t.kind === 'fetchPod');
		expect(trips).toHaveLength(1);
		expect(trips[0]?.stationId).toBe(urgent[0]?.stationId);
		expect(trips[0]?.picks.map((p) => p.orderId)).toEqual(urgent.map((o) => o.id));
	});

	describe('a trip whose robot has faulted', () => {
		/** Releases an order for `sku`, lets its robot set off, then faults the robot. */
		function stallTrip(sim: Sim, sku: number) {
			const order = addOrder(sim, [{ skuId: sku, qty: 1 }]);
			sim.step();
			const trip = rows(sim.state.world.task).find((t) => t.kind === 'fetchPod' && t.picks.some((p) => p.orderId === order.id));
			expect(trip).toBeDefined();
			for (let i = 0; i < 200 && trip?.robotId === null; i++) sim.step();
			const robot = sim.state.world.robot.rows[trip?.robotId as number]!;
			// As a depleted battery leaves it: stopped where it is, with no plan.
			robot.state = 'faulted';
			robot.plan = null;
			return trip!;
		}

		it('takes no new picks and its pod stock is not booked', () => {
			const sim = createSim({ seed: 3, layout, settings: { ordersPerHour: 0 } });
			const { sku } = singleBinSku(sim);
			const trip = stallTrip(sim, sku);
			const later = addOrder(sim, [{ skuId: sku, qty: 1 }]);
			sim.step(10);
			expect(later.status).toBe('pending');
			expect(trip.picks).toHaveLength(1);
		});

		it('leaves later orders to book stock on other pods', () => {
			const sim = createSim({ seed: 3, layout, settings: { ordersPerHour: 0 } });
			const records = rows(sim.state.world.inventory).filter((r) => r.skuId === 1);
			expect(new Set(records.map((r) => r.podId)).size).toBeGreaterThan(1);
			const trip = stallTrip(sim, 1);
			const later = addOrder(sim, [{ skuId: 1, qty: 1 }]);
			sim.step(10);
			expect(later.status).not.toBe('pending');
			expect(later.lines[0]?.allocs.every((a) => sim.state.world.inventory.rows[a.inventoryId]?.podId !== trip.podId)).toBe(true);
			expect(trip.picks).toHaveLength(1);
		});
	});

	it('lets later orders pass one that stock can not cover', () => {
		const sim = createSim({ seed: 3, layout, settings: { ordersPerHour: 0 } });
		const big = addOrder(sim, [{ skuId: 1, qty: 100_000 }], 1);
		const small = addOrder(sim, [{ skuId: 2, qty: 1 }]);
		sim.step();
		expect(big.status).toBe('pending');
		expect(small.status).toBe('allocated');
	});

	it('releases at most slotsPerStation orders to each station', () => {
		const sim = createSim({ seed: 3, layout, settings: { ordersPerHour: 0, slotsPerStation: 2 } });
		const orders = Array.from({ length: 6 }, (_, i) => addOrder(sim, [{ skuId: i + 1, qty: 1 }]));
		sim.step();
		expect(orders.filter((o) => o.status === 'allocated')).toHaveLength(4);
		const perStation = new Map<number, number>();
		for (const o of orders) if (o.stationId !== null) perStation.set(o.stationId, (perStation.get(o.stationId) ?? 0) + 1);
		expect([...perStation.values()]).toEqual([2, 2]);
	});

	it('never books more than a bin holds', { timeout: 60_000 }, () => {
		const sim = createSim({ seed: 8, layout, settings: { ordersPerHour: 400 } });
		for (let t = 0; t < 36_000; t += 100) {
			sim.step(100);
			for (const r of rows(sim.state.world.inventory)) {
				expect(r.reserved).toBeGreaterThanOrEqual(0);
				expect(r.reserved).toBeLessThanOrEqual(r.qty);
			}
		}
		expect(sim.events.ofType('ItemPicked').length).toBeGreaterThan(100);
	});
});
