/**
 * State hashing for determinism checks. Two runs agree if and only if (barring collisions)
 * their states hash the same.
 */

/** JSON with object keys sorted at every level, so key insertion order can't change the text. */
export function canonicalJson(value: unknown): string {
	return JSON.stringify(value, (_key, v: unknown) => {
		if (v === null || typeof v !== 'object' || Array.isArray(v)) return v;
		const obj = v as Record<string, unknown>;
		return Object.fromEntries(
			Object.keys(obj)
				.sort()
				.map((k) => [k, obj[k]])
		);
	});
}

/** cyrb53: a fast 53-bit string hash. Returned as 14 hex digits. */
export function hash53(text: string, seed = 0): string {
	let h1 = 0xdeadbeef ^ seed;
	let h2 = 0x41c6ce57 ^ seed;
	for (let i = 0; i < text.length; i++) {
		const ch = text.charCodeAt(i);
		h1 = Math.imul(h1 ^ ch, 2654435761);
		h2 = Math.imul(h2 ^ ch, 1597334677);
	}
	h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
	h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
	const n = 4294967296 * (2097151 & h2) + (h1 >>> 0);
	return n.toString(16).padStart(14, '0');
}

/** Hash of any JSON-compatible value, independent of object key order. */
export function hashValue(value: unknown): string {
	return hash53(canonicalJson(value));
}
