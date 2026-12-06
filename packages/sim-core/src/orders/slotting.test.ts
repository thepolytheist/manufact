import { presetLayout } from '@manufact/layouts';
import { describe, expect, it } from 'vitest';
import { createSim, createWorld, DEFAULT_SETTINGS, FULL_BIN_QTY, Rng, rows, seedWorld } from '../index';
import { drawSku, popularity } from './popularity';

const layout = presetLayout('small');

describe('SKU popularity', () => {
	it('weighs rank r as 1 / r^s and sums to 1', () => {
		const one = popularity(10, 1);
		expect(one.weights.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
		expect((one.weights[0] as number) / (one.weights[1] as number)).toBeCloseTo(2, 12);
		const half = popularity(10, 0.5);
		expect((half.weights[0] as number) / (half.weights[3] as number)).toBeCloseTo(2, 12);
		const flat = popularity(4, 0);
		expect(flat.weights).toEqual([0.25, 0.25, 0.25, 0.25]);
		expect(one.cumulative.at(-1)).toBe(1);
	});

	it('only takes skews that are multiples of 0.5', () => {
		expect(() => popularity(10, 0.7)).toThrow(RangeError);
		expect(() => popularity(10, 3.5)).toThrow(RangeError);
		expect(() => createSim({ settings: { skuSkew: 0.7 } })).toThrow(/skuSkew/);
	});

	it('draws SKUs in proportion to their weight', () => {
		const table = popularity(50, 1);
		const rng = Rng.fromSeed(3);
		const n = 40_000;
		const hits = new Array(51).fill(0);
		for (let i = 0; i < n; i++) hits[drawSku(table, rng)]++;
		for (const sku of [1, 2, 10, 50]) {
			const p = table.weights[sku - 1] as number;
			const sd = Math.sqrt(n * p * (1 - p));
			expect(Math.abs(hits[sku] - n * p)).toBeLessThan(4 * sd);
		}
	});
});

describe('slotting', () => {
	const { world, settings } = createSim({ seed: 42, layout }).state;
	const records = rows(world.inventory);
	const podsOf = (sku: number) => new Set(records.filter((r) => r.skuId === sku).map((r) => r.podId));

	it('stocks every SKU somewhere', () => {
		const stocked = new Set(records.map((r) => r.skuId));
		expect(stocked.size).toBe(settings.skus);
	});

	it('puts popular SKUs on more pods, each copy on a different pod', () => {
		expect(podsOf(1).size).toBeGreaterThan(podsOf(settings.skus).size);
		for (const sku of [1, 2, 3]) {
			expect(podsOf(sku).size).toBe(records.filter((r) => r.skuId === sku).length);
		}
	});

	it('stocks binFill of the bins, with records that match the bins', () => {
		const bins = layout.pods.length * 4 * settings.binsPerFace;
		expect(records.length).toBe(Math.round(bins * settings.binFill));
		for (const r of records) {
			expect(r.qty).toBeGreaterThanOrEqual(5);
			expect(r.qty).toBeLessThanOrEqual(FULL_BIN_QTY);
			expect(r.reserved).toBe(0);
		}
	});

	it('refuses a catalog bigger than the stocked bins before seeding anything', () => {
		const target = createWorld();
		const rng = Rng.stream(1, 'inventory');
		const before = [...rng.state];
		expect(() => seedWorld(target, layout, { ...DEFAULT_SETTINGS, skus: 5000 }, rng, Rng.stream(1, 'robots'))).toThrow(
			/too few for 5000 SKUs/
		);
		expect(target).toEqual(createWorld());
		expect(rng.state).toEqual(before);
	});
});

describe('restocking', () => {
	function emptyFirstBin() {
		const sim = createSim({ seed: 5, layout, settings: { ordersPerHour: 0, restockMs: 60_000 } });
		const { world } = sim.state;
		const record = rows(world.inventory)[0]!;
		const pod = world.pod.rows[record.podId]!;
		const bin = pod.faces[record.face]!.bins[record.bin]!;
		record.qty = 0;
		bin.qty = 0;
		return { sim, record, pod, bin };
	}

	it('refills an empty bin to full once the delay has passed', () => {
		const { sim, record, bin } = emptyFirstBin();
		sim.step(590);
		expect(bin.qty).toBe(0);
		sim.step(20);
		expect(bin.qty).toBe(FULL_BIN_QTY);
		expect(record.qty).toBe(FULL_BIN_QTY);
		expect(sim.events.ofType('BinRestocked')).toHaveLength(1);
		expect(sim.events.ofType('BinRestocked')[0]?.recounted).toBe(false);
	});

	it('recounts a bin that is full while its record says empty, once', () => {
		const { sim, record, bin } = emptyFirstBin();
		bin.qty = FULL_BIN_QTY; // e.g. grasps failed: the record was debited, the bin wasn't
		sim.step(610);
		expect(record.qty).toBe(FULL_BIN_QTY);
		expect(bin.qty).toBe(FULL_BIN_QTY);
		sim.step(36_000);
		const events = sim.events.ofType('BinRestocked');
		expect(events).toHaveLength(1);
		expect(events[0]).toMatchObject({ inventoryId: record.id, qty: 0, recounted: true });
	});

	it('waits while the pod is away from home', () => {
		const { sim, pod, bin } = emptyFirstBin();
		pod.carriedBy = 999;
		sim.step(700);
		expect(bin.qty).toBe(0);
		pod.carriedBy = null;
		sim.step(20);
		expect(bin.qty).toBe(FULL_BIN_QTY);
	});
});
