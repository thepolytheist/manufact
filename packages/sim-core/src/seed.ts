/**
 * Builds the starting world from a layout: stations, chargers, pods, robots, the SKU catalog
 * and the initial stock. Stock placement is a simple random fill for now; M3 replaces it with
 * slotting by SKU popularity.
 */
import type { Layout } from '@manufact/layouts';
import type { Picker, PodFace, World } from './model';
import type { Rng } from './rng';
import { insert } from './store';

export interface SimSettings {
	/** Robots in the fleet. They start on chargers, then on highway cells. */
	robots: number;
	/** Distinct SKUs in the catalog. */
	skus: number;
	/** Bins on each of a pod's four faces. */
	binsPerFace: number;
	/** Fraction of bins stocked at the start. */
	binFill: number;
	/** Picker at every pick station, unless `pickers` overrides it per station. */
	picker: Picker;
	/** Per-station picker, by station order; missing entries use `picker`. */
	pickers: Picker[];
}

export const DEFAULT_SETTINGS: SimSettings = { robots: 10, skus: 500, binsPerFace: 4, binFill: 0.7, picker: 'human', pickers: [] };

const POD_FACES = 4;
const MAX_BIN_QTY = 20;

export function validateSettings(s: SimSettings): void {
	const positiveInt = (name: string, v: number) => {
		if (!Number.isInteger(v) || v < 1) throw new RangeError(`${name} must be a positive integer, got ${v}`);
	};
	positiveInt('robots', s.robots);
	positiveInt('skus', s.skus);
	positiveInt('binsPerFace', s.binsPerFace);
	if (!(s.binFill >= 0 && s.binFill <= 1)) throw new RangeError(`binFill must be in [0, 1], got ${s.binFill}`);
}

/**
 * Fills an empty world from `layout`. `rng` is the 'inventory' stream; robot batteries use
 * `robotRng`. Entities are created in a fixed order, so the same inputs give the same IDs.
 */
export function seedWorld(world: World, layout: Layout, settings: SimSettings, rng: Rng, robotRng: Rng): void {
	validateSettings(settings);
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
		const pod = insert(world.pod, { home, cell: home, faces });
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
	const highway = layout.zones.flatMap((zone, i) => (zone === 'highway' ? [{ x: i % layout.width, z: Math.floor(i / layout.width) }] : []));
	const starts = [...layout.chargers, ...highway];
	if (settings.robots > starts.length) throw new RangeError(`layout has room for ${starts.length} robots, asked for ${settings.robots}`);
	for (let i = 0; i < settings.robots; i++) {
		const cell = starts[i]!;
		const charger = chargers[i];
		const robot = insert(world.robot, {
			cell,
			heading: 2,
			state: charger ? 'charging' : 'idle',
			// 60–100 % charge, in whole percent so the state stays readable.
			battery: robotRng.int(60, 100) / 100,
			podId: null
		});
		if (charger) charger.robotId = robot.id;
	}
}
