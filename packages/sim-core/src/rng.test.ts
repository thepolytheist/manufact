import { describe, expect, it } from 'vitest';
import { hashString, Rng, seedRng } from './rng';

const draw = (rng: Rng, n: number) => Array.from({ length: n }, () => rng.next());

describe('Rng', () => {
	it('gives the same sequence for the same seed', () => {
		expect(draw(Rng.fromSeed(42), 100)).toEqual(draw(Rng.fromSeed(42), 100));
	});

	it('gives different sequences for different seeds', () => {
		expect(draw(Rng.fromSeed(42), 10)).not.toEqual(draw(Rng.fromSeed(43), 10));
	});

	it('is pinned to known values, so an accidental algorithm change is caught', () => {
		expect(draw(Rng.fromSeed(1), 3)).toEqual([393288148, 2174103013, 3814759091]);
	});

	it('resumes exactly from a copied state', () => {
		const a = Rng.fromSeed(7);
		draw(a, 5);
		const b = new Rng([...a.state]);
		expect(draw(b, 20)).toEqual(draw(a, 20));
	});

	it('keeps state as uint32s', () => {
		const rng = Rng.fromSeed(-5);
		draw(rng, 50);
		for (const v of rng.state) expect(v >>> 0).toBe(v);
	});

	it('draws floats in [0, 1) and ints in range, covering the whole range', () => {
		const rng = Rng.fromSeed(3);
		const seen = new Set<number>();
		for (let i = 0; i < 2000; i++) {
			const f = rng.float();
			expect(f).toBeGreaterThanOrEqual(0);
			expect(f).toBeLessThan(1);
			const n = rng.int(-2, 2);
			expect(n).toBeGreaterThanOrEqual(-2);
			expect(n).toBeLessThanOrEqual(2);
			seen.add(n);
		}
		expect([...seen].sort()).toEqual([-1, -2, 0, 1, 2].sort());
	});

	it('picks from arrays and rejects empty ones', () => {
		const rng = Rng.fromSeed(9);
		expect(['a', 'b', 'c']).toContain(rng.pick(['a', 'b', 'c']));
		expect(() => rng.pick([])).toThrow(RangeError);
	});

	it('derives independent named streams', () => {
		expect(draw(Rng.stream(42, 'orders'), 10)).toEqual(draw(Rng.stream(42, 'orders'), 10));
		expect(draw(Rng.stream(42, 'orders'), 10)).not.toEqual(draw(Rng.stream(42, 'faults'), 10));
	});

	it('rejects bad seeds and ranges', () => {
		expect(() => seedRng(1.5)).toThrow(RangeError);
		expect(() => Rng.fromSeed(1).int(3, 2)).toThrow(RangeError);
	});

	it('hashes strings with FNV-1a', () => {
		expect(hashString('')).toBe(0x811c9dc5);
		expect(hashString('a')).toBe(0xe40c292c);
	});
});
