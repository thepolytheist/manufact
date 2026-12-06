import { describe, expect, it } from 'vitest';
import { LAYOUT_PRESETS, presetLayout, presetOptions } from './index';
import {
	cellIndex,
	DIRECTIONS,
	generateToteG2P,
	hasWay,
	type Layout,
	maxStations,
	parseLayout,
	toteG2PProblem,
	validateLayout,
	type Zone,
	zoneAt
} from './layout';

/** Lane moves out of a cell: directions into highway, queue or station cells. One arrow, or '+' at a crossing. */
const lane = (l: Layout, x: number, z: number) => {
	const dirs = DIRECTIONS.flatMap(({ dx, dz }, dir) => {
		const next = zoneAt(l, { x: x + dx, z: z + dz });
		return hasWay(l, { x, z }, dir) && (next === 'highway' || next === 'queue' || next === 'station') ? [dir] : [];
	});
	return dirs.length === 1 ? '^>v<'[dirs[0]!] : dirs.length === 0 ? '?' : '+';
};

const render = (l: Layout) =>
	Array.from({ length: l.depth }, (_, z) =>
		Array.from({ length: l.width }, (_, x) => {
			const zone = zoneAt(l, { x, z });
			const pod = l.pods.some((p) => p.x === x && p.z === z);
			if (zone === 'highway' || zone === 'queue') return lane(l, x, z);
			return pod ? 'P' : { storage: '.', station: 'S', charger: 'C', packShip: '#', blocked: 'x' }[zone as string];
		}).join('')
	);

describe('generateToteG2P', () => {
	it.each(LAYOUT_PRESETS)('generates a valid %s preset', (preset) => {
		const layout = presetLayout(preset);
		const opts = presetOptions(preset);
		expect(validateLayout(layout)).toEqual([]);
		expect(layout.zones).toHaveLength(opts.width * opts.depth);
		expect(layout.stations).toHaveLength(opts.stations);
		expect(layout.chargers).toHaveLength(opts.chargers);
		expect(layout.pods.length).toBeGreaterThan(0);
	});

	it('is deterministic', () => {
		expect(presetLayout('medium')).toEqual(presetLayout('medium'));
	});

	it('draws the small preset as expected', () => {
		expect(render(presetLayout('small'))).toMatchInlineSnapshot(`
			[
			  "xxxxxCxxxCxxxxCxxxCxxxxx",
			  "v<<+<<<<<+<<<<<+<<<<<+<<",
			  "v.PvPP^P.vPP^PPv.P^PPvP^",
			  "v.PvPP^P.vPP^PPv.P^PPvP^",
			  "v.PvPP^P.vPP^PPv.P^PPvP^",
			  "v.PvPP^P.vPP^PPv.P^PPvP^",
			  "+>>+>>+>>+>>+>>+>>+>>+>^",
			  "v.PvPP^P.vPP^PPv.P^PPvP^",
			  "v.PvPP^P.vPP^PPv.P^PPvP^",
			  "v.PvPP^P.vPP^PPv.P^PPvP^",
			  "v.PvPP^P.vPP^PPv.P^PPvP^",
			  "v<<+<<+<<+<<+<<+<<+<<+<+",
			  ">>>>>>+>>>>>++>>>>+>>>>^",
			  "xxxxxxv^xxxxxv^xxxxxx###",
			  "xxxxxxv^xxxxxv^xxxxxx###",
			  "xxxxxxS^xxxxxS^xxxxxx###",
			]
		`);
	});

	it('honours pod density', () => {
		const opts = presetOptions('small');
		const full = generateToteG2P({ ...opts, podDensity: 1 });
		const half = generateToteG2P({ ...opts, podDensity: 0.5 });
		const storageCells = full.zones.filter((z) => z === 'storage').length;
		expect(full.pods).toHaveLength(storageCells);
		expect(half.pods).toHaveLength(storageCells / 2);
	});

	it('lists pods in row-major order', () => {
		const idx = presetLayout('small').pods.map((p) => cellIndex({ width: 24 }, p));
		expect(idx).toEqual([...idx].sort((a, b) => a - b));
	});

	it('rejects impossible options', () => {
		const opts = presetOptions('small');
		expect(() => generateToteG2P({ ...opts, width: 8 })).toThrow(RangeError);
		expect(() => generateToteG2P({ ...opts, podDensity: 0 })).toThrow(RangeError);
		expect(() => generateToteG2P({ ...opts, stations: 50 })).toThrow(RangeError);
		expect(() => generateToteG2P({ ...opts, chargers: 0 })).toThrow(RangeError);
	});
});

describe('validateLayout', () => {
	it('reports a pod walled in by blocked cells', () => {
		const layout = presetLayout('small');
		const pod = layout.pods[0]!;
		const zones = [...layout.zones];
		for (const [dx, dz] of [
			[1, 0],
			[-1, 0],
			[0, 1],
			[0, -1]
		] as const) {
			const n = { x: pod.x + dx, z: pod.z + dz };
			if (zoneAt(layout, n) !== undefined) zones[cellIndex(layout, n)] = 'blocked';
		}
		expect(validateLayout({ ...layout, zones })).toContain(`pod (${pod.x}, ${pod.z}) has no way in`);
	});

	it('does not let an off-grid neighbour alias a reachable cell on another row', () => {
		// 12 x 12, all blocked except a station at (11, 1) and a pod at (0, 2). Index (-1, 2) == index (11, 1).
		const zones: Zone[] = new Array(144).fill('blocked');
		zones[1 * 12 + 11] = 'station';
		zones[2 * 12 + 0] = 'storage';
		const layout: Layout = {
			width: 12,
			depth: 12,
			cellSize: 1,
			zones,
			ways: new Array(144).fill(15),
			pods: [{ x: 0, z: 2 }],
			stations: [{ cell: { x: 11, z: 1 }, queue: [], exit: [] }],
			chargers: []
		};
		expect(validateLayout(layout)).toEqual(['pod (0, 2) has no way in']);
	});

	it('reports a station cut off from the others', () => {
		const layout = presetLayout('small');
		const second = layout.stations[1]!;
		const zones = [...layout.zones];
		zones[cellIndex(layout, second.queue[0]!)] = 'blocked';
		expect(validateLayout({ ...layout, zones })).toContain(
			`station (${second.cell.x}, ${second.cell.z}) is not connected to the first station`
		);
	});

	it('reports a layout without stations', () => {
		expect(validateLayout({ ...presetLayout('small'), stations: [] })).toEqual(['layout has no stations']);
	});
});

/** A tiny one-way loop with one station U-turn, a charger and two pods. */
const LOOP = `
X.C.X.X.X.X.
HvH<H<H<H<H<
HvP.P.X.X.H^
H>H>H+H>H>H^
X.X.QvQ^X.X.
X.X.T>Q^X.X.
`;

describe('parseLayout', () => {
	const layout = parseLayout(LOOP);

	it('reads zones, pods, chargers and station chains', () => {
		expect(layout).toMatchObject({ width: 6, depth: 6 });
		expect(layout.pods).toEqual([
			{ x: 1, z: 2 },
			{ x: 2, z: 2 }
		]);
		expect(layout.chargers).toEqual([{ x: 1, z: 0 }]);
		expect(layout.stations).toEqual([
			{
				cell: { x: 2, z: 5 },
				queue: [{ x: 2, z: 4 }],
				exit: [
					{ x: 3, z: 5 },
					{ x: 3, z: 4 }
				]
			}
		]);
	});

	it('is a valid, strongly connected floor', () => {
		expect(validateLayout(layout)).toEqual([]);
	});

	it('keeps lanes one way and adds side moves into storage and chargers', () => {
		expect(hasWay(layout, { x: 2, z: 1 }, 3)).toBe(true);
		expect(hasWay(layout, { x: 2, z: 1 }, 1)).toBe(false);
		// Highway into the charger above it, and back out.
		expect(hasWay(layout, { x: 1, z: 1 }, 0)).toBe(true);
		expect(hasWay(layout, { x: 1, z: 0 }, 2)).toBe(true);
		// Into storage from beside it, around inside storage, and out again.
		expect(hasWay(layout, { x: 0, z: 2 }, 1)).toBe(true);
		expect(hasWay(layout, { x: 1, z: 2 }, 1)).toBe(true);
		expect(hasWay(layout, { x: 2, z: 2 }, 0)).toBe(true);
	});

	it('reports cells a one-way lane strands', () => {
		// Point the start of the bottom lane west, off the floor: the west column becomes a dead end.
		const broken = parseLayout(LOOP.replace('H>H>H+H>H>H^', 'H<H>H+H>H>H^'));
		expect(validateLayout(broken).some((p) => p.includes('not connected both ways'))).toBe(true);
	});

	it('rejects malformed text', () => {
		expect(() => parseLayout('H<H\nH<')).toThrow(RangeError);
		expect(() => parseLayout('Z<')).toThrow(RangeError);
	});
});

describe('generated lanes', () => {
	it.each(LAYOUT_PRESETS)('lets a robot carrying a pod drive between any two cells of the %s preset', (preset) => {
		const layout = presetLayout(preset);
		expect(validateLayout(layout)).toEqual([]);
	});

	it('runs the ring counter-clockwise', () => {
		const layout = presetLayout('small');
		const south = layout.depth - 4;
		expect(hasWay(layout, { x: 10, z: 1 }, 3)).toBe(true);
		expect(hasWay(layout, { x: 10, z: 1 }, 1)).toBe(false);
		expect(hasWay(layout, { x: 0, z: 5 }, 2)).toBe(true);
		expect(hasWay(layout, { x: 10, z: south }, 1)).toBe(true);
		expect(hasWay(layout, { x: layout.width - 1, z: 5 }, 0)).toBe(true);
	});

	it('turns each station into a U: in down the queue, out up the exit', () => {
		for (const { cell, queue, exit } of presetLayout('medium').stations) {
			expect(queue.every((q) => q.x === cell.x)).toBe(true);
			expect(exit.every((e) => e.x === cell.x + 1)).toBe(true);
		}
	});
});

describe('toteG2PProblem', () => {
	it('names the option at fault, with the limit the width allows', () => {
		const small = presetOptions('small');
		expect(toteG2PProblem(small)).toBeNull();
		expect(toteG2PProblem({ ...small, width: 8 })?.key).toBe('width');
		expect(toteG2PProblem({ ...small, depth: 500 })?.key).toBe('depth');
		expect(toteG2PProblem({ ...small, cellSize: 0 })?.key).toBe('cellSize');
		expect(toteG2PProblem({ ...small, stations: maxStations(24) + 1 })).toEqual({
			key: 'stations',
			problem: `must be between 1 and ${maxStations(24)} for width 24, got ${maxStations(24) + 1}`
		});
		expect(() => generateToteG2P({ ...small, stations: maxStations(24) })).not.toThrow();
	});
});
