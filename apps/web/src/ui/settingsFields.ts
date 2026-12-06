/**
 * What the settings panel shows for each scenario field: its label, group and unit, how its
 * value is displayed, and whether changing it needs a restart. Also the pure draft logic the
 * panel uses: reading and writing a field of a scenario, and working out what an edit changes.
 */
import { FLOOR_LIMITS, maxStations } from '@manufact/layouts';
import { type FloorKey, floorFieldProblem, runFieldProblem, type Scenario } from '@manufact/protocol';
import {
	ALLOCATOR_NAMES,
	DEFAULT_SETTINGS,
	isStartSetting,
	type Picker,
	type RuntimeSettings,
	type SimSettings,
	settingProblem
} from '@manufact/sim-core';

export const GROUPS = [
	'Run',
	'Floor',
	'Fleet and robots',
	'Battery and charging',
	'Orders',
	'Inventory',
	'Stations and picking',
	'Packing and shipping',
	'Faults'
] as const;
export type Group = (typeof GROUPS)[number];

type RunKey = 'seed' | 'speed' | 'tickMs';

/** Where a field lives in the scenario. */
export type FieldRef = { at: 'run'; key: RunKey } | { at: 'floor'; key: FloorKey } | { at: 'settings'; key: keyof SimSettings };

export interface Field {
	ref: FieldRef;
	label: string;
	group: Group;
	/** How the value is entered. */
	kind: 'number' | 'choice' | 'pickers';
	/** Unit of the displayed value. */
	unit?: string;
	/** Displayed value = stored value × scale (ms shown in seconds, shares in %). */
	scale?: number;
	step?: number;
	options?: readonly string[];
	help?: string;
}

const MS_S = { unit: 's', scale: 1 / 1000 } as const;
const MS_MIN = { unit: 'min', scale: 1 / 60_000 } as const;
const MS_H = { unit: 'h', scale: 1 / 3_600_000 } as const;
const PCT = { unit: '%', scale: 100 } as const;

const run = (key: RunKey, label: string, more: Partial<Field> = {}): Field => ({
	ref: { at: 'run', key },
	label,
	group: 'Run',
	kind: 'number',
	...more
});
const floor = (key: FloorKey, label: string, more: Partial<Field> = {}): Field => ({
	ref: { at: 'floor', key },
	label,
	group: 'Floor',
	kind: 'number',
	...more
});
const set = (key: keyof SimSettings, group: Group, label: string, more: Partial<Field> = {}): Field => ({
	ref: { at: 'settings', key },
	label,
	group,
	kind: 'number',
	...more
});

/** Every field the panel offers, in display order. */
export const FIELDS: readonly Field[] = [
	run('seed', 'Seed', { step: 1, help: 'The same seed and settings always give the same run.' }),
	run('speed', 'Speed', { unit: '×', step: 0.5 }),
	run('tickMs', 'Tick length', { unit: 'ms', step: 10 }),
	floor('width', 'Width', { unit: 'cells', step: 1 }),
	floor('depth', 'Depth', { unit: 'cells', step: 1 }),
	floor('stations', 'Pick stations', { step: 1 }),
	floor('chargers', 'Chargers', { step: 1 }),
	floor('podDensity', 'Pod density', { ...PCT, step: 5, help: 'Share of storage cells that hold a pod.' }),
	floor('cellSize', 'Cell size', { unit: 'm', step: 0.1 }),
	set('robots', 'Fleet and robots', 'Robots', { step: 1 }),
	set('maxSpeed', 'Fleet and robots', 'Top speed', { unit: 'm/s', step: 0.1 }),
	set('accel', 'Fleet and robots', 'Acceleration', { unit: 'm/s²', step: 0.1 }),
	set('turnMs', 'Fleet and robots', 'Turn 90°', { ...MS_S, step: 0.1 }),
	set('liftMs', 'Fleet and robots', 'Lift a pod', { ...MS_S, step: 0.1 }),
	set('lowerMs', 'Fleet and robots', 'Lower a pod', { ...MS_S, step: 0.1 }),
	set('allocator', 'Fleet and robots', 'Task allocator', { kind: 'choice', options: ALLOCATOR_NAMES }),
	set('drainPerMeter', 'Battery and charging', 'Drain per metre', { unit: '%/m', scale: 100, step: 0.001 }),
	set('drainPerLift', 'Battery and charging', 'Drain per lift', { ...PCT, step: 0.01 }),
	set('idleDrainPerHour', 'Battery and charging', 'Idle drain', { unit: '%/h', scale: 100, step: 0.1 }),
	set('chargePerHour', 'Battery and charging', 'Charge rate', { unit: '%/h', scale: 100, step: 10 }),
	set('chargeThreshold', 'Battery and charging', 'Charge below', { ...PCT, step: 1 }),
	set('chargeTarget', 'Battery and charging', 'Charge up to', { ...PCT, step: 1 }),
	set('ordersPerHour', 'Orders', 'Orders per hour', { unit: '/h', step: 10 }),
	set('meanLinesPerOrder', 'Orders', 'Mean lines per order', { step: 0.1 }),
	set('maxLinesPerOrder', 'Orders', 'Most lines per order', { step: 1 }),
	set('meanUnitsPerLine', 'Orders', 'Mean units per line', { step: 0.1 }),
	set('expressShare', 'Orders', 'Express orders', { ...PCT, step: 1 }),
	set('cutoffMs', 'Orders', 'Cutoff', { ...MS_H, step: 0.5, help: 'Time from arrival to the shipping cutoff.' }),
	set('expressCutoffMs', 'Orders', 'Express cutoff', { ...MS_H, step: 0.5 }),
	set('skuSkew', 'Orders', 'SKU popularity skew', { step: 0.5, help: 'Zipf exponent: 0 is uniform. A multiple of 0.5 up to 3.' }),
	set('keepShippedOrders', 'Orders', 'Shipped orders kept', {
		step: 1000,
		help: 'Past this, the oldest shipped orders are forgotten, so long runs stay bounded. Metrics still count them.'
	}),
	set('skus', 'Inventory', 'SKUs', { step: 1 }),
	set('binsPerFace', 'Inventory', 'Bins per pod face', { step: 1 }),
	set('binFill', 'Inventory', 'Bins stocked', { ...PCT, step: 5 }),
	set('restockMs', 'Inventory', 'Restock delay', { ...MS_MIN, step: 1 }),
	set('picker', 'Stations and picking', 'Picker', { kind: 'choice', options: ['human', 'arm'] }),
	set('pickers', 'Stations and picking', 'Per station', { kind: 'pickers' }),
	set('slotsPerStation', 'Stations and picking', 'Put-wall slots', { step: 1 }),
	set('humanPickMs', 'Stations and picking', 'Human pick', { ...MS_S, step: 0.5 }),
	set('humanErrorRate', 'Stations and picking', 'Human error rate', { ...PCT, step: 0.1 }),
	set('armCycleMs', 'Stations and picking', 'Arm cycle', { ...MS_S, step: 0.5 }),
	set('graspFailRate', 'Stations and picking', 'Grasp failure rate', { ...PCT, step: 0.5 }),
	set('maxGraspRetries', 'Stations and picking', 'Grasp retries', { step: 1 }),
	set('serviceSpread', 'Stations and picking', 'Service time spread', { ...PCT, step: 5 }),
	set('conveyorMs', 'Packing and shipping', 'Conveyor to packing', { ...MS_S, step: 5 }),
	set('packers', 'Packing and shipping', 'Pack stations', { step: 1 }),
	set('packScanMs', 'Packing and shipping', 'Pack and scan', { ...MS_S, step: 1 }),
	set('shipIntervalMs', 'Packing and shipping', 'Carrier every', { ...MS_MIN, step: 5 }),
	set('technicians', 'Faults', 'Technicians', { step: 1 }),
	set('faultDetectMs', 'Faults', 'Detection delay', { ...MS_S, step: 1 }),
	set('robotFaultsPerHour', 'Faults', 'Robot faults', { unit: '/h', step: 1 }),
	set('podDropsPerHour', 'Faults', 'Dropped pods', { unit: '/h', step: 1 }),
	set('stationFaultsPerHour', 'Faults', 'Station breakdowns', { unit: '/h', step: 1 }),
	set('mislabelRate', 'Faults', 'Mislabeled items', { unit: '% of picks', scale: 100, step: 0.1 }),
	set('cycleCountMs', 'Faults', 'Cycle count', { ...MS_S, step: 5 }),
	set('problemSolveMs', 'Faults', 'Problem-solve per tote', { ...MS_S, step: 5 })
];

export const fieldId = (ref: FieldRef): string => `${ref.at}.${ref.key}`;

/** Changing this field needs a restart: the floor, the seed, the tick and the start-only settings. */
export function needsRestart(ref: FieldRef): boolean {
	if (ref.at === 'run') return ref.key !== 'speed';
	if (ref.at === 'floor') return true;
	return isStartSetting(ref.key);
}

/** The field's value in a scenario; for a setting the scenario leaves out, the default. */
export function readField(scenario: Scenario, ref: FieldRef): unknown {
	if (ref.at === 'run') return scenario[ref.key];
	if (ref.at === 'floor') return scenario.floor[ref.key];
	return scenario.settings[ref.key] ?? DEFAULT_SETTINGS[ref.key];
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The scenario with one field changed. A setting set back to its default is left out. */
export function writeField(scenario: Scenario, ref: FieldRef, value: unknown): Scenario {
	if (ref.at === 'run') return { ...scenario, [ref.key]: value };
	if (ref.at === 'floor') return { ...scenario, floor: { ...scenario.floor, [ref.key]: value } };
	const settings: Record<string, unknown> = { ...scenario.settings };
	if (same(value, DEFAULT_SETTINGS[ref.key])) delete settings[ref.key];
	else settings[ref.key] = value;
	return { ...scenario, settings: settings as Partial<SimSettings> };
}

/** Why a value is invalid for the field on its own, or null. Checks across fields come from the schema. */
export function fieldProblem(ref: FieldRef, value: unknown): string | null {
	if (ref.at === 'run') return runFieldProblem(ref.key, value);
	if (ref.at === 'floor') return floorFieldProblem(ref.key, value);
	return settingProblem(ref.key, value);
}

/** A stored number as it is shown, rounded so unit conversions don't show float noise. A field with no unit conversion shows its exact value. */
export function toDisplay(field: Field, value: number): number {
	return field.scale === undefined ? value : Number((value * field.scale).toPrecision(12));
}

/** A typed number back in stored units; exact for a field with no unit conversion (a 13-digit seed, say). */
export function fromDisplay(field: Field, shown: number): number {
	return field.scale === undefined ? shown : Number((shown / field.scale).toPrecision(12));
}

export interface Changes {
	/** Runtime settings that differ, to send as one `updateSettings`. */
	settings: Partial<RuntimeSettings>;
	/** The new speed, if it changed. */
	speed: number | null;
	/** Fields that changed and can only take effect on a restart. */
	restart: Field[];
	/** Anything changed at all. */
	any: boolean;
}

/** What the draft changes compared with the scenario running now. */
export function changes(current: Scenario, draft: Scenario): Changes {
	const out: Changes = { settings: {}, speed: null, restart: [], any: false };
	for (const field of FIELDS) {
		const after = readField(draft, field.ref);
		if (same(readField(current, field.ref), after)) continue;
		out.any = true;
		if (needsRestart(field.ref)) out.restart.push(field);
		else if (field.ref.at === 'run') out.speed = after as number;
		else (out.settings as Record<string, unknown>)[field.ref.key] = after;
	}
	return out;
}

/**
 * The draft carried over to a new current scenario: fields the user edited keep their edit,
 * the rest follow the run. Used when the run's scenario changes while the panel is open.
 */
export function rebase(before: Scenario, draft: Scenario, after: Scenario): Scenario {
	let next = after;
	for (const field of FIELDS) {
		const edited = readField(draft, field.ref);
		if (!same(readField(before, field.ref), edited)) next = writeField(next, field.ref, edited);
	}
	return next;
}

/** The pickers list for `stations` stations: one entry per station, '' meaning "use the default picker". */
export function pickerSlots(pickers: readonly Picker[], stations: number, limit: number): (Picker | '')[] {
	// A draft can hold any number while it is typed; only a valid station count gets one slot each.
	if (!Number.isInteger(stations) || stations < 1 || stations > limit) return [];
	return Array.from({ length: stations }, (_, i) => pickers[i] ?? '');
}

/** The most pick stations a draft floor can have: its width's limit, or the widest floor's while the width is invalid. */
export function stationLimit(width: number): number {
	return maxStations(floorFieldProblem('width', width) === null ? width : FLOOR_LIMITS.maxCells);
}

/** A pickers list from per-station choices, trimmed of trailing defaults. A default before a set entry takes the default picker. */
export function pickersFrom(slots: readonly (Picker | '')[], picker: Picker): Picker[] {
	let end = slots.length;
	while (end > 0 && slots[end - 1] === '') end--;
	return slots.slice(0, end).map((p) => (p === '' ? picker : p));
}
