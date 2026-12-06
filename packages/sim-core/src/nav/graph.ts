/**
 * The navigation graph: which moves a robot may make from a cell. It reads the layout's lane
 * directions (`Layout.ways`) and adds one rule the layout can't know: a robot carrying a pod
 * can't drive under other pods, so it may enter storage only at the cell it is delivering to.
 */
import { type Cell, cellIndex, DIRECTIONS, DRIVABLE, hasWay, type Layout, zoneAt } from '@manufact/layouts';
import type { Heading } from '../model';

/** What a robot is doing to the floor: driving empty (it fits under pods), or carrying a pod to `dropAt`. */
export type Mode = { carrying: false } | { carrying: true; dropAt: Cell | null };

export const EMPTY: Mode = { carrying: false };

/** True if a robot in `mode` may stand on `cell`. */
export function canEnter(layout: Layout, cell: Cell, mode: Mode): boolean {
	const zone = zoneAt(layout, cell);
	if (zone === undefined) return false;
	if (DRIVABLE.has(zone)) return true;
	if (zone !== 'storage') return false;
	return !mode.carrying || (mode.dropAt !== null && sameCell(mode.dropAt, cell));
}

/** The cell one step from `cell` along `dir`, if a robot in `mode` may make that move. */
export function step(layout: Layout, cell: Cell, dir: Heading, mode: Mode): Cell | null {
	if (!hasWay(layout, cell, dir)) return null;
	const { dx, dz } = DIRECTIONS[dir];
	const next = { x: cell.x + dx, z: cell.z + dz };
	return canEnter(layout, next, mode) ? next : null;
}

export const sameCell = (a: Cell, b: Cell): boolean => a.x === b.x && a.z === b.z;

export const cellKey = (layout: Layout, cell: Cell): number => cellIndex(layout, cell);

export const manhattan = (a: Cell, b: Cell): number => Math.abs(a.x - b.x) + Math.abs(a.z - b.z);

/**
 * A shortest route by cell count from `from` to `to`, ignoring other robots; null if there is
 * none. `passable` can rule out cells, for example ones where robots rest. Used to see who is in
 * a stuck robot's way and where a robot can get out to, not to plan.
 */
export function route(layout: Layout, from: Cell, to: Cell, mode: Mode, passable: (c: Cell) => boolean = () => true): Cell[] | null {
	const prev = new Map<number, number>();
	const start = cellIndex(layout, from);
	prev.set(start, -1);
	const queue: Cell[] = [from];
	for (let head = 0; head < queue.length; head++) {
		const c = queue[head] as Cell;
		if (sameCell(c, to)) {
			const path: Cell[] = [];
			for (let i = cellIndex(layout, c); i !== -1; i = prev.get(i) as number) {
				path.push({ x: i % layout.width, z: Math.floor(i / layout.width) });
			}
			return path.reverse();
		}
		for (const dir of [0, 1, 2, 3] as const) {
			const n = step(layout, c, dir, mode);
			if (!n || prev.has(cellIndex(layout, n)) || !passable(n)) continue;
			prev.set(cellIndex(layout, n), cellIndex(layout, c));
			queue.push(n);
		}
	}
	return null;
}
