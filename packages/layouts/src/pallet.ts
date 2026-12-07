/**
 * The pallet shipping floor: a cross-dock with a case buffer. Trailers back onto dock doors along
 * the south wall (inbound to the west, outbound to the east); forklifts carry inbound pallets to
 * depalletizers and finished pallets from palletizers to outbound docks. The depalletizers and
 * palletizers stand along the north wall; an overhead conveyor (drawn, not a floor zone) carries
 * cases from the depalletizers to the case buffer in the middle of the floor and on to the
 * palletizers. Forklifts drive a highway ring between them, and park and charge beside it.
 *
 *   z = 0        depalletizers and palletizers, each a U-shaped pocket entered from the north highway
 *   z = 1, 2     their queue and exit lanes
 *   z = 3        north highway (westbound)
 *   z = 4        parking, with the chargers
 *   z = 5 …      the case buffer, with a parking column down each side
 *   z = D - 5    parking
 *   z = D - 4    south highway (eastbound)
 *   z = D - 3, 2 dock queue and exit lanes
 *   z = D - 1    dock doors
 *
 * Like the tote generator, it is deterministic: the same options always give the same floor.
 */
import { addSideWays, type Cell, DIRECTIONS, FLOOR_LIMITS, type Layout, type StationSpot, spread, wayBit, type Zone } from './layout';

export interface PalletShipOptions {
	width: number;
	depth: number;
	cellSize: number;
	inboundDocks: number;
	outboundDocks: number;
	depalletizers: number;
	palletizers: number;
	chargers: number;
}

/** Queue length in front of each dock and cell station. */
const QUEUE_CELLS = 2;
/** Rows above the north highway: the station row and its queue. */
const NORTH_ROWS = 1 + QUEUE_CELLS;
/** Fewest rows a pallet floor can have: stations, highways, parking, one buffer row, docks. */
export const MIN_PALLET_DEPTH = 2 * (NORTH_ROWS + 1) + 3;

/** Most U-shaped pockets (docks, or cell stations) a floor `width` cells wide has room for along one wall. */
export const maxPockets = (width: number): number => Math.floor((width - 2) / 2) - 1;

/** Why `generatePalletShip` would refuse these options, and which option is at fault; null if it wouldn't. */
export function palletShipProblem(opts: PalletShipOptions): { key: keyof PalletShipOptions; problem: string } | null {
	const { minCells, maxCells, maxCellSize } = FLOOR_LIMITS;
	if (!Number.isInteger(opts.width) || opts.width < minCells || opts.width > maxCells)
		return { key: 'width', problem: `must be a whole number of cells in [${minCells}, ${maxCells}], got ${opts.width}` };
	const minDepth = Math.max(minCells, MIN_PALLET_DEPTH);
	if (!Number.isInteger(opts.depth) || opts.depth < minDepth || opts.depth > maxCells)
		return { key: 'depth', problem: `must be a whole number of cells in [${minDepth}, ${maxCells}], got ${opts.depth}` };
	if (!(opts.cellSize > 0 && opts.cellSize <= maxCellSize))
		return { key: 'cellSize', problem: `must be in (0, ${maxCellSize}] metres, got ${opts.cellSize}` };
	const pockets = maxPockets(opts.width);
	const count = (key: keyof PalletShipOptions) => {
		const v = opts[key];
		return Number.isInteger(v) && v >= 1 ? null : { key, problem: `must be a whole number, at least 1, got ${v}` };
	};
	for (const key of ['inboundDocks', 'outboundDocks', 'depalletizers', 'palletizers', 'chargers'] as const) {
		const problem = count(key);
		if (problem) return problem;
	}
	if (opts.inboundDocks + opts.outboundDocks > pockets)
		return { key: 'outboundDocks', problem: `inbound and outbound docks together must be at most ${pockets} for width ${opts.width}` };
	if (opts.depalletizers + opts.palletizers > pockets)
		return { key: 'palletizers', problem: `depalletizers and palletizers together must be at most ${pockets} for width ${opts.width}` };
	if (opts.chargers > opts.width - 2) return { key: 'chargers', problem: `must be at most ${opts.width - 2} for width ${opts.width}` };
	return null;
}

/** Generates a pallet shipping floor; see the file comment for its plan. */
export function generatePalletShip(opts: PalletShipOptions): Layout {
	const problem = palletShipProblem(opts);
	if (problem) throw new RangeError(`${problem.key} ${problem.problem}`);
	const { width, depth, cellSize, chargers } = opts;
	const zones: Zone[] = new Array(width * depth).fill('blocked');
	const ways: number[] = new Array(width * depth).fill(0);
	const set = (x: number, z: number, zone: Zone) => {
		zones[z * width + x] = zone;
	};
	const allow = (x: number, z: number, dir: number) => {
		ways[z * width + x] = (ways[z * width + x] as number) | wayBit(dir);
	};
	const north = NORTH_ROWS;
	const south = depth - 1 - NORTH_ROWS;

	// Highway ring; parking rows inside it; the buffer between them, with a parking column each side.
	for (let x = 0; x < width; x++) {
		set(x, north, 'highway');
		set(x, south, 'highway');
	}
	for (let z = north; z <= south; z++) {
		set(0, z, 'highway');
		set(width - 1, z, 'highway');
	}
	for (let z = north + 1; z < south; z++) {
		for (let x = 1; x < width - 1; x++) {
			const edge = z === north + 1 || z === south - 1 || x === 1 || x === width - 2;
			set(x, z, edge ? 'storage' : 'buffer');
		}
	}
	const chargerCells = spread(chargers, 0, width - 1).map((x) => ({ x, z: north + 1 }));
	for (const c of chargerCells) set(c.x, c.z, 'charger');

	// U-shaped pockets: into the queue at column x, out of the station or dock east, back along x + 1.
	const pocket = (x: number, side: 'north' | 'south', zone: Zone): StationSpot => {
		const sign = side === 'north' ? -1 : 1;
		const highway = side === 'north' ? north : south;
		const inward = side === 'north' ? 0 : 2;
		const queue = Array.from({ length: QUEUE_CELLS }, (_, i) => ({ x, z: highway + sign * (i + 1) }));
		const cell = { x, z: highway + sign * (QUEUE_CELLS + 1) };
		const exit = Array.from({ length: QUEUE_CELLS + 1 }, (_, i) => ({ x: x + 1, z: cell.z - sign * i }));
		for (const q of [...queue, ...exit]) set(q.x, q.z, 'queue');
		set(cell.x, cell.z, zone);
		allow(x, highway, inward);
		for (const q of queue) allow(q.x, q.z, inward);
		allow(cell.x, cell.z, 1);
		for (const e of exit) allow(e.x, e.z, (inward + 2) % 4);
		return { cell, queue, exit };
	};
	const docks = spread(opts.inboundDocks + opts.outboundDocks, 0, width - 2).map((x) => pocket(x, 'south', 'dock'));
	const cells = spread(opts.depalletizers + opts.palletizers, 0, width - 2).map((x) => pocket(x, 'north', 'station'));

	// Lanes: the ring runs counter-clockwise seen from above, as on the tote floor.
	const lanes: { cells: Cell[]; dir: number }[] = [
		{ cells: Array.from({ length: width }, (_, x) => ({ x, z: north })), dir: 3 },
		{ cells: Array.from({ length: width }, (_, x) => ({ x, z: south })), dir: 1 },
		{ cells: Array.from({ length: south - north + 1 }, (_, i) => ({ x: 0, z: north + i })), dir: 2 },
		{ cells: Array.from({ length: south - north + 1 }, (_, i) => ({ x: width - 1, z: north + i })), dir: 0 }
	];
	for (const lane of lanes) {
		const { dx, dz } = DIRECTIONS[lane.dir]!;
		for (const c of lane.cells) if (lane.cells.some((o) => o.x === c.x + dx && o.z === c.z + dz)) allow(c.x, c.z, lane.dir);
	}

	const layout: Layout = {
		width,
		depth,
		cellSize,
		zones,
		ways,
		pods: [],
		stations: [...docks, ...cells],
		chargers: chargerCells,
		pallet: {
			inboundDocks: opts.inboundDocks,
			outboundDocks: opts.outboundDocks,
			depalletizers: opts.depalletizers,
			palletizers: opts.palletizers,
			buffer: { x: 2, z: north + 2, width: width - 4, depth: south - north - 3 }
		}
	};
	addSideWays(layout);
	return layout;
}

export type PalletPreset = 'small' | 'medium';

const PRESETS: Record<PalletPreset, PalletShipOptions> = {
	small: { width: 24, depth: 14, cellSize: 1.5, inboundDocks: 3, outboundDocks: 3, depalletizers: 2, palletizers: 3, chargers: 4 },
	medium: { width: 40, depth: 20, cellSize: 1.5, inboundDocks: 5, outboundDocks: 6, depalletizers: 3, palletizers: 6, chargers: 8 }
};

export const PALLET_PRESETS = Object.keys(PRESETS) as PalletPreset[];

/** Generator options for a pallet preset. Returns a copy. */
export function palletPresetOptions(preset: PalletPreset): PalletShipOptions {
	return { ...PRESETS[preset] };
}
