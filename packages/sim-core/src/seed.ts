/**
 * Builds the starting world from a layout: stations, chargers, pods, robots, the SKU catalog
 * and the initial stock, slotted by SKU popularity.
 */
import type { Layout } from '@manufact/layouts';
import type { Pod, PodFace, World } from './model';
import { popularity } from './orders/popularity';
import type { Rng } from './rng';
import { kinematicsFrom } from './robots/kinematics';
import { type SimSettings, validateSettings } from './settings';
import { insert } from './store';
import { parkingSpots } from './tasks/spots';

const POD_FACES = 4;
/** Units in a full bin; seeding fills bins with 5 to this many, restocking fills them to it. */
export const FULL_BIN_QTY = 20;
const MIN_SEED_QTY = 5;

/** Why a layout can't take some settings, and the setting at fault (null when it is the layout itself). */
export interface SeedProblem {
	key: 'robots' | 'skus' | null;
	problem: string;
}

/**
 * Why `settings` can't be seeded on `layout`, or null if they can. Cheap: it reads the layout
 * without building anything, so a settings form can call it as the user types.
 */
export function seedProblem(layout: Layout, settings: SimSettings): SeedProblem | null {
	if (layout.stations.length === 0) return { key: null, problem: 'layout has no stations' };
	const highway = layout.zones.reduce((n, zone) => n + (zone === 'highway' ? 1 : 0), 0);
	const starts = layout.chargers.length + highway;
	if (settings.robots > starts) return { key: 'robots', problem: `layout has room for ${starts} robots, asked for ${settings.robots}` };
	// Robots wait for work on parking spots. Chargers don't count: a robot that has finished
	// charging must have a spot to leave for, or it blocks the charger for good.
	const spots = parkingSpots(layout).length;
	if (settings.robots > spots)
		return { key: 'robots', problem: `layout has ${spots} parking spots, too few for ${settings.robots} robots` };
	// A floor without pods (for movement tests) stocks nothing; any other must hold every SKU.
	const stocked = stockedBins(layout, settings);
	if (layout.pods.length > 0 && stocked < settings.skus) {
		return { key: 'skus', problem: `layout stocks ${stocked} bins at binFill ${settings.binFill}, too few for ${settings.skus} SKUs` };
	}
	return null;
}

/**
 * Fills an empty world from `layout`. `rng` is the 'inventory' stream; robot batteries use
 * `robotRng`. Entities are created in a fixed order, so the same inputs give the same IDs.
 */
export function seedWorld(world: World, layout: Layout, settings: SimSettings, rng: Rng, robotRng: Rng): void {
	validateSettings(settings);
	// Every check that can refuse the inputs runs before anything is inserted or drawn, so a
	// refused call leaves the world and both random streams untouched.
	const problem = seedProblem(layout, settings);
	if (problem) throw new RangeError(problem.problem);
	layout.stations.forEach((spot, i) => {
		insert(world.station, {
			kind: 'pick',
			picker: settings.pickers[i] ?? settings.picker,
			cell: spot.cell,
			queue: spot.queue,
			exit: spot.exit,
			faultId: null
		});
	});
	// Packing and the shipping dock sit in the pack/ship area. Robots never go there: totes reach
	// it on the conveyor, so these stations have no queue or exit.
	const packArea = layout.zones.flatMap((zone, i) =>
		zone === 'packShip' ? [{ x: i % layout.width, z: Math.floor(i / layout.width) }] : []
	);
	const fallback = (layout.stations.at(-1) as Layout['stations'][number]).cell;
	const areaCell = (i: number) => packArea[i % Math.max(1, packArea.length)] ?? fallback;
	for (let i = 0; i < settings.packers; i++) {
		insert(world.station, { kind: 'pack', picker: null, cell: areaCell(i), queue: [], exit: [], faultId: null });
	}
	insert(world.station, { kind: 'ship', picker: null, cell: packArea.at(-1) ?? fallback, queue: [], exit: [], faultId: null });
	// The problem-solve desk, where totes that fail their pack scan are sorted out.
	insert(world.station, { kind: 'exception', picker: null, cell: areaCell(settings.packers), queue: [], exit: [], faultId: null });
	// Technicians wait in the pack/ship area between jobs.
	const techHome = packArea[0] ?? fallback;
	for (let i = 0; i < settings.technicians; i++) {
		insert(world.technician, { home: techHome, faultId: null, from: techHome, to: techHome, departTick: 0, arriveTick: 0 });
	}
	for (const cell of layout.chargers) insert(world.charger, { cell, robotId: null });

	for (let i = 1; i <= settings.skus; i++) {
		const code = `SKU-${String(i).padStart(5, '0')}`;
		insert(world.sku, { code, label: code });
	}

	slot(world, layout, settings, rng);

	// Robots start docked on chargers, then on highway cells in row-major order.
	const highway = layout.zones.flatMap((zone, i) => (zone === 'highway' ? [{ x: i % layout.width, z: Math.floor(i / layout.width) }] : []));
	const starts = [...layout.chargers, ...highway];
	const chargers = Object.values(world.charger.rows);
	for (let i = 0; i < settings.robots; i++) {
		const cell = starts[i]!;
		const charger = chargers[i];
		const robot = insert(world.robot, {
			cell,
			heading: 2,
			state: charger ? 'charging' : 'idle',
			// 60–100 % charge, in whole percent so the state stays readable.
			battery: robotRng.int(60, 100) / 100,
			podId: null,
			kin: kinematicsFrom(settings),
			odometer: 0,
			taskId: null,
			plan: null,
			busyUntil: null,
			retryAt: 0,
			stuckSince: null,
			faultId: null
		});
		if (charger) charger.robotId = robot.id;
	}
}

/** How many bins seeding stocks: `binFill` of every bin on every pod, rounded. */
function stockedBins(layout: Layout, settings: SimSettings): number {
	return Math.round(layout.pods.length * POD_FACES * settings.binsPerFace * settings.binFill);
}

/**
 * Creates the pods and stocks them. Every SKU gets at least one bin, and the rest are shared out
 * in proportion to popularity (largest remainder, ties to the more popular SKU), so popular SKUs
 * sit on more pods and fewer trips are needed to reach them.
 *
 * Bins are filled position by position across the pods, in a shuffled pod order: the copies of
 * one SKU land on different pods as long as it has no more copies than there are pods.
 */
function slot(world: World, layout: Layout, settings: SimSettings, rng: Rng): void {
	const pods: Pod[] = layout.pods.map((home) => {
		const faces: PodFace[] = Array.from({ length: POD_FACES }, () => ({
			bins: Array.from({ length: settings.binsPerFace }, () => ({ skuId: null, qty: 0 }))
		}));
		return insert(world.pod, { home, cell: home, carriedBy: null, faces, faultId: null });
	});

	const stocked = stockedBins(layout, settings);
	if (stocked === 0) return;
	const { weights } = popularity(settings.skus, settings.skuSkew);
	const spare = stocked - settings.skus;
	const quota = weights.map((w) => 1 + Math.floor(w * spare));
	let left = stocked - quota.reduce((a, b) => a + b, 0);
	const byRemainder = weights.map((w, i) => ({ i, r: w * spare - Math.floor(w * spare) })).sort((a, b) => b.r - a.r || a.i - b.i);
	for (const { i } of byRemainder) {
		if (left <= 0) break;
		quota[i] = (quota[i] as number) + 1;
		left--;
	}

	// Fisher–Yates over the pods, from the 'inventory' stream.
	const order = pods.map((_, i) => i);
	for (let i = order.length - 1; i > 0; i--) {
		const j = rng.int(0, i);
		[order[i], order[j]] = [order[j] as number, order[i] as number];
	}
	const perPod = POD_FACES * settings.binsPerFace;
	let next = 0;
	quota.forEach((copies, i) => {
		for (let c = 0; c < copies; c++, next++) {
			const pod = pods[order[next % pods.length] as number] as Pod;
			const position = Math.floor(next / pods.length);
			if (position >= perPod) throw new Error('slotting ran out of bins');
			const face = Math.floor(position / settings.binsPerFace);
			const b = position % settings.binsPerFace;
			const bin = (pod.faces[face] as PodFace).bins[b] as PodFace['bins'][number];
			bin.skuId = i + 1;
			bin.qty = rng.int(MIN_SEED_QTY, FULL_BIN_QTY);
			insert(world.inventory, { skuId: bin.skuId, podId: pod.id, face, bin: b, qty: bin.qty, reserved: 0, emptySince: null });
		}
	});
}
