import { describe, expect, it } from 'vitest';
import {
	CONGESTION_PRESETS,
	congestionInterior,
	congestionPresetOptions,
	congestionProblem,
	congestionRobots,
	generateCongestion
} from './congestion';
import { type Cell, cellIndex, DIRECTIONS, hasWay, type Layout, zoneAt } from './layout';

/** Cells reachable from `from` along the layout's ways, over non-blocked cells. */
function reachable(layout: Layout, from: Cell): Set<number> {
	const seen = new Set([cellIndex(layout, from)]);
	const queue = [from];
	for (let head = 0; head < queue.length; head++) {
		const c = queue[head] as Cell;
		DIRECTIONS.forEach(({ dx, dz }, dir) => {
			const n = { x: c.x + dx, z: c.z + dz };
			if (!hasWay(layout, c, dir) || zoneAt(layout, n) === undefined || zoneAt(layout, n) === 'blocked') return;
			if (seen.has(cellIndex(layout, n))) return;
			seen.add(cellIndex(layout, n));
			queue.push(n);
		});
	}
	return seen;
}

describe('generateCongestion', () => {
	const layout = generateCongestion({ width: 10, depth: 8, cellSize: 1, freeCells: 2 });
	const floor = layout.congestion!;

	it('puts a charger row on the north and south edges and one at each end of the primary row', () => {
		expect(floor.north).toHaveLength(8);
		expect(floor.south).toHaveLength(8);
		expect(layout.chargers).toHaveLength(18);
		for (const i of floor.north) expect(layout.chargers[i]?.z).toBe(0);
		for (const i of floor.south) expect(layout.chargers[i]?.z).toBe(7);
		expect(layout.chargers[floor.west]).toEqual({ x: 0, z: floor.primaryRow });
		expect(layout.chargers[floor.east]).toEqual({ x: 9, z: floor.primaryRow });
		for (const c of layout.chargers) expect(zoneAt(layout, c)).toBe('charger');
	});

	it('leaves the corners and the rest of the side columns blocked, and the inside open', () => {
		expect(zoneAt(layout, { x: 0, z: 0 })).toBe('blocked');
		expect(zoneAt(layout, { x: 0, z: 1 })).toBe('blocked');
		expect(zoneAt(layout, { x: 9, z: 7 })).toBe('blocked');
		const open = layout.zones.filter((z) => z === 'storage').length;
		expect(open).toBe(congestionInterior(10, 8));
		expect(congestionRobots(layout)).toBe(open - 2 + 1);
		expect(layout.pods).toEqual([]);
		expect(layout.stations).toEqual([]);
	});

	it('connects every charger to every other on an empty floor, both ways', () => {
		for (const from of layout.chargers) {
			const seen = reachable(layout, from);
			for (const to of layout.chargers) expect(seen.has(cellIndex(layout, to))).toBe(true);
		}
	});

	it('never lets a robot leave into a blocked cell or off the floor', () => {
		layout.zones.forEach((_, i) => {
			const c = { x: i % layout.width, z: Math.floor(i / layout.width) };
			DIRECTIONS.forEach(({ dx, dz }, dir) => {
				if (!hasWay(layout, c, dir)) return;
				const z = zoneAt(layout, { x: c.x + dx, z: c.z + dz });
				expect(z === undefined || z === 'blocked').toBe(false);
			});
		});
	});

	it('is deterministic', () => {
		expect(generateCongestion({ width: 10, depth: 8, cellSize: 1, freeCells: 2 })).toEqual(layout);
	});
});

describe('congestionProblem', () => {
	it('accepts the presets', () => {
		for (const p of CONGESTION_PRESETS) expect(congestionProblem(congestionPresetOptions(p))).toBeNull();
	});

	it('names the field at fault', () => {
		expect(congestionProblem({ width: 4, depth: 10, cellSize: 1, freeCells: 1 })?.key).toBe('width');
		expect(congestionProblem({ width: 10, depth: 41, cellSize: 1, freeCells: 1 })?.key).toBe('depth');
		expect(congestionProblem({ width: 10, depth: 10, cellSize: 0, freeCells: 1 })?.key).toBe('cellSize');
		expect(congestionProblem({ width: 10, depth: 10, cellSize: 1, freeCells: 0 })?.key).toBe('freeCells');
		// A 5 × 5 floor has 9 open cells, so at most 8 may be free (one robot besides the primary).
		expect(congestionProblem({ width: 5, depth: 5, cellSize: 1, freeCells: 9 })?.key).toBe('freeCells');
		expect(() => generateCongestion({ width: 5, depth: 5, cellSize: 1, freeCells: 9 })).toThrow(RangeError);
	});
});
