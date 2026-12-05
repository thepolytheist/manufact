import { describe, expect, it } from 'vitest';
import { count, createTable, get, insert, MAX_ID, must, remove, rows, type Table } from './store';

interface Thing {
	id: number;
	name: string;
}

describe('Table', () => {
	it('assigns increasing IDs from 1', () => {
		const t = createTable<Thing>();
		expect(insert(t, { name: 'a' }).id).toBe(1);
		expect(insert(t, { name: 'b' }).id).toBe(2);
		expect(get(t, 2)?.name).toBe('b');
		expect(count(t)).toBe(2);
	});

	it('never reuses an ID after a delete', () => {
		const t = createTable<Thing>();
		insert(t, { name: 'a' });
		remove(t, 1);
		expect(insert(t, { name: 'b' }).id).toBe(2);
		expect(remove(t, 1)).toBe(false);
	});

	it('iterates in ascending ID order whatever the insertion order', () => {
		const t: Table<Thing> = { nextId: 100, rows: {} };
		for (const id of [42, 7, 99, 3, 10]) t.rows[id] = { id, name: String(id) };
		expect(rows(t).map((r) => r.id)).toEqual([3, 7, 10, 42, 99]);
	});

	it('keeps that order across a JSON round trip', () => {
		const t = createTable<Thing>();
		for (const name of ['a', 'b', 'c', 'd']) insert(t, { name });
		remove(t, 2);
		const copy = JSON.parse(JSON.stringify(t)) as Table<Thing>;
		expect(rows(copy)).toEqual(rows(t));
		expect(insert(copy, { name: 'e' }).id).toBe(5);
	});

	it('refuses IDs past the range JavaScript keeps in numeric order', () => {
		const t: Table<Thing> = { nextId: MAX_ID, rows: {} };
		expect(insert(t, { name: 'last' }).id).toBe(MAX_ID);
		expect(() => insert(t, { name: 'one too many' })).toThrow(RangeError);
	});

	it('throws from must() for a missing row', () => {
		expect(() => must(createTable<Thing>(), 1)).toThrow();
	});
});
