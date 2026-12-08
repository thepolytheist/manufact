/**
 * Grid layout model for a tote goods-to-person warehouse, and its generator.
 *
 * The floor is a grid of square cells, row-major: index = z * width + x, with z = 0 the north
 * edge. Every cell has one zone. Robots drive on highway, queue, station and charger cells, and
 * (when not carrying a pod) underneath pods in storage. Generation is deterministic: the same
 * options always give the same layout, so it needs no random numbers.
 */

import type { CongestionFloor } from './congestion';

/**
 * What a cell is. `dock` (a dock door, where trailers load and unload) and `buffer` (the case
 * buffer, which forklifts can't enter) only appear on pallet floors (see pallet.ts).
 */
export type Zone = 'storage' | 'highway' | 'queue' | 'station' | 'charger' | 'packShip' | 'blocked' | 'dock' | 'buffer';

/** Directions as offsets, indexed by heading: 0 north (−z), 1 east (+x), 2 south (+z), 3 west (−x). */
export const DIRECTIONS = [
	{ dx: 0, dz: -1 },
	{ dx: 1, dz: 0 },
	{ dx: 0, dz: 1 },
	{ dx: -1, dz: 0 }
] as const;

/** Bit for each direction in `Layout.ways`, indexed like `DIRECTIONS`. */
export const WAY = { north: 1, east: 2, south: 4, west: 8 } as const;
export const wayBit = (dir: number): number => 1 << dir;

export interface Cell {
	x: number;
	z: number;
}

export interface StationSpot {
	/** Where the robot stops to present a pod face to the picker. */
	cell: Cell;
	/** Waiting cells, from the highway end to the station. */
	queue: Cell[];
	/** Cells from the station back to the highway. */
	exit: Cell[];
}

/**
 * A floor plan. Treat a layout as immutable once built: the sim caches what it derives from one
 * (parking spots, the movement graph) per layout object, so editing its arrays in place would
 * leave those caches stale. To change a floor, build a new layout.
 */
export interface Layout {
	width: number;
	depth: number;
	/** Edge length of one cell, in metres. */
	cellSize: number;
	/** One zone per cell, row-major (`z * width + x`). */
	zones: Zone[];
	/**
	 * Per cell, the directions a robot may leave it by: a bitmask of `WAY` bits. Highway cells
	 * follow their lanes (both lanes where two cross) and may also turn into a neighbouring
	 * storage or charger cell; storage cells may move any way; queues run toward the station.
	 * Whether the target cell can be entered at all (e.g. storage while carrying a pod) is up to the robot.
	 */
	ways: number[];
	/** Home cells of the pods, in row-major order. */
	pods: Cell[];
	stations: StationSpot[];
	chargers: Cell[];
	/** Pallet floors only: which of `stations` are docks and cell stations, and where the case buffer is. */
	pallet?: PalletFloor;
	/** Congestion demo floors only: the primary robot's row, the empty cells and which chargers are on which side. */
	congestion?: CongestionFloor;
}

/**
 * The parts of a pallet floor. `stations` lists, in this order, the inbound docks, the outbound
 * docks, the depalletizers and the palletizers; the counts here say how many of each.
 */
export interface PalletFloor {
	inboundDocks: number;
	outboundDocks: number;
	depalletizers: number;
	palletizers: number;
	/** The case buffer: a block of `buffer` cells, its north-west corner at (x, z). */
	buffer: { x: number; z: number; width: number; depth: number };
}

export interface ToteG2POptions {
	width: number;
	depth: number;
	cellSize: number;
	/** Fraction of storage cells that hold a pod at the start, in (0, 1]. The rest are free slots. */
	podDensity: number;
	stations: number;
	chargers: number;
}

/** Rows of pods between cross aisles. Blocks are two pods wide, so every pod touches an aisle. */
const BLOCK_ROWS = 4;
/** Queue length in front of each station. */
const QUEUE_CELLS = 2;
/** Rows at the south edge: the highway, the queue rows, then the station row. */
const SOUTH_ROWS = 2 + QUEUE_CELLS;
/** Columns at the east edge given to pack-out and shipping. */
const PACK_SHIP_COLS = 3;

export const cellIndex = (layout: Pick<Layout, 'width'>, { x, z }: Cell): number => z * layout.width + x;

export function zoneAt(layout: Layout, cell: Cell): Zone | undefined {
	if (cell.x < 0 || cell.z < 0 || cell.x >= layout.width || cell.z >= layout.depth) return undefined;
	return layout.zones[cellIndex(layout, cell)];
}

/** `count` positions spread evenly over [from, to]. */
export function spread(count: number, from: number, to: number): number[] {
	return Array.from({ length: count }, (_, i) => Math.round(from + ((i + 1) * (to - from)) / (count + 1)));
}

/** Largest and smallest floor the generator builds, in cells per side. */
export const FLOOR_LIMITS = { minCells: 12, maxCells: 400, maxCellSize: 5 } as const;

/** Most pick stations a floor `width` cells wide has room for: each uses two columns, kept two apart. */
export const maxStations = (width: number): number => Math.floor((width - PACK_SHIP_COLS - 2) / 2) - 1;

/** Most chargers a floor `width` cells wide has room for, along its north edge. */
export const maxChargers = (width: number): number => width - 2;

/** Why `generateToteG2P` would refuse these options, and which option is at fault; null if it wouldn't. */
export function toteG2PProblem(opts: ToteG2POptions): { key: keyof ToteG2POptions; problem: string } | null {
	const { minCells, maxCells, maxCellSize } = FLOOR_LIMITS;
	for (const key of ['width', 'depth'] as const) {
		const v = opts[key];
		if (!Number.isInteger(v) || v < minCells || v > maxCells)
			return { key, problem: `must be a whole number of cells in [${minCells}, ${maxCells}], got ${v}` };
	}
	if (!(opts.cellSize > 0 && opts.cellSize <= maxCellSize))
		return { key: 'cellSize', problem: `must be in (0, ${maxCellSize}] metres, got ${opts.cellSize}` };
	if (!(opts.podDensity > 0 && opts.podDensity <= 1)) return { key: 'podDensity', problem: `must be in (0, 1], got ${opts.podDensity}` };
	const stations = maxStations(opts.width);
	if (!Number.isInteger(opts.stations) || opts.stations < 1 || opts.stations > stations) {
		return { key: 'stations', problem: `must be between 1 and ${stations} for width ${opts.width}, got ${opts.stations}` };
	}
	const chargers = maxChargers(opts.width);
	if (!Number.isInteger(opts.chargers) || opts.chargers < 1 || opts.chargers > chargers) {
		return { key: 'chargers', problem: `must be between 1 and ${chargers} for width ${opts.width}, got ${opts.chargers}` };
	}
	return null;
}

/**
 * Generates a tote G2P floor:
 * - north edge: chargers, with a highway row below them;
 * - middle: storage blocks two pods wide and four deep, separated by one-cell aisles;
 * - a highway ring around the storage area;
 * - south edge: a highway row, then a queue lane and a pick station per station;
 * - south-east corner: pack-out and shipping.
 */
export function generateToteG2P(opts: ToteG2POptions): Layout {
	const problem = toteG2PProblem(opts);
	if (problem) throw new RangeError(`${problem.key} ${problem.problem}`);
	const { width, depth, cellSize, podDensity, stations, chargers } = opts;
	const stationWidth = width - PACK_SHIP_COLS - 2;

	const zones: Zone[] = new Array(width * depth).fill('blocked');
	const set = (x: number, z: number, zone: Zone) => {
		zones[z * width + x] = zone;
	};
	const firstStorageRow = 2;
	const southHighwayRow = depth - SOUTH_ROWS;
	const lastStorageRow = southHighwayRow - 2;

	// Highway ring around the storage area and the row above the queues.
	for (let x = 0; x < width; x++) {
		set(x, 1, 'highway');
		set(x, southHighwayRow, 'highway');
	}
	for (let z = 1; z <= southHighwayRow; z++) {
		set(0, z, 'highway');
		set(width - 1, z, 'highway');
	}

	// Storage: two columns of pods then one aisle; BLOCK_ROWS rows of pods then a cross aisle.
	const storage: Cell[] = [];
	for (let z = firstStorageRow; z <= lastStorageRow + 1; z++) {
		for (let x = 1; x < width - 1; x++) {
			const aisleColumn = (x - 1) % 3 === 2;
			const crossAisle = (z - firstStorageRow) % (BLOCK_ROWS + 1) === BLOCK_ROWS || z > lastStorageRow;
			if (aisleColumn || crossAisle) set(x, z, 'highway');
			else {
				set(x, z, 'storage');
				storage.push({ x, z });
			}
		}
	}
	// Spread pods evenly over the storage cells: cell i holds a pod when the running total crosses an integer.
	const pods = storage.filter((_, i) => Math.floor((i + 1) * podDensity) > Math.floor(i * podDensity));

	const chargerCells = spread(chargers, 0, width - 1).map((x) => ({ x, z: 0 }));
	for (const c of chargerCells) set(c.x, c.z, 'charger');

	const ways: number[] = new Array(width * depth).fill(0);
	const allow = (x: number, z: number, dir: number) => {
		ways[z * width + x] = (ways[z * width + x] as number) | wayBit(dir);
	};

	// A U-turn per station: south down the queue at column x, east out of the station, north up the exit at x + 1.
	const stationSpots: StationSpot[] = spread(stations, 0, stationWidth).map((x) => {
		const queue = Array.from({ length: QUEUE_CELLS }, (_, i) => ({ x, z: southHighwayRow + 1 + i }));
		const cell = { x, z: depth - 1 };
		const exit = Array.from({ length: QUEUE_CELLS + 1 }, (_, i) => ({ x: x + 1, z: depth - 1 - i }));
		for (const q of [...queue, ...exit]) set(q.x, q.z, 'queue');
		set(cell.x, cell.z, 'station');
		allow(x, southHighwayRow, 2);
		for (const q of queue) allow(q.x, q.z, 2);
		allow(cell.x, cell.z, 1);
		for (const e of exit) allow(e.x, e.z, 0);
		return { cell, queue, exit };
	});

	for (let z = southHighwayRow + 1; z < depth; z++) {
		for (let x = width - PACK_SHIP_COLS; x < width; x++) set(x, z, 'packShip');
	}

	// Lanes. The ring runs counter-clockwise (seen from above, north up); inner lanes alternate.
	const lanes: { cells: Cell[]; dir: number }[] = [];
	const row = (z: number, dir: number) => lanes.push({ cells: Array.from({ length: width }, (_, x) => ({ x, z })), dir });
	const column = (x: number, dir: number) =>
		lanes.push({ cells: Array.from({ length: southHighwayRow }, (_, i) => ({ x, z: i + 1 })), dir });
	row(1, 3);
	row(southHighwayRow, 1);
	column(0, 2);
	column(width - 1, 0);
	let inner = 0;
	for (let x = 1; x < width - 1; x++) if (zones[firstStorageRow * width + x] === 'highway') column(x, inner++ % 2 === 0 ? 2 : 0);
	inner = 0;
	for (let z = firstStorageRow; z < southHighwayRow; z++) if (zones[z * width + 1] === 'highway') row(z, inner++ % 2 === 0 ? 1 : 3);
	for (const lane of lanes) {
		const { dx, dz } = DIRECTIONS[lane.dir]!;
		for (const c of lane.cells) {
			const inLane = lane.cells.some((o) => o.x === c.x + dx && o.z === c.z + dz);
			if (inLane) allow(c.x, c.z, lane.dir);
		}
	}

	const layout: Layout = { width, depth, cellSize, zones, ways, pods, stations: stationSpots, chargers: chargerCells };
	addSideWays(layout);
	return layout;
}

/**
 * Adds the moves that aren't lanes: highway into a neighbouring storage or charger cell, storage
 * to neighbouring storage or highway, and a charger back to its highway. The generator and
 * `parseLayout` both use it.
 */
export function addSideWays(layout: Layout): void {
	const { width, zones, ways } = layout;
	zones.forEach((zone, i) => {
		const x = i % width;
		const z = Math.floor(i / width);
		DIRECTIONS.forEach(({ dx, dz }, dir) => {
			const next = zoneAt(layout, { x: x + dx, z: z + dz });
			const side =
				(zone === 'highway' && (next === 'storage' || next === 'charger')) ||
				(zone === 'storage' && (next === 'storage' || next === 'highway')) ||
				(zone === 'charger' && next === 'highway');
			if (side) ways[i] = (ways[i] as number) | wayBit(dir);
		});
	});
}

/**
 * Builds a layout from text, for tests and hand-made floors. Each cell is two characters: a zone
 * letter and a direction.
 * - Zones: `H` highway, `S` storage, `P` storage holding a pod, `C` charger, `Q` queue, `T` station,
 *   `K` pack/ship, `X` blocked.
 * - Directions: `^ > v <` for one way, `+` for all four, `.` for none. Side moves are added as in
 *   the generator. A station's queue is the chain of `Q` cells leading into it; its exit is the
 *   chain leading out of it.
 */
export function parseLayout(text: string, cellSize = 1): Layout {
	const rows = text
		.split('\n')
		.map((r) => r.trim())
		.filter((r) => r !== '');
	const depth = rows.length;
	const width = (rows[0]?.length ?? 0) / 2;
	const zoneOf: Record<string, Zone> = {
		H: 'highway',
		S: 'storage',
		P: 'storage',
		C: 'charger',
		Q: 'queue',
		T: 'station',
		K: 'packShip',
		X: 'blocked'
	};
	const dirOf: Record<string, number> = { '^': 1, '>': 2, v: 4, '<': 8, '+': 15, '.': 0 };
	const zones: Zone[] = [];
	const ways: number[] = [];
	const pods: Cell[] = [];
	const chargers: Cell[] = [];
	const stationCells: Cell[] = [];
	rows.forEach((r, z) => {
		if (r.length !== width * 2) throw new RangeError(`row ${z} has ${r.length / 2} cells, expected ${width}`);
		for (let x = 0; x < width; x++) {
			const letter = r[x * 2] as string;
			const arrow = r[x * 2 + 1] as string;
			const zone = zoneOf[letter];
			const way = dirOf[arrow];
			if (zone === undefined || way === undefined) throw new RangeError(`bad cell "${letter}${arrow}" at (${x}, ${z})`);
			zones.push(zone);
			ways.push(way);
			if (letter === 'P') pods.push({ x, z });
			if (letter === 'C') chargers.push({ x, z });
			if (letter === 'T') stationCells.push({ x, z });
		}
	});
	const layout: Layout = { width, depth, cellSize, zones, ways, pods, stations: [], chargers };
	addSideWays(layout);
	const leads = (from: Cell, to: Cell) =>
		DIRECTIONS.some(
			({ dx, dz }, dir) => from.x + dx === to.x && from.z + dz === to.z && (ways[cellIndex(layout, from)]! & wayBit(dir)) !== 0
		);
	const neighbours = (c: Cell) => DIRECTIONS.map(({ dx, dz }) => ({ x: c.x + dx, z: c.z + dz }));
	layout.stations = stationCells.map((cell) => {
		const queue: Cell[] = [];
		for (let at = cell; ; ) {
			const prev = neighbours(at).find(
				(n) => zoneAt(layout, n) === 'queue' && leads(n, at) && !queue.some((q) => q.x === n.x && q.z === n.z)
			);
			if (!prev) break;
			queue.unshift(prev);
			at = prev;
		}
		const exit: Cell[] = [];
		for (let at = cell; ; ) {
			const next = neighbours(at).find(
				(n) => zoneAt(layout, n) === 'queue' && leads(at, n) && !exit.some((q) => q.x === n.x && q.z === n.z)
			);
			if (!next) break;
			exit.push(next);
			at = next;
		}
		return { cell, queue, exit };
	});
	return layout;
}

/** Zones a robot can drive on while carrying a pod. Storage cells are only entered to pick up or drop a pod. */
export const DRIVABLE: ReadonlySet<Zone> = new Set(['highway', 'queue', 'station', 'charger', 'dock']);

/** Cells reachable from `start` over drivable cells, following `ways` forwards (or backwards when `reverse`). */
function reach(layout: Layout, start: Cell, reverse: boolean): Uint8Array {
	const reached = new Uint8Array(layout.width * layout.depth);
	const queue: Cell[] = [start];
	reached[cellIndex(layout, start)] = 1;
	for (let head = 0; head < queue.length; head++) {
		const c = queue[head] as Cell;
		DIRECTIONS.forEach(({ dx, dz }, dir) => {
			const n = { x: c.x + dx, z: c.z + dz };
			const zone = zoneAt(layout, n);
			if (zone === undefined || !DRIVABLE.has(zone) || reached[cellIndex(layout, n)]) return;
			// Forwards: c may move to n. Backwards: n may move to c (the opposite direction).
			const ok = reverse ? hasWay(layout, n, (dir + 2) % 4) : hasWay(layout, c, dir);
			if (!ok) return;
			reached[cellIndex(layout, n)] = 1;
			queue.push(n);
		});
	}
	return reached;
}

/** True if a robot may leave `cell` heading `dir`. */
export function hasWay(layout: Layout, cell: Cell, dir: number): boolean {
	return ((layout.ways[cellIndex(layout, cell)] ?? 0) & wayBit(dir)) !== 0;
}

/**
 * Checks that robots can do their jobs. Carrying a pod, a robot must be able to get from any
 * drivable cell to any other along the lanes (the drivable network is strongly connected), and
 * every pod's home must have a way in and a way out. Returns a list of problems; empty means valid.
 */
export function validateLayout(layout: Layout): string[] {
	const problems: string[] = [];
	if (layout.zones.length !== layout.width * layout.depth) problems.push('zones does not match width x depth');
	if (layout.ways.length !== layout.width * layout.depth) problems.push('ways does not match width x depth');
	const start = layout.stations[0]?.cell;
	if (!start) return [...problems, 'layout has no stations'];

	const from = reach(layout, start, false);
	const to = reach(layout, start, true);
	// Bounds first: an off-grid neighbour like (-1, z) would otherwise alias a cell on the row above.
	const connected = (c: Cell) => zoneAt(layout, c) !== undefined && from[cellIndex(layout, c)] === 1 && to[cellIndex(layout, c)] === 1;
	const fmt = (c: Cell) => `(${c.x}, ${c.z})`;

	for (const s of layout.stations) {
		const zone = zoneAt(layout, s.cell);
		if (zone !== 'station' && zone !== 'dock') problems.push(`station ${fmt(s.cell)} is not a station cell`);
		if (!connected(s.cell)) problems.push(`station ${fmt(s.cell)} is not connected to the first station`);
	}
	for (const c of layout.chargers) {
		if (zoneAt(layout, c) !== 'charger') problems.push(`charger ${fmt(c)} is not a charger cell`);
		if (!connected(c)) problems.push(`charger ${fmt(c)} is unreachable`);
	}
	const stranded: Cell[] = [];
	layout.zones.forEach((zone, i) => {
		const c = { x: i % layout.width, z: Math.floor(i / layout.width) };
		if (DRIVABLE.has(zone) && !connected(c)) stranded.push(c);
	});
	if (stranded.length > 0) {
		problems.push(`${stranded.length} drivable cell(s) are not connected both ways, first ${fmt(stranded[0] as Cell)}`);
	}
	for (const p of layout.pods) {
		if (zoneAt(layout, p) !== 'storage') problems.push(`pod ${fmt(p)} is not on a storage cell`);
		const around = DIRECTIONS.map(({ dx, dz }, dir) => ({ n: { x: p.x + dx, z: p.z + dz }, dir }));
		const wayIn = around.some(({ n, dir }) => connected(n) && hasWay(layout, n, (dir + 2) % 4));
		const wayOut = around.some(({ n, dir }) => connected(n) && hasWay(layout, p, dir));
		if (!wayIn || !wayOut) problems.push(`pod ${fmt(p)} has no way ${wayIn ? 'out' : 'in'}`);
	}
	return problems;
}
