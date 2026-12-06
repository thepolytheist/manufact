/**
 * Random draws for orders and service times. Like the popularity table, they use only
 * + − × ÷ and √, so every JavaScript engine draws the same values from the same stream.
 */
import type { Rng } from '../rng';

/**
 * 1 + a geometric count: the number of successes, each with probability (mean − 1) / mean, before
 * the first failure. Its average is `mean`; the result is capped at `cap`.
 */
export function oneOrMore(rng: Rng, mean: number, cap: number = Number.POSITIVE_INFINITY): number {
	const p = (mean - 1) / mean;
	let n = 1;
	while (n < cap && rng.chance(p)) n++;
	return n;
}

/**
 * A service time around `mean` ms: mean × (1 + spread × z), where z is the centred sum of four
 * uniforms halved (Irwin–Hall: bell-shaped, in [−1, 1], standard deviation √(1/12)). Four draws
 * every time. Never below 0.
 */
export function serviceMs(rng: Rng, mean: number, spread: number): number {
	const z = (rng.float() + rng.float() + rng.float() + rng.float() - 2) / 2;
	return Math.max(0, mean * (1 + spread * z));
}
