/** Helpers for keeping plain-JSON data owned by the sim. */

/** A deep copy through JSON: what gets saved is exactly what is kept. */
export function cloneJson<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}

/** Freezes `value` and everything reachable from it, so readers can't change stored records. */
export function deepFreeze<T>(value: T): T {
	if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
		Object.freeze(value);
		for (const child of Object.values(value)) deepFreeze(child);
	}
	return value;
}
