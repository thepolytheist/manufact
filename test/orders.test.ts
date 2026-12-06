// Orders flow end to end: on the small preset, with picking errors switched off, orders arrive,
// are picked, packed and shipped for two sim-hours with no exceptions, and every unit of stock is
// accounted for. Takes a few seconds.
import { presetLayout } from '@manufact/layouts';
import { createSim, rows } from '@manufact/sim-core';
import { describe, expect, it } from 'vitest';

describe('order flow', () => {
	it('ships orders without exceptions and conserves stock', { timeout: 120_000 }, () => {
		const sim = createSim({ seed: 42, layout: presetLayout('small'), settings: { humanErrorRate: 0, graspFailRate: 0 } });
		const { world } = sim.state;
		const units = () => rows(world.pod).reduce((n, p) => n + p.faces.reduce((m, f) => m + f.bins.reduce((k, b) => k + b.qty, 0), 0), 0);
		const initial = units();
		sim.step(2 * 36_000);

		const orders = rows(world.order);
		const shipped = orders.filter((o) => o.status === 'shipped');
		expect(shipped.length).toBeGreaterThan(300);
		expect(orders.filter((o) => o.status === 'exception')).toEqual([]);
		expect(sim.events.ofType('OrderShipped')).toHaveLength(shipped.length);

		const restocked = sim.events.ofType('BinRestocked').reduce((n, e) => n + e.qty, 0);
		const inTotes = rows(world.tote).reduce((n, t) => n + t.items.reduce((m, i) => m + i.qty, 0), 0);
		const out = shipped.reduce((n, o) => n + o.lines.reduce((m, l) => m + l.qty, 0), 0);
		expect(units() + inTotes + out).toBe(initial + restocked);
	});
});
