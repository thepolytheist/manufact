import { presetLayout } from '@manufact/layouts';
import { describe, expect, it } from 'vitest';
import { createSim, DEFAULT_SETTINGS, drawSkuExcept, oneOrMore, popularity, Rng, rows, serviceMs } from '../index';
import { drawOrder } from '../systems/orders';

/** Expects `value` within `sigmas` standard deviations of `mean`. */
function near(value: number, mean: number, sd: number, sigmas = 4) {
	expect(Math.abs(value - mean)).toBeLessThan(sigmas * sd);
}

describe('samplers', () => {
	it('draws 1 + geometric counts with the asked-for mean', () => {
		const rng = Rng.fromSeed(11);
		const n = 50_000;
		let sum = 0;
		let sumSq = 0;
		for (let i = 0; i < n; i++) {
			const x = oneOrMore(rng, 1.8);
			sum += x;
			sumSq += x * x;
		}
		const mean = sum / n;
		near(mean, 1.8, Math.sqrt((sumSq / n - mean * mean) / n));
		expect(oneOrMore(rng, 1)).toBe(1);
		for (let i = 0; i < 1000; i++) expect(oneOrMore(rng, 50, 3)).toBeLessThanOrEqual(3);
	});

	it('spreads service times around the mean within ±spread', () => {
		const rng = Rng.fromSeed(12);
		const n = 20_000;
		let sum = 0;
		for (let i = 0; i < n; i++) {
			const t = serviceMs(rng, 6000, 0.5);
			expect(t).toBeGreaterThanOrEqual(3000);
			expect(t).toBeLessThanOrEqual(9000);
			sum += t;
		}
		// sd of one draw is 6000 × 0.5 × √(1/12).
		near(sum / n, 6000, (3000 * Math.sqrt(1 / 12)) / Math.sqrt(n));
	});
});

describe('order generator', () => {
	const settings = { ...DEFAULT_SETTINGS, skus: 200, meanLinesPerOrder: 2.5, maxLinesPerOrder: 50, expressShare: 0.2 };
	const rng = Rng.fromSeed(21);
	const n = 20_000;
	const orders = Array.from({ length: n }, () => drawOrder(rng, settings));
	const lines = orders.flatMap((o) => o.lines);

	it('gives orders the configured number of distinct lines on average', () => {
		// A line is dropped only when every SKU is already on the order, which can't happen with 200 SKUs.
		near(lines.length / n, 2.5, Math.sqrt(2.5 * 1.5) / Math.sqrt(n), 5);
		for (const o of orders) expect(new Set(o.lines.map((l) => l.skuId)).size).toBe(o.lines.length);
	});

	it('keeps the line count when one SKU dominates', () => {
		// SKU 1 holds 84% of the weight; redrawing a few times would often fail to find another.
		const skewed = { ...settings, skus: 3, skuSkew: 3, meanLinesPerOrder: 100, maxLinesPerOrder: 3 };
		const r = Rng.fromSeed(5);
		const counts = Array.from({ length: 2000 }, () => drawOrder(r, skewed).lines.length);
		expect(counts.reduce((a, b) => a + b, 0) / counts.length).toBeGreaterThan(2.9);
		const all = { ...skewed, maxLinesPerOrder: 10 };
		for (let i = 0; i < 100; i++) expect(drawOrder(r, all).lines.length).toBeLessThanOrEqual(3);
	});

	it('draws among unused SKUs in proportion to their weight', () => {
		const table = popularity(10, 1);
		const r = Rng.fromSeed(6);
		const m = 40_000;
		const hits = new Array(11).fill(0);
		for (let i = 0; i < m; i++) hits[drawSkuExcept(table, r, new Set([1])) as number]++;
		expect(hits[1]).toBe(0);
		const rest = 1 - (table.weights[0] as number);
		for (const sku of [2, 3, 10]) {
			const p = (table.weights[sku - 1] as number) / rest;
			near(hits[sku] / m, p, Math.sqrt((p * (1 - p)) / m));
		}
		expect(drawSkuExcept(table, r, new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]))).toBeNull();
	});

	it('draws SKUs by popularity', () => {
		// The first line of each order is a plain popularity draw; later lines skip SKUs the order already has.
		const first = orders.flatMap((o) => o.lines.slice(0, 1));
		const { weights } = popularity(200, settings.skuSkew);
		for (const k of [1, 2, 10]) {
			const p = weights.slice(0, k).reduce((a, b) => a + b, 0);
			const hits = first.filter((l) => l.skuId <= k).length;
			near(hits / first.length, p, Math.sqrt((p * (1 - p)) / first.length));
		}
	});

	it('makes the express share of orders express', () => {
		const p = settings.expressShare;
		near(orders.filter((o) => o.express).length / n, p, Math.sqrt((p * (1 - p)) / n));
	});

	it('draws units per line with the configured mean', () => {
		const units = lines.map((l) => l.qty);
		near(units.reduce((a, b) => a + b, 0) / units.length, settings.meanUnitsPerLine, Math.sqrt(0.39 / units.length));
	});

	it('creates orders at the configured rate with the right cutoffs', { timeout: 60_000 }, () => {
		const layout = presetLayout('small');
		const sim = createSim({ seed: 4, layout, settings: { robots: 1, slotsPerStation: 1, ordersPerHour: 600, expressShare: 0.5 } });
		const hours = 2;
		sim.step(36_000 * hours);
		const made = rows(sim.state.world.order);
		near(made.length, 600 * hours, Math.sqrt(600 * hours));
		for (const o of made) {
			const cutoff = o.priority === 1 ? sim.state.settings.expressCutoffMs : sim.state.settings.cutoffMs;
			expect(o.cutoffTick).toBe(o.createdTick + cutoff / 100);
		}
		expect(sim.events.ofType('OrderCreated')).toHaveLength(made.length);
	});

	it('creates no orders at rate 0', () => {
		const sim = createSim({ seed: 4, layout: presetLayout('small'), settings: { ordersPerHour: 0 } });
		sim.step(3600);
		expect(rows(sim.state.world.order)).toEqual([]);
		expect(sim.state.rng.orders).toBeUndefined();
	});

	it('rejects a fractional line cap', () => {
		expect(() => createSim({ settings: { maxLinesPerOrder: 2.5 } })).toThrow(/whole number/);
	});
});
