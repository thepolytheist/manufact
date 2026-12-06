/**
 * Builds the starting world from a layout: stations, chargers, pods, robots, the SKU catalog
 * and the initial stock. Stock placement is a simple random fill for now; M3 replaces it with
 * slotting by SKU popularity.
 */
import type { Layout } from '@manufact/layouts';
import type { PodFace, World } from './model';
import type { Rng } from './rng';
import { kinematicsFrom } from './robots/kinematics';
import { type SimSettings, validateSettings } from './settings';
import { insert } from './store';
import { parkingSpots } from './tasks/spots';

const POD_FACES = 4;
const MAX_BIN_QTY = 20;

/**
 * Fills an empty world from `layout`. `rng` is the 'inventory' stream; robot batteries use
 * `robotRng`. Entities are created in a fixed order, so the same inputs give the same IDs.
 */
export function seedWorld(world: World, layout: Layout, settings: SimSettings, rng: Rng, robotRng: Rng): void {
	validateSettings(settings);
	// Every check that can refuse the inputs runs before anything is inserted or drawn, so a
	// refused call leaves the world and both random streams untouched.
	if (layout.stations.length === 0) throw new RangeError('layout has no stations');
	const highway = layout.zones.flatMap((zone, i) => (zone === 'highway' ? [{ x: i % layout.width, z: Math.floor(i / layout.width) }] : []));
	const starts = [...layout.chargers, ...highway];
	if (settings.robots > starts.length) throw new RangeError(`layout has room for ${starts.length} robots, asked for ${settings.robots}`);
	// Robots wait for work on parking spots. Chargers don't count: a robot that has finished
	// charging must have a spot to leave for, or it blocks the charger for good.
	const spots = parkingSpots(layout).length;
	if (settings.robots > spots) throw new RangeError(`layout has ${spots} parking spots, too few for ${settings.robots} robots`);
	layout.stations.forEach((spot, i) => {
		insert(world.station, {
			kind: 'pick',
			picker: settings.pickers[i] ?? settings.picker,
			cell: spot.cell,
			queue: spot.queue,
			exit: spot.exit
		});
	});
	for (const cell of layout.chargers) insert(world.charger, { cell, robotId: null });

	for (let i = 1; i <= settings.skus; i++) {
		const code = `SKU-${String(i).padStart(5, '0')}`;
		insert(world.sku, { code, label: code });
	}

	for (const home of layout.pods) {
		const faces: PodFace[] = Array.from({ length: POD_FACES }, () => ({
			bins: Array.from({ length: settings.binsPerFace }, () => ({ skuId: null, qty: 0 }))
		}));
		const pod = insert(world.pod, { home, cell: home, carriedBy: null, faces });
		faces.forEach((face, f) => {
			face.bins.forEach((bin, b) => {
				if (!rng.chance(settings.binFill)) return;
				bin.skuId = rng.int(1, settings.skus);
				bin.qty = rng.int(1, MAX_BIN_QTY);
				insert(world.inventory, { skuId: bin.skuId, podId: pod.id, face: f, bin: b, qty: bin.qty });
			});
		});
	}

	// Robots start docked on chargers, then on highway cells in row-major order.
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
			stuckSince: null
		});
		if (charger) charger.robotId = robot.id;
	}
}
