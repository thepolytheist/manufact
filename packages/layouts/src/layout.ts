/**
 * Grid layout model for a tote goods-to-person warehouse, and its generator.
 *
 * The floor is a grid of square cells, row-major: index = z * width + x, with z = 0 the north
 * edge. Every cell has one zone. Robots drive on highway, queue, station and charger cells, and
 * (when not carrying a pod) underneath pods in storage. Generation is deterministic: the same
 * options always give the same layout, so it needs no random numbers.
 */

export type Zone = 'storage' | 'highway' | 'queue' | 'station' | 'charger' | 'packShip' | 'blocked';

export interface Cell {
	x: number;
	z: number;
}

export interface StationSpot {
	/** Where the robot stops to present a pod face to the picker. */
	cell: Cell;
	/** Waiting cells, from the highway end to the station. */
	queue: Cell[];
}

export interface Layout {
	width: number;
	depth: number;
	/** Edge length of one cell, in metres. */
	cellSize: number;
	/** One zone per cell, row-major (`z * width + x`). */
	zones: Zone[];
	/** Home cells of the pods, in row-major order. */
	pods: Cell[];
	stations: StationSpot[];
	chargers: Cell[];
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
function spread(count: number, from: number, to: number): number[] {
	return Array.from({ length: count }, (_, i) => Math.round(from + ((i + 1) * (to - from)) / (count + 1)));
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
	const { width, depth, cellSize, podDensity, stations, chargers } = opts;
	if (!Number.isInteger(width) || !Number.isInteger(depth) || width < 12 || depth < 12) {
		throw new RangeError(`layout must be at least 12 x 12 cells, got ${width} x ${depth}`);
	}
	if (!(podDensity > 0 && podDensity <= 1)) throw new RangeError(`podDensity must be in (0, 1], got ${podDensity}`);
	if (!(cellSize > 0)) throw new RangeError(`cellSize must be positive, got ${cellSize}`);
	const stationWidth = width - PACK_SHIP_COLS - 2;
	if (!Number.isInteger(stations) || stations < 1 || stations * 2 > stationWidth) {
		throw new RangeError(`stations must be between 1 and ${Math.floor(stationWidth / 2)} for width ${width}, got ${stations}`);
	}
	if (!Number.isInteger(chargers) || chargers < 1 || chargers > width - 2) {
		throw new RangeError(`chargers must be between 1 and ${width - 2} for width ${width}, got ${chargers}`);
	}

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

	const stationSpots: StationSpot[] = spread(stations, 0, stationWidth).map((x) => {
		const queue = Array.from({ length: QUEUE_CELLS }, (_, i) => ({ x, z: southHighwayRow + 1 + i }));
		const cell = { x, z: depth - 1 };
		for (const q of queue) set(q.x, q.z, 'queue');
		set(cell.x, cell.z, 'station');
		return { cell, queue };
	});

	for (let z = southHighwayRow + 1; z < depth; z++) {
		for (let x = width - PACK_SHIP_COLS; x < width; x++) set(x, z, 'packShip');
	}

	return { width, depth, cellSize, zones, pods, stations: stationSpots, chargers: chargerCells };
}

/** Zones a robot can drive on while carrying a pod. Storage cells are only entered to pick up or drop a pod. */
const DRIVABLE: ReadonlySet<Zone> = new Set(['highway', 'queue', 'station', 'charger']);

const NEIGHBOURS = [
	[1, 0],
	[-1, 0],
	[0, 1],
	[0, -1]
] as const;

/**
 * Checks that robots can do their jobs: every station, charger and pod must be reachable over
 * drivable cells from the first station. Returns a list of problems; empty means valid.
 */
export function validateLayout(layout: Layout): string[] {
	const problems: string[] = [];
	if (layout.zones.length !== layout.width * layout.depth) problems.push('zones does not match width x depth');
	const start = layout.stations[0]?.cell;
	if (!start) return [...problems, 'layout has no stations'];

	const reached = new Uint8Array(layout.width * layout.depth);
	const queue: Cell[] = [start];
	reached[cellIndex(layout, start)] = 1;
	while (queue.length > 0) {
		const c = queue.shift() as Cell;
		for (const [dx, dz] of NEIGHBOURS) {
			const n = { x: c.x + dx, z: c.z + dz };
			const zone = zoneAt(layout, n);
			if (zone === undefined || !DRIVABLE.has(zone) || reached[cellIndex(layout, n)]) continue;
			reached[cellIndex(layout, n)] = 1;
			queue.push(n);
		}
	}
	// Bounds first: an off-grid neighbour like (-1, z) would otherwise alias a cell on the row above.
	const isReached = (c: Cell) => zoneAt(layout, c) !== undefined && reached[cellIndex(layout, c)] === 1;
	const fmt = (c: Cell) => `(${c.x}, ${c.z})`;

	for (const s of layout.stations) {
		if (zoneAt(layout, s.cell) !== 'station') problems.push(`station ${fmt(s.cell)} is not a station cell`);
		if (!isReached(s.cell)) problems.push(`station ${fmt(s.cell)} is not connected to the first station`);
	}
	for (const c of layout.chargers) {
		if (zoneAt(layout, c) !== 'charger') problems.push(`charger ${fmt(c)} is not a charger cell`);
		if (!isReached(c)) problems.push(`charger ${fmt(c)} is unreachable`);
	}
	for (const p of layout.pods) {
		if (zoneAt(layout, p) !== 'storage') problems.push(`pod ${fmt(p)} is not on a storage cell`);
		if (!NEIGHBOURS.some(([dx, dz]) => isReached({ x: p.x + dx, z: p.z + dz }))) problems.push(`pod ${fmt(p)} has no reachable neighbour`);
	}
	return problems;
}
