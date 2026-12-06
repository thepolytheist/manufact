/**
 * Parking spots: storage cells that are no pod's home. They hold no pod for the whole run (pods
 * always go back home), so robots can wait there for work without blocking a lane or a pod.
 */
import { type Cell, cellIndex, type Layout } from '@manufact/layouts';

const cache = new WeakMap<Layout, Cell[]>();

/** Parking spots in row-major order. */
export function parkingSpots(layout: Layout): Cell[] {
	let spots = cache.get(layout);
	if (!spots) {
		const homes = new Set(layout.pods.map((p) => cellIndex(layout, p)));
		spots = layout.zones.flatMap((zone, i) =>
			zone === 'storage' && !homes.has(i) ? [{ x: i % layout.width, z: Math.floor(i / layout.width) }] : []
		);
		cache.set(layout, spots);
	}
	return spots;
}
