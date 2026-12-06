/**
 * SKU popularity: a Zipf distribution over the catalog, where SKU id is the popularity rank (SKU 1
 * sells most). Weight of rank r is 1 / r^s.
 *
 * Only + − × ÷ and √ are used, which every JavaScript engine computes identically, so the table
 * is the same everywhere: ECMA-262 defines `Math.sqrt` as the correctly rounded square root, as
 * IEEE 754 does, while `Math.pow`, `Math.log` and `Math.exp` are only "implementation-
 * approximated". That is why `s` must be a multiple of 0.5: r^s is then whole powers of r times
 * √r at most.
 */
import type { Rng } from '../rng';

export interface Popularity {
	/** Weight of each SKU, by index (SKU id − 1). Sums to 1. */
	weights: readonly number[];
	/** Running sum of `weights`; the last entry is 1. */
	cumulative: readonly number[];
}

/** Largest skew `skuSkew` may take. */
export const MAX_SKU_SKEW = 3;

/** True if `s` is a skew the popularity table supports: a multiple of 0.5 in [0, MAX_SKU_SKEW]. */
export function isSkew(s: unknown): s is number {
	return typeof s === 'number' && Number.isInteger(s * 2) && s >= 0 && s <= MAX_SKU_SKEW;
}

/** r^s for s a multiple of 0.5, using only exact-everywhere operations. */
function rankPower(r: number, s: number): number {
	let p = 1;
	for (let i = 0; i < Math.floor(s); i++) p *= r;
	return s % 1 === 0 ? p : p * Math.sqrt(r);
}

// Derived data, not state: the same (skus, skew) always gives the same table.
const cache = new Map<string, Popularity>();

/** The popularity table for a catalog of `skus` SKUs and Zipf exponent `skew`. */
export function popularity(skus: number, skew: number): Popularity {
	if (!Number.isInteger(skus) || skus < 1) throw new RangeError(`skus must be a positive integer, got ${skus}`);
	if (!isSkew(skew)) throw new RangeError(`skew must be a multiple of 0.5 in [0, ${MAX_SKU_SKEW}], got ${skew}`);
	const key = `${skus}:${skew}`;
	let table = cache.get(key);
	if (!table) {
		const raw = Array.from({ length: skus }, (_, i) => 1 / rankPower(i + 1, skew));
		let total = 0;
		for (const w of raw) total += w;
		const weights = raw.map((w) => w / total);
		const cumulative: number[] = [];
		let run = 0;
		for (const w of weights) {
			run += w;
			cumulative.push(run);
		}
		cumulative[skus - 1] = 1;
		table = { weights, cumulative };
		cache.set(key, table);
	}
	return table;
}

/** Draws a SKU id (1-based) by popularity, with one draw from `rng`. */
export function drawSku(table: Popularity, rng: Rng): number {
	const u = rng.float();
	const c = table.cumulative;
	let lo = 0;
	let hi = c.length - 1;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (u < (c[mid] as number)) hi = mid;
		else lo = mid + 1;
	}
	return lo + 1;
}

/**
 * Draws a SKU id by popularity among those not in `used`, with one draw from `rng`: the same
 * distribution as redrawing until an unused SKU comes up. Returns null if every SKU is used.
 * It walks the whole catalog, so call it only after a plain `drawSku` hit a used SKU.
 */
export function drawSkuExcept(table: Popularity, rng: Rng, used: ReadonlySet<number>): number | null {
	const w = table.weights;
	let total = 0;
	let last: number | null = null;
	for (let i = 0; i < w.length; i++) {
		if (used.has(i + 1)) continue;
		total += w[i] as number;
		last = i + 1;
	}
	if (last === null) return null;
	const target = rng.float() * total;
	let run = 0;
	for (let i = 0; i < w.length; i++) {
		if (used.has(i + 1)) continue;
		run += w[i] as number;
		if (target < run) return i + 1;
	}
	return last;
}
