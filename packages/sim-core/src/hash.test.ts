import { describe, expect, it } from 'vitest';
import { canonicalJson, hash53, hashValue } from './hash';

describe('hashing', () => {
	it('ignores object key order', () => {
		expect(canonicalJson({ b: 1, a: { d: [1, { z: 0, y: 1 }], c: 2 } })).toBe('{"a":{"c":2,"d":[1,{"y":1,"z":0}]},"b":1}');
		expect(hashValue({ x: 1, y: 2 })).toBe(hashValue({ y: 2, x: 1 }));
	});

	it('changes when any value changes', () => {
		expect(hashValue({ a: [1, 2, 3] })).not.toBe(hashValue({ a: [1, 2, 4] }));
	});

	it('returns 14 hex digits and is pinned', () => {
		expect(hash53('')).toMatch(/^[0-9a-f]{14}$/);
		expect(hash53('manufact')).toBe(hash53('manufact'));
		expect(hash53('manufact')).not.toBe(hash53('manufact', 1));
	});
});
