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
