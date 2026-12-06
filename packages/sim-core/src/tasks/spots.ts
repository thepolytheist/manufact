/**
 * Parking spots: storage cells that are no pod's home. They hold no pod for the whole run (pods
 * always go back home), so robots can wait there for work without blocking a lane or a pod. Only
 * cells an empty robot can both reach from the stations and get back from count: a robot sent to
 * any other one would never arrive, or never leave.
 */
import { type Cell, cellIndex, DIRECTIONS, type Layout } from '@manufact/layouts';
import type { Heading } from '../model';
import { EMPTY, step } from '../nav/graph';

const cache = new WeakMap<Layout, Cell[]>();

/** Parking spots in row-major order. */
export function parkingSpots(layout: Layout): Cell[] {
	let spots = cache.get(layout);
	if (!spots) {
		const homes = new Set(layout.pods.map((p) => cellIndex(layout, p)));
		const linked = connectedToStations(layout);
		spots = layout.zones.flatMap((zone, i) =>
			zone === 'storage' && !homes.has(i) && linked[i] ? [{ x: i % layout.width, z: Math.floor(i / layout.width) }] : []
		);
		cache.set(layout, spots);
	}
	return spots;
}

/** For each cell, whether an empty robot can get there from the first station and back. */
function connectedToStations(layout: Layout): boolean[] {
	const n = layout.width * layout.depth;
	const start = layout.stations[0]?.cell;
	if (!start) return new Array<boolean>(n).fill(false);
	const out: number[][] = Array.from({ length: n }, () => []);
	const into: number[][] = Array.from({ length: n }, () => []);
	for (let i = 0; i < n; i++) {
		const cell = { x: i % layout.width, z: Math.floor(i / layout.width) };
		for (let dir = 0; dir < DIRECTIONS.length; dir++) {
			const next = step(layout, cell, dir as Heading, EMPTY);
			if (!next) continue;
			const j = cellIndex(layout, next);
			out[i]?.push(j);
			into[j]?.push(i);
		}
	}
	const reach = (edges: number[][]) => {
		const seen = new Array<boolean>(n).fill(false);
		const queue = [cellIndex(layout, start)];
		seen[queue[0] as number] = true;
		for (let head = 0; head < queue.length; head++) {
			for (const j of edges[queue[head] as number] ?? []) {
				if (seen[j]) continue;
				seen[j] = true;
				queue.push(j);
			}
		}
		return seen;
	};
	const there = reach(out);
	const back = reach(into);
	return there.map((v, i) => v && (back[i] as boolean));
}
