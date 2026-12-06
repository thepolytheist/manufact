import { presetLayout } from '@manufact/layouts';
import { describe, expect, it } from 'vitest';
import { createSim, insert, type Order, rows, type Sim, type SimSettings } from '../index';

const layout = presetLayout('small');

function addOrder(sim: Sim, lines: { skuId: number; qty: number }[]): Order {
	return insert(sim.state.world.order, {
		status: 'pending',
		priority: 0,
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

function quiet(settings: Partial<SimSettings> = {}): Sim {
	return createSim({ seed: 3, layout, settings: { ordersPerHour: 0, humanErrorRate: 0, graspFailRate: 0, ...settings } });
}

/** Steps until the order has left picking, or gives up after a sim-hour. */
function untilPicked(sim: Sim, order: Order): void {
	for (let i = 0; i < 360 && ['pending', 'allocated', 'picking'].includes(order.status); i++) sim.step(100);
	expect(order.status).toBe('packing');
}

/** A SKU stocked in exactly one bin. */
function singleBinSku(sim: Sim) {
	const records = rows(sim.state.world.inventory);
	const sku = records.at(-1)?.skuId as number;
	const record = records.find((r) => r.skuId === sku)!;
	const bin = sim.state.world.pod.rows[record.podId]!.faces[record.face]!.bins[record.bin]!;
	return { sku, record, bin };
}

describe('pick stations', () => {
	it('picks at human and arm stations in the same run', { timeout: 60_000 }, () => {
		const sim = createSim({ seed: 3, layout, settings: { pickers: ['human', 'arm'] } });
		sim.step(36_000);
		const stations = rows(sim.state.world.station).filter((s) => s.kind === 'pick');
		expect(stations.map((s) => s.picker)).toEqual(['human', 'arm']);
		const pickedAt = new Set(sim.events.ofType('ItemPicked').map((e) => e.refs[3]?.id));
		expect([...pickedAt].sort()).toEqual(stations.map((s) => s.id));
	});

	it('takes the picked units out of the bin and its record, and puts them in the tote', () => {
		const sim = quiet();
		const { sku, record, bin } = singleBinSku(sim);
		const before = record.qty;
		const order = addOrder(sim, [{ skuId: sku, qty: 2 }]);
		untilPicked(sim, order);
		expect(bin.qty).toBe(before - 2);
		expect(record.qty).toBe(before - 2);
		expect(record.reserved).toBe(0);
		expect(sim.state.world.tote.rows[order.toteId as number]?.items).toEqual([
			{ skuId: sku, qty: 2, label: `SKU-${String(sku).padStart(5, '0')}` }
		]);
	});

	it('marks an order picking while its first pick is being made', () => {
		const sim = quiet({ humanPickMs: 30_000, serviceSpread: 0 });
		const order = addOrder(sim, [{ skuId: 1, qty: 1 }]);
		let seen = false;
		for (let i = 0; i < 36_000 && order.status !== 'packing'; i++) {
			sim.step();
			if (order.status === 'picking') seen = true;
		}
		expect(seen).toBe(true);
		const changes = sim.events.ofType('OrderStatusChanged').filter((e) => e.refs[0]?.id === order.id);
		const picking = changes.find((e) => e.to === 'picking');
		const packing = changes.find((e) => e.to === 'packing');
		expect((packing?.tick as number) - (picking?.tick as number)).toBe(300);
	});

	it('spaces a human station picks by the pick time', () => {
		const sim = quiet({ serviceSpread: 0, humanPickMs: 5000 });
		const { sku } = singleBinSku(sim);
		const a = addOrder(sim, [{ skuId: sku, qty: 1 }]);
		sim.step();
		const b = addOrder(sim, [{ skuId: sku, qty: 1 }]);
		untilPicked(sim, a);
		untilPicked(sim, b);
		const ticks = sim.events.ofType('ItemPicked').map((e) => e.tick);
		expect(ticks).toHaveLength(2);
		expect((ticks[1] as number) - (ticks[0] as number)).toBe(50);
	});

	it('miscounts at the human error rate, but records the booked units', () => {
		const sim = quiet({ humanErrorRate: 1 });
		const { sku, record } = singleBinSku(sim);
		const before = record.qty;
		const order = addOrder(sim, [{ skuId: sku, qty: 2 }]);
		untilPicked(sim, order);
		const items = sim.state.world.tote.rows[order.toteId as number]?.items ?? [];
		expect([1, 3]).toContain(items[0]?.qty);
		expect(record.qty).toBe(before - 2);
		expect(order.lines[0]?.picked).toBe(2);
	});

	it('retries failed grasps, then gives up and leaves the tote short', () => {
		const sim = quiet({ pickers: ['arm', 'arm'], graspFailRate: 1, maxGraspRetries: 2 });
		const order = addOrder(sim, [{ skuId: 1, qty: 1 }]);
		untilPicked(sim, order);
		expect(sim.events.ofType('GraspFailed').map((e) => e.attempt)).toEqual([1, 2, 3]);
		expect(sim.state.world.tote.rows[order.toteId as number]?.items).toEqual([]);
	});

	it('sends the pod home once its picks are done', () => {
		const sim = quiet();
		const order = addOrder(sim, [{ skuId: 1, qty: 1 }]);
		untilPicked(sim, order);
		sim.step(2);
		const trip = rows(sim.state.world.task).find((t) => t.kind === 'fetchPod');
		expect(trip?.phase).toMatch(/toHome|lower/);
	});
});
