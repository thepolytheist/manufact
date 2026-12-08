/**
 * Run settings: the fleet and catalog the world is built with, and the knobs that may change
 * mid-run through `updateSettings`. Every numeric runtime setting has a range in
 * `RUNTIME_RANGES`; seeding and the command validator both check against it.
 */
import type { Picker } from './model';
import { isSkew, MAX_SKU_SKEW } from './orders/popularity';

/** Settings that may change mid-run. World-shaping settings (fleet size, catalog) apply only at the start. */
export interface RuntimeSettings {
	/** Picker at every pick station, unless `pickers` overrides it per station. */
	picker: Picker;
	/** Per-station picker, by station order; missing entries use `picker`. */
	pickers: Picker[];

	// Robot kinematics, copied to each robot (see `Kinematics`).
	/** Top speed, metres per second. */
	maxSpeed: number;
	/** Acceleration and braking, metres per second squared. */
	accel: number;
	/** Time to turn 90° in place, ms. */
	turnMs: number;
	/** Time to lift a pod, ms. */
	liftMs: number;
	/** Time to set a pod down, ms. */
	lowerMs: number;

	// Battery, as fractions of a full charge.
	drainPerMeter: number;
	drainPerLift: number;
	/** Drain while not moving, per hour. */
	idleDrainPerHour: number;
	/** Charge gained per hour on a charger. */
	chargePerHour: number;
	/** Below this, a robot goes to charge once its trip allows. */
	chargeThreshold: number;
	/** A charging robot leaves the charger at this level. */
	chargeTarget: number;

	/** Task allocator by name; see `ALLOCATORS`. */
	allocator: string;
	/** Orders a pick station works on at once: the totes on its put wall. */
	slotsPerStation: number;
	/** Conveyor time from a pick station to packing, ms. */
	conveyorMs: number;
	/** Average time to scan and pack one tote, ms. */
	packScanMs: number;
	/** Time between carrier departures; each takes every verified order, ms. */
	shipIntervalMs: number;
	/** Average time a human takes for one pick, ms. */
	humanPickMs: number;
	/** Chance a human pick puts one unit too many or too few in the tote. */
	humanErrorRate: number;
	/** Time of one robotic-arm grasp attempt, ms. */
	armCycleMs: number;
	/** Chance an arm grasp attempt fails. */
	graspFailRate: number;
	/** Grasp attempts an arm retries after a failure before giving up on the pick. */
	maxGraspRetries: number;
	/** Spread of service times around their mean: 0.4 means ±40 % at the extremes. */
	serviceSpread: number;

	/** Orders arriving per hour, on average (a Poisson process). */
	ordersPerHour: number;
	/** Average lines per order, at least 1 (geometric, capped at `maxLinesPerOrder`). */
	meanLinesPerOrder: number;
	maxLinesPerOrder: number;
	/** Average units per line, at least 1 (geometric). */
	meanUnitsPerLine: number;
	/** Fraction of orders that are express: priority 1 and the shorter cutoff. */
	expressShare: number;
	/** Time from arrival to the shipping cutoff, ms. */
	cutoffMs: number;
	expressCutoffMs: number;
	/** Zipf exponent of SKU popularity: 0 is uniform, higher favours the top SKUs. A multiple of 0.5 in [0, 3]. */
	skuSkew: number;
	/** Placeholder for inbound (M9): an empty bin on a pod at home is refilled after this long, ms. */
	restockMs: number;

	// Faults (see faults/catalog.ts). The background rates are 0 by default: faults come only from injection.
	/** How long the system takes to notice a robot fault or slow running, ms. */
	faultDetectMs: number;
	/** Random robot faults per hour across the fleet: stall, localization, slow, battery or comms. */
	robotFaultsPerHour: number;
	/** Random dropped pods per hour, among pods being carried. */
	podDropsPerHour: number;
	/** Random pick-station breakdowns per hour. */
	stationFaultsPerHour: number;
	/** Chance that a pick puts a mislabeled item in the tote, per pick. */
	mislabelRate: number;
	/** How long a cycle count of a pod takes once a short bin is found, ms. */
	cycleCountMs: number;
	/** How long the problem-solve desk takes per tote (sorting out a failed one, or merging a re-pick), ms. */
	problemSolveMs: number;
	/**
	 * Shipped orders the sim keeps: past this, the oldest are forgotten at each sim-minute, so long
	 * runs stay bounded. Running totals (metrics) still count every order.
	 */
	keepShippedOrders: number;
}

/**
 * Settings only pallet floors read (see facilities/pallet.ts). All may change mid-run. A tote run's
 * settings leave them out, so its state is the same as before pallet floors existed.
 */
export interface PalletSettings {
	/** Inbound trucks per hour, on average; a truck only comes when the buffer needs stock and a door can take it. */
	inboundTrucksPerHour: number;
	/** Most pallets one inbound truck brings. */
	palletsPerTruck: number;
	/** Cases on one inbound (single-SKU) pallet. */
	casesPerPallet: number;
	/** Time for a depalletizer to take one case off a pallet onto the conveyor, ms. */
	depalCaseMs: number;
	/** Time for the buffer to send one case of an order down the conveyor, ms (per palletizer). */
	retrieveCaseMs: number;
	/** Time for a palletizer to stack one case, ms. */
	palletizeCaseMs: number;
	/** Cases the buffer holds; depalletizers wait while it is full. */
	bufferCapacity: number;
	/** Cases the conveyor carries at once; past that, nothing more goes on. */
	conveyorCapacity: number;
	/** Time between an outbound trailer's arrival and its departure, ms. */
	trailerDepartMs: number;
	/** Pallets an outbound trailer takes, fixed when it docks (a change applies to trailers that dock after it); a full trailer leaves at once. */
	trailerPallets: number;
	/** Time from one trailer leaving a door to the next backing on, ms. */
	dockTurnMs: number;
}

export const DEFAULT_PALLET_SETTINGS: PalletSettings = {
	inboundTrucksPerHour: 6,
	palletsPerTruck: 8,
	casesPerPallet: 30,
	depalCaseMs: 3000,
	retrieveCaseMs: 2500,
	palletizeCaseMs: 4000,
	bufferCapacity: 4000,
	conveyorCapacity: 120,
	trailerDepartMs: 1_800_000,
	trailerPallets: 12,
	dockTurnMs: 300_000
};

export const PALLET_SETTING_KEYS = Object.keys(DEFAULT_PALLET_SETTINGS) as (keyof PalletSettings)[];

/** Allowed range of each pallet setting, all inclusive; `whole` ones must be whole numbers. */
export const PALLET_RANGES: Record<keyof PalletSettings, { min: number; max: number; whole: boolean }> = {
	inboundTrucksPerHour: { min: 0, max: 1000, whole: false },
	palletsPerTruck: { min: 1, max: 60, whole: true },
	casesPerPallet: { min: 1, max: 500, whole: true },
	depalCaseMs: { min: 0, max: 600_000, whole: false },
	retrieveCaseMs: { min: 0, max: 600_000, whole: false },
	palletizeCaseMs: { min: 0, max: 600_000, whole: false },
	bufferCapacity: { min: 1, max: 1_000_000, whole: true },
	conveyorCapacity: { min: 1, max: 10_000, whole: true },
	trailerDepartMs: { min: 60_000, max: 86_400_000, whole: false },
	trailerPallets: { min: 1, max: 60, whole: true },
	dockTurnMs: { min: 0, max: 86_400_000, whole: false }
};

const isPalletKey = (key: string): key is keyof PalletSettings => Object.hasOwn(PALLET_RANGES, key);

/** The pallet settings of `s`, with defaults for any it leaves out. */
export function palletSettings(s: SimSettings): PalletSettings {
	return { ...DEFAULT_PALLET_SETTINGS, ...Object.fromEntries(PALLET_SETTING_KEYS.flatMap((k) => (s[k] === undefined ? [] : [[k, s[k]]]))) };
}

/**
 * Settings only congestion demo floors read (see facilities/congestion.ts). Left out of other
 * runs' settings, like the pallet ones.
 */
export interface CongestionSettings {
	/** How long a robot pauses on the charger it drove to before setting off for the far side, ms. */
	dwellMs: number;
}

export const DEFAULT_CONGESTION_SETTINGS: CongestionSettings = { dwellMs: 1000 };

export const CONGESTION_SETTING_KEYS = Object.keys(DEFAULT_CONGESTION_SETTINGS) as (keyof CongestionSettings)[];

/** Allowed range of each congestion setting, all inclusive. */
export const CONGESTION_RANGES: Record<keyof CongestionSettings, { min: number; max: number; whole: boolean }> = {
	dwellMs: { min: 0, max: 600_000, whole: false }
};

const isCongestionKey = (key: string): key is keyof CongestionSettings => Object.hasOwn(CONGESTION_RANGES, key);

/** The congestion settings of `s`, with defaults for any it leaves out. */
export function congestionSettings(s: SimSettings): CongestionSettings {
	return { dwellMs: s.dwellMs ?? DEFAULT_CONGESTION_SETTINGS.dwellMs };
}

export interface SimSettings extends RuntimeSettings, Partial<PalletSettings>, Partial<CongestionSettings> {
	/** Robots in the fleet. They start on chargers, then on highway cells. */
	robots: number;
	/** Distinct SKUs in the catalog. */
	skus: number;
	/** Bins on each of a pod's four faces. */
	binsPerFace: number;
	/** Fraction of bins stocked at the start. */
	binFill: number;
	/** Pack stations, each with one packer. */
	packers: number;
	/** Floor technicians who walk out to repair robots, pods and stations. */
	technicians: number;
}

export const DEFAULT_SETTINGS: SimSettings = {
	robots: 10,
	skus: 500,
	binsPerFace: 4,
	binFill: 0.7,
	packers: 2,
	technicians: 2,
	picker: 'human',
	pickers: [],
	maxSpeed: 1.5,
	accel: 1,
	turnMs: 1500,
	liftMs: 1500,
	lowerMs: 1500,
	drainPerMeter: 0.00008,
	drainPerLift: 0.0005,
	idleDrainPerHour: 0.01,
	chargePerHour: 1.2,
	chargeThreshold: 0.3,
	chargeTarget: 0.95,
	allocator: 'greedy',
	slotsPerStation: 8,
	conveyorMs: 60_000,
	packScanMs: 20_000,
	shipIntervalMs: 1_800_000,
	humanPickMs: 6000,
	humanErrorRate: 0.002,
	armCycleMs: 4000,
	graspFailRate: 0.03,
	maxGraspRetries: 3,
	serviceSpread: 0.4,
	ordersPerHour: 240,
	meanLinesPerOrder: 1.8,
	maxLinesPerOrder: 10,
	meanUnitsPerLine: 1.3,
	expressShare: 0.1,
	cutoffMs: 14_400_000,
	expressCutoffMs: 3_600_000,
	skuSkew: 1,
	restockMs: 600_000,
	faultDetectMs: 5000,
	robotFaultsPerHour: 0,
	podDropsPerHour: 0,
	stationFaultsPerHour: 0,
	mislabelRate: 0,
	cycleCountMs: 60_000,
	problemSolveMs: 90_000,
	keepShippedOrders: 20_000
};

/** Numeric settings checked by their own rule rather than a range. */
type SpecialNumeric = 'skuSkew';

type NumericRuntime = Exclude<
	{ [K in keyof RuntimeSettings]: RuntimeSettings[K] extends number ? K : never }[keyof RuntimeSettings],
	SpecialNumeric
>;

/** Allowed range of each numeric runtime setting: [min, max], and whether min itself is allowed. */
export const RUNTIME_RANGES: Record<NumericRuntime, { min: number; max: number; minInclusive: boolean }> = {
	maxSpeed: { min: 0, max: 10, minInclusive: false },
	accel: { min: 0, max: 20, minInclusive: false },
	turnMs: { min: 0, max: 60_000, minInclusive: true },
	liftMs: { min: 0, max: 60_000, minInclusive: true },
	lowerMs: { min: 0, max: 60_000, minInclusive: true },
	drainPerMeter: { min: 0, max: 1, minInclusive: true },
	drainPerLift: { min: 0, max: 1, minInclusive: true },
	idleDrainPerHour: { min: 0, max: 1, minInclusive: true },
	chargePerHour: { min: 0, max: 100, minInclusive: false },
	chargeThreshold: { min: 0, max: 1, minInclusive: true },
	chargeTarget: { min: 0, max: 1, minInclusive: false },
	slotsPerStation: { min: 1, max: 100, minInclusive: true },
	conveyorMs: { min: 0, max: 3_600_000, minInclusive: true },
	packScanMs: { min: 0, max: 3_600_000, minInclusive: true },
	shipIntervalMs: { min: 0, max: 86_400_000, minInclusive: false },
	humanPickMs: { min: 0, max: 600_000, minInclusive: true },
	humanErrorRate: { min: 0, max: 1, minInclusive: true },
	armCycleMs: { min: 0, max: 600_000, minInclusive: true },
	graspFailRate: { min: 0, max: 1, minInclusive: true },
	maxGraspRetries: { min: 0, max: 100, minInclusive: true },
	serviceSpread: { min: 0, max: 1, minInclusive: true },
	restockMs: { min: 0, max: 86_400_000, minInclusive: true },
	ordersPerHour: { min: 0, max: 100_000, minInclusive: true },
	meanLinesPerOrder: { min: 1, max: 100, minInclusive: true },
	maxLinesPerOrder: { min: 1, max: 100, minInclusive: true },
	meanUnitsPerLine: { min: 1, max: 100, minInclusive: true },
	expressShare: { min: 0, max: 1, minInclusive: true },
	cutoffMs: { min: 0, max: 604_800_000, minInclusive: false },
	expressCutoffMs: { min: 0, max: 604_800_000, minInclusive: false },
	faultDetectMs: { min: 0, max: 600_000, minInclusive: true },
	robotFaultsPerHour: { min: 0, max: 1000, minInclusive: true },
	podDropsPerHour: { min: 0, max: 1000, minInclusive: true },
	stationFaultsPerHour: { min: 0, max: 1000, minInclusive: true },
	mislabelRate: { min: 0, max: 1, minInclusive: true },
	cycleCountMs: { min: 0, max: 3_600_000, minInclusive: true },
	problemSolveMs: { min: 0, max: 3_600_000, minInclusive: true },
	keepShippedOrders: { min: 100, max: 1_000_000, minInclusive: true }
};

/** Numeric runtime settings that must be whole numbers. */
const INTEGER_SETTINGS: ReadonlySet<string> = new Set<NumericRuntime>([
	'maxLinesPerOrder',
	'slotsPerStation',
	'maxGraspRetries',
	'keepShippedOrders'
]);

/** Allocator names `allocator` may take. The allocators themselves live in tasks/allocator.ts. */
export const ALLOCATOR_NAMES: readonly string[] = ['greedy'];

const PICKERS: ReadonlySet<string> = new Set<Picker>(['human', 'arm']);

/** Why `value` is not a valid value for runtime setting `key`, or null if it is. */
export function runtimeSettingProblem(key: string, value: unknown): string | null {
	if (key === 'picker') return typeof value === 'string' && PICKERS.has(value) ? null : 'must be "human" or "arm"';
	if (key === 'pickers') {
		// Array.from visits holes too (as undefined), so sparse arrays are rejected; every() would skip them.
		const ok = Array.isArray(value) && Array.from(value, (p) => typeof p === 'string' && PICKERS.has(p)).every(Boolean);
		return ok ? null : 'must be a list of "human" or "arm"';
	}
	if (key === 'allocator')
		return typeof value === 'string' && ALLOCATOR_NAMES.includes(value) ? null : `must be one of ${ALLOCATOR_NAMES.join(', ')}`;
	if (key === 'skuSkew') return isSkew(value) ? null : `must be a multiple of 0.5 in [0, ${MAX_SKU_SKEW}]`;
	if (isPalletKey(key) || isCongestionKey(key)) {
		const { min, max, whole } = isPalletKey(key) ? PALLET_RANGES[key] : CONGESTION_RANGES[key];
		const ok = typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max && (!whole || Number.isInteger(value));
		return ok ? null : `must be a ${whole ? 'whole number' : 'number'} in [${min}, ${max}]`;
	}
	if (!Object.hasOwn(RUNTIME_RANGES, key)) return 'is not a runtime setting';
	const { min, max, minInclusive } = RUNTIME_RANGES[key as NumericRuntime];
	const whole = INTEGER_SETTINGS.has(key);
	const ok =
		typeof value === 'number' &&
		Number.isFinite(value) &&
		(minInclusive ? value >= min : value > min) &&
		value <= max &&
		(!whole || Number.isInteger(value));
	return ok ? null : `must be a ${whole ? 'whole number' : 'number'} in ${minInclusive ? '[' : '('}${min}, ${max}]`;
}

/** Settings that shape the world and apply only when a run starts. */
export const START_SETTINGS = ['robots', 'skus', 'binsPerFace', 'binFill', 'packers', 'technicians'] as const;
export type StartSetting = (typeof START_SETTINGS)[number];

/** Allowed range of each start-only setting. All but `binFill` are whole numbers. */
export const START_RANGES: Record<StartSetting, { min: number; max: number }> = {
	robots: { min: 1, max: 10_000 },
	skus: { min: 1, max: 1_000_000 },
	binsPerFace: { min: 1, max: 20 },
	binFill: { min: 0, max: 1 },
	packers: { min: 1, max: 50 },
	technicians: { min: 1, max: 100 }
};

export const isStartSetting = (key: string): key is StartSetting => (START_SETTINGS as readonly string[]).includes(key);

/** Why `value` is not a valid value for start-only setting `key`, or null if it is. */
export function startSettingProblem(key: string, value: unknown): string | null {
	if (!isStartSetting(key)) return 'is not a start setting';
	const { min, max } = START_RANGES[key];
	const whole = key !== 'binFill';
	const ok = typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max && (!whole || Number.isInteger(value));
	return ok ? null : `must be a ${whole ? 'whole number' : 'number'} in [${min}, ${max}]`;
}

/** Why `value` is not valid for setting `key` (start-only or runtime), or null if it is. */
export function settingProblem(key: string, value: unknown): string | null {
	return isStartSetting(key) ? startSettingProblem(key, value) : runtimeSettingProblem(key, value);
}

/** Every settings key, start-only ones first. */
export const SETTING_KEYS = Object.keys(DEFAULT_SETTINGS) as (keyof SimSettings)[];

/**
 * Cross-setting rules a single field can't check: why a full settings object is invalid, or
 * null. Given the sim's `tickMs`, it also checks the order and background fault rates are ones the sim
 * can produce: each makes at most one per tick, so a higher rate would be silently clipped.
 */
export function crossSettingProblem(s: SimSettings, tickMs?: number): { key: keyof SimSettings; problem: string } | null {
	if (s.chargeTarget <= s.chargeThreshold) {
		return { key: 'chargeTarget', problem: `must be above chargeThreshold (${s.chargeThreshold}), got ${s.chargeTarget}` };
	}
	if (tickMs !== undefined) {
		// Each of these is one chance per tick, so it can't happen more than once a tick.
		for (const key of ['ordersPerHour', 'robotFaultsPerHour', 'podDropsPerHour', 'stationFaultsPerHour', 'inboundTrucksPerHour'] as const) {
			const rate = s[key] ?? 0;
			if (rate * tickMs > 3_600_000) {
				return { key, problem: `${rate} is more than one per ${tickMs} ms tick; at most ${Math.floor(3_600_000 / tickMs)}` };
			}
		}
	}
	return null;
}

/**
 * Throws a RangeError if a full settings object is invalid, including the start-only settings.
 * `tickMs` adds the per-tick rate check (see `crossSettingProblem`). The sim passes it only when
 * it has a floor; without one, no orders are generated.
 */
export function validateSettings(s: SimSettings, tickMs?: number): void {
	// Pallet and congestion settings are checked only when present: a tote run's settings leave them out.
	const extra = [...PALLET_SETTING_KEYS, ...CONGESTION_SETTING_KEYS].filter((k) => s[k] !== undefined);
	for (const key of [...SETTING_KEYS, ...extra]) {
		const problem = settingProblem(key, s[key]);
		if (problem) throw new RangeError(`${key} ${problem}, got ${JSON.stringify(s[key])}`);
	}
	const cross = crossSettingProblem(s, tickMs);
	if (cross) throw new RangeError(`${cross.key} ${cross.problem}`);
}
