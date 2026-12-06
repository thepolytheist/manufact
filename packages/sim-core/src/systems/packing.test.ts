import { presetLayout } from '@manufact/layouts';
import { describe, expect, it } from 'vitest';
import { createSim, insert, type Order, rows, type Sim, type SimSettings } from '../index';

const layout = presetLayout('small');

function addOrder(sim: Sim, lines: { skuId: number; qty: number }[], cutoffTick: number | null = null): Order {
	return insert(sim.state.world.order, {
		status: 'pending',
		priority: 0,
		createdTick: sim.state.clock.tick,
		cutoffTick,
		lines: lines.map((l) => ({ ...l, picked: 0, allocs: [] })),
		stationId: null,
		toteId: null,
		releasedTick: null,
		shippedTick: null,
		repicks: 0
	});
}

function quiet(settings: Partial<SimSettings> = {}): Sim {
	return createSim({
		seed: 3,
		layout,
		settings: { ordersPerHour: 0, humanErrorRate: 0, graspFailRate: 0, shipIntervalMs: 120_000, ...settings }
	});
}

/** Steps until the order has shipped or gone to exception, failing if a sim-hour isn't enough. */
function untilDone(sim: Sim, order: Order): void {
	for (let i = 0; i < 360 && order.status !== 'shipped' && order.status !== 'exception'; i++) sim.step(100);
	expect(['shipped', 'exception']).toContain(order.status);
}

describe('packing and shipping', () => {
	it('takes an order through every status to shipped, evented', () => {
		const sim = quiet();
		const order = addOrder(sim, [
			{ skuId: 1, qty: 1 },
			{ skuId: 2, qty: 2 }
		]);
		untilDone(sim, order);
		expect(order.status).toBe('shipped');
		const story = sim.events
			.since(0)
			.filter((e) => e.refs[0]?.kind === 'order' && e.refs[0].id === order.id)
			.map((e) => (e.type === 'OrderStatusChanged' ? `${e.from}>${e.to}` : e.type))
			.filter((t) => t !== 'ItemPicked');
		expect(story).toEqual(['pending>allocated', 'allocated>picking', 'picking>packing', 'PackVerified', 'packing>shipped', 'OrderShipped']);
		expect(sim.events.ofType('OrderShipped')[0]?.late).toBe(false);
		expect(rows(sim.state.world.tote)).toEqual([]);
	});

	it('ships only when a carrier leaves', () => {
		const sim = quiet({ shipIntervalMs: 600_000 });
		const order = addOrder(sim, [{ skuId: 1, qty: 1 }]);
		untilDone(sim, order);
		expect(order.shippedTick).toBe(6000);
		const verified = sim.events.ofType('PackVerified')[0]?.tick as number;
		expect(verified).toBeLessThan(6000);
	});

	it('counts an order shipped after its cutoff as late', () => {
		const sim = quiet();
		const order = addOrder(sim, [{ skuId: 1, qty: 1 }], 10);
		untilDone(sim, order);
		expect(sim.events.ofType('OrderShipped')[0]?.late).toBe(true);
	});

	it('sends an order whose tote miscounted to exception', () => {
		const sim = quiet({ humanErrorRate: 1 });
		const order = addOrder(sim, [{ skuId: 1, qty: 2 }]);
		untilDone(sim, order);
		expect(order.status).toBe('exception');
		const scan = sim.events.ofType('PackVerified')[0];
		expect(scan?.ok).toBe(false);
		expect(['short', 'over']).toContain(scan?.reason);
		// The tote rides to the problem-solve desk.
		expect(sim.state.world.tote.rows[order.toteId as number]?.status).toBe('toDesk');
	});

	it('catches a mislabeled item at the pack scan', () => {
		const sim = quiet();
		sim.state.world.sku.rows[1]!.label = 'SKU-99999';
		const order = addOrder(sim, [{ skuId: 1, qty: 1 }]);
		untilDone(sim, order);
		expect(order.status).toBe('exception');
		expect(sim.events.ofType('PackVerified')[0]?.reason).toBe('wrong label');
	});

	it('packs one tote at a time per packer, in arrival order', () => {
		const sim = quiet({ packers: 1, packScanMs: 30_000, serviceSpread: 0 });
		const orders = [1, 2, 3].map((sku) => addOrder(sim, [{ skuId: sku, qty: 1 }]));
		for (const o of orders) untilDone(sim, o);
		expect(orders.map((o) => o.status)).toEqual(['shipped', 'shipped', 'shipped']);
		// Totes reach packing in the order their orders turned `packing` (the conveyor time is fixed).
		const arrivals = sim.events
			.ofType('OrderStatusChanged')
			.filter((e) => e.to === 'packing')
			.map((e) => e.refs[0]?.id);
		const verified = sim.events.ofType('PackVerified');
		expect(verified).toHaveLength(3);
		expect(verified.map((e) => e.refs.find((r) => r.kind === 'order')?.id)).toEqual(arrivals);
		const scans = verified.map((e) => e.tick);
		for (let i = 1; i < scans.length; i++) expect((scans[i] as number) - (scans[i - 1] as number)).toBeGreaterThanOrEqual(300);
	});
});
