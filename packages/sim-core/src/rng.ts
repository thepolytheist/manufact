/**
 * Seeded pseudo-random numbers for the simulation: xoshiro128** seeded through splitmix32.
 * Uses 32-bit integer math only, so it gives the same sequence in every JS engine.
 *
 * The generator's whole state is four uint32s (`RngState`). It lives in the sim state, so a
 * snapshot restores the exact position in the sequence.
 */

export type RngState = [number, number, number, number];

/** FNV-1a hash of a string, used to turn stream names into seeds. */
export function hashString(text: string): number {
	let h = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) {
		h ^= text.charCodeAt(i);
		h = Math.imul(h, 0x01000193);
	}
	return h >>> 0;
}

function splitmix32(seed: number): () => number {
	let s = seed >>> 0;
	return () => {
		s = (s + 0x9e3779b9) >>> 0;
		let z = s;
		z = Math.imul(z ^ (z >>> 16), 0x21f0aaad);
		z = Math.imul(z ^ (z >>> 15), 0x735a2d97);
		return (z ^ (z >>> 15)) >>> 0;
	};
}

/** Initial generator state for a seed. Any integer works; it is reduced to 32 bits. */
export function seedRng(seed: number): RngState {
	if (!Number.isInteger(seed)) throw new RangeError(`seed must be an integer, got ${seed}`);
	const next = splitmix32(seed);
	const state: RngState = [next(), next(), next(), next()];
	// xoshiro must not start from all zeros; splitmix32 makes that practically impossible, but be sure.
	if (state.every((v) => v === 0)) state[0] = 1;
	return state;
}

export class Rng {
	readonly state: RngState;

	/** Wraps `state` and advances it in place, so the owner (the sim state) always holds the current position. */
	constructor(state: RngState) {
		this.state = state;
	}

	static fromSeed(seed: number): Rng {
		return new Rng(seedRng(seed));
	}

	/** Next uint32. */
	next(): number {
		const s = this.state;
		const result = Math.imul(rotl(Math.imul(s[1], 5), 7), 9) >>> 0;
		const t = s[1] << 9;
		s[2] ^= s[0];
		s[3] ^= s[1];
		s[1] ^= s[2];
		s[0] ^= s[3];
		s[2] ^= t;
		s[3] = rotl(s[3], 11);
		for (let i = 0; i < 4; i++) s[i] = (s[i] as number) >>> 0;
		return result;
	}

	/** Uniform float in [0, 1). */
	float(): number {
		return this.next() / 0x100000000;
	}

	/** Uniform integer in [min, max], both inclusive. */
	int(min: number, max: number): number {
		if (!Number.isInteger(min) || !Number.isInteger(max) || max < min) throw new RangeError(`bad range [${min}, ${max}]`);
		const span = max - min + 1;
		if (span > 0x100000000) throw new RangeError('range wider than 2^32');
		// Rejection sampling removes modulo bias.
		const limit = 0x100000000 - (0x100000000 % span);
		let x = this.next();
		while (x >= limit) x = this.next();
		return min + (x % span);
	}

	/** True with probability `p`. */
	chance(p: number): boolean {
		return this.float() < p;
	}

	/** A uniformly chosen element. Throws on an empty array. */
	pick<T>(items: readonly T[]): T {
		if (items.length === 0) throw new RangeError('pick from an empty array');
		return items[this.int(0, items.length - 1)] as T;
	}

	/**
	 * A child stream for one subsystem (for example 'orders' or 'faults'), seeded from this
	 * stream's seed and the name. Its sequence doesn't depend on how many numbers other
	 * streams draw, so adding a draw in one system doesn't reshuffle another.
	 */
	static stream(seed: number, name: string): Rng {
		return Rng.fromSeed((seed ^ hashString(name)) | 0);
	}
}

function rotl(x: number, k: number): number {
	return ((x << k) | (x >>> (32 - k))) >>> 0;
}
