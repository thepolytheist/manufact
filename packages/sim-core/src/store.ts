/**
 * ECS-lite entity tables. A table is plain JSON data: the next free ID and the rows keyed by
 * ID. Plain data means the whole sim state can be cloned, posted to the UI and saved as is.
 *
 * Iteration order is deterministic: IDs are integers from 1 to MAX_ID, and JavaScript always
 * enumerates such array-index keys in ascending numeric order, whatever order the rows were
 * inserted or loaded in. Larger keys would fall back to insertion order, so `insert` refuses them.
 */

/** The largest array-index key (2^32 − 2). */
export const MAX_ID = 0xfffffffe;

export interface Table<T extends { id: number }> {
	nextId: number;
	rows: Record<number, T>;
}

export function createTable<T extends { id: number }>(): Table<T> {
	return { nextId: 1, rows: {} };
}

/** Adds a row with the next ID and returns it. */
export function insert<T extends { id: number }>(table: Table<T>, init: Omit<T, 'id'>): T {
	if (table.nextId > MAX_ID) throw new RangeError(`table is out of IDs (max ${MAX_ID})`);
	const row = { ...init, id: table.nextId++ } as T;
	table.rows[row.id] = row;
	return row;
}

export function get<T extends { id: number }>(table: Table<T>, id: number): T | undefined {
	return table.rows[id];
}

/** Like `get`, but throws when the row is missing: for IDs that must exist. */
export function must<T extends { id: number }>(table: Table<T>, id: number): T {
	const row = table.rows[id];
	if (!row) throw new Error(`no row with id ${id}`);
	return row;
}

export function remove<T extends { id: number }>(table: Table<T>, id: number): boolean {
	if (!(id in table.rows)) return false;
	delete table.rows[id];
	return true;
}

/** Rows in ascending ID order. */
export function rows<T extends { id: number }>(table: Table<T>): T[] {
	return Object.values(table.rows);
}

export function count(table: Table<{ id: number }>): number {
	return Object.keys(table.rows).length;
}
