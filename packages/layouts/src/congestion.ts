/**
 * The congestion demo floor: an open square packed with robots, for watching the planner work in
 * extreme congestion. There are no pods, stations or lanes; robots drive any way across the open
 * floor and shuttle between chargers on opposite sides.
 *
 *   z = 0          a row of chargers (corners blocked)
 *   z = 1 … D - 2  open floor; at the middle row (`primaryRow`) a charger at each end, x = 0 and x = W - 1
 *   z = D - 1      a row of chargers (corners blocked)
 *
 * The open floor is storage cells with no pods, so an empty robot may enter any of them and leave by
 * any side. Chargers are entered and left from the floor, and also connect to their neighbours along
 * the edge row. Like the other generators it is deterministic.
 */
import { type Cell, DIRECTIONS, FLOOR_LIMITS, type Layout, wayBit, type Zone } from './layout';

export interface CongestionOptions {
	width: number;
	depth: number;
	cellSize: number;
	/** Open-floor cells left without a robot at the start: every other one holds a robot. */
	freeCells: number;
}

/** The parts of a congestion floor. */
export interface CongestionFloor {
	/** The row the primary robot shuttles along, between the chargers at its west and east ends. */
	primaryRow: number;
	/** Open-floor cells left empty at the start. */
	freeCells: number;
	/** Indexes into `Layout.chargers`: the north row, the south row, then the west and east end of the primary row. */
	north: number[];
	south: number[];
	west: number;
	east: number;
}

/** Smallest side of a congestion floor, in cells: at least three open rows and columns. */
export const MIN_CONGESTION_CELLS = 5;
/** Largest side: the floor is packed with robots, so it is kept small enough to run. */
export const MAX_CONGESTION_CELLS = 40;
/** Open-floor cells of a floor this size. */
export const congestionInterior = (width: number, depth: number): number => (width - 2) * (depth - 2);

/** Robots on a congestion floor: one on every open cell but the free ones, plus the primary on its charger. */
export const congestionRobots = (layout: Pick<Layout, 'width' | 'depth' | 'congestion'>): number =>
	layout.congestion ? congestionInterior(layout.width, layout.depth) - layout.congestion.freeCells + 1 : 0;

/** Why `generateCongestion` would refuse these options, and which option is at fault; null if it wouldn't. */
export function congestionProblem(opts: CongestionOptions): { key: keyof CongestionOptions; problem: string } | null {
	const side = (key: 'width' | 'depth') => {
		const v = opts[key];
		return Number.isInteger(v) && v >= MIN_CONGESTION_CELLS && v <= MAX_CONGESTION_CELLS
			? null
			: { key, problem: `must be a whole number of cells in [${MIN_CONGESTION_CELLS}, ${MAX_CONGESTION_CELLS}], got ${v}` };
	};
	const bad = side('width') ?? side('depth');
	if (bad) return bad;
	if (!(opts.cellSize > 0 && opts.cellSize <= FLOOR_LIMITS.maxCellSize))
		return { key: 'cellSize', problem: `must be in (0, ${FLOOR_LIMITS.maxCellSize}] metres, got ${opts.cellSize}` };
	// At least one robot besides the primary; a sparse floor is useful for comparison with a packed one.
	const most = congestionInterior(opts.width, opts.depth) - 1;
	if (!Number.isInteger(opts.freeCells) || opts.freeCells < 1 || opts.freeCells > most)
		return { key: 'freeCells', problem: `must be a whole number in [1, ${most}] for this floor, got ${opts.freeCells}` };
	return null;
}

/** Generates a congestion demo floor; see the file comment for its plan. */
export function generateCongestion(opts: CongestionOptions): Layout {
	const problem = congestionProblem(opts);
	if (problem) throw new RangeError(`${problem.key} ${problem.problem}`);
	const { width, depth, cellSize } = opts;
	const zones: Zone[] = new Array(width * depth).fill('blocked');
	const primaryRow = Math.floor(depth / 2);
	const set = (x: number, z: number, zone: Zone) => {
		zones[z * width + x] = zone;
	};
	for (let z = 1; z < depth - 1; z++) for (let x = 1; x < width - 1; x++) set(x, z, 'storage');
	const north: Cell[] = [];
	const south: Cell[] = [];
	for (let x = 1; x < width - 1; x++) {
		north.push({ x, z: 0 });
		south.push({ x, z: depth - 1 });
	}
	const west = { x: 0, z: primaryRow };
	const east = { x: width - 1, z: primaryRow };
	const chargers = [...north, ...south, west, east];
	for (const c of chargers) set(c.x, c.z, 'charger');

	// Every drivable cell may move into any neighbouring drivable cell.
	const open = (x: number, z: number) => x >= 0 && z >= 0 && x < width && z < depth && zones[z * width + x] !== 'blocked';
	const ways = zones.map((zone, i) => {
		if (zone === 'blocked') return 0;
		const x = i % width;
		const z = Math.floor(i / width);
		return DIRECTIONS.reduce((bits, { dx, dz }, dir) => (open(x + dx, z + dz) ? bits | wayBit(dir) : bits), 0);
	});

	const n = north.length;
	return {
		width,
		depth,
		cellSize,
		zones,
		ways,
		pods: [],
		stations: [],
		chargers,
		congestion: {
			primaryRow,
			freeCells: opts.freeCells,
			north: north.map((_, i) => i),
			south: south.map((_, i) => n + i),
			west: 2 * n,
			east: 2 * n + 1
		}
	};
}

export type CongestionPreset = 'packed' | 'small';

const PRESETS: Record<CongestionPreset, CongestionOptions> = {
	packed: { width: 14, depth: 14, cellSize: 1.2, freeCells: 2 },
	small: { width: 9, depth: 9, cellSize: 1.2, freeCells: 2 }
};

export const CONGESTION_PRESETS = Object.keys(PRESETS) as CongestionPreset[];

/** Generator options for a congestion preset. Returns a copy. */
export function congestionPresetOptions(preset: CongestionPreset): CongestionOptions {
	return { ...PRESETS[preset] };
}
