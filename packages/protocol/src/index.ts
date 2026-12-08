/**
 * Messages between the UI thread and the simulation worker, and the helpers both sides use to
 * read them. The UI sends commands; the worker answers with a `ready` message after each load,
 * then streams pose frames (~30 Hz), entity diffs (~4 Hz), the selected entity's view (~4 Hz)
 * and overlays (~2 Hz, only while one is on).
 *
 * Robot poses travel as a flat Float32Array, `ROBOT_STRIDE` numbers per robot in the order of
 * `F`, so a frame is one transferable buffer and the 3D view reads it without allocating.
 */
import type { Cell, Layout } from '@manufact/layouts';
import {
	ENTITY_KINDS,
	type EntityKind,
	type EntityRef,
	type FacilityKind,
	type FaultPhase,
	type FaultSource,
	type FaultType,
	isSimCommand,
	type MetricSample,
	type MetricsSummary,
	type OrderStatus,
	PALLET_ENTITY_KINDS,
	type Picker,
	type RobotState,
	type SimCommand,
	type SimEvent,
	type StationKind,
	type TaskKind,
	type TaskPhase
} from '@manufact/sim-core';
import { isReplay, type Replay } from './replay';
import { isScenario, type Scenario, scenarioFacility } from './scenario';

export type { SimCommand } from '@manufact/sim-core';
export * from './handshake';
export * from './presets';
export * from './replay';
export * from './scenario';
export * from './wire';

// ---------------------------------------------------------------------------------------------
// UI → worker

/**
 * Runner controls: handled by the worker's loop, not recorded in the sim's command log.
 * (Pausing and speed are sim commands, so replays reproduce them.)
 */
export type RunnerCommand =
	/** Run exactly this many ticks now, even while paused. */
	| { type: 'step'; ticks: number }
	/** Throw the current run away and start this one. */
	| { type: 'load'; scenario: Scenario }
	/** Throw the current run away and play this recorded one from its start, checking its hashes on the way. */
	| { type: 'loadReplay'; replay: Replay }
	/** Stream this entity's view, or stop. */
	| { type: 'select'; ref: EntityRef | null }
	/** Which overlays to compute. */
	| { type: 'overlays'; paths: boolean; heat: boolean }
	/** Build a file of the run: a CSV of the metrics per minute or of every order, or a replay. Answered with an `export` message. */
	| { type: 'export'; what: ExportKind }
	/**
	 * Go to this tick of the recorded run (clamped to 0 … the head): the worker restores the nearest
	 * snapshot before it and re-runs the recorded commands up to it. Play, pause and speed carry over.
	 */
	| { type: 'seek'; tick: number };

/** What an export holds: a CSV of the metrics or the orders, or the run as a replay file (JSON). */
export type ExportKind = 'metrics' | 'orders' | 'replay';
export const EXPORT_KINDS: readonly ExportKind[] = ['metrics', 'orders', 'replay'];

/** UI → worker commands. Sim commands are applied by the sim at the next tick boundary. */
export type Command = SimCommand | RunnerCommand;

export type CommandType = Command['type'];

/**
 * How the page sends every command: stamped with the run it was meant for. Each `load` starts a new
 * run number; the worker drops a command stamped with any other run, since that run is gone (a click
 * made just before a floor change, say). The stamp stays outside the command, so it never reaches the
 * sim's command log.
 */
export interface Envelope {
	run: number;
	command: Command;
}

export function isEnvelope(value: unknown): value is Envelope {
	if (!isObject(value)) return false;
	const v = value as Record<string, unknown>;
	return Number.isSafeInteger(v.run) && (v.run as number) >= 0 && isCommand(v.command);
}

/** Entity kinds any facility has. */
const REF_KINDS: ReadonlySet<string> = new Set([...ENTITY_KINDS, ...PALLET_ENTITY_KINDS]);

export function isEntityRef(value: unknown): value is EntityRef {
	if (!isObject(value)) return false;
	const { kind, id } = value as Record<string, unknown>;
	return typeof kind === 'string' && REF_KINDS.has(kind) && Number.isInteger(id);
}

/** Narrow an unknown message (for example from `postMessage`) to a well-formed Command. */
export function isCommand(value: unknown): value is Command {
	if (!isObject(value)) return false;
	const v = value as Record<string, unknown>;
	switch (v.type) {
		case 'step':
			return Number.isSafeInteger(v.ticks) && (v.ticks as number) >= 0;
		case 'load':
			return isScenario(v.scenario);
		case 'loadReplay':
			return isReplay(v.replay);
		case 'select':
			return v.ref === null || isEntityRef(v.ref);
		case 'overlays':
			return typeof v.paths === 'boolean' && typeof v.heat === 'boolean';
		case 'export':
			return (EXPORT_KINDS as readonly unknown[]).includes(v.what);
		case 'seek':
			return Number.isSafeInteger(v.tick) && (v.tick as number) >= 0;
		default:
			return isSimCommand(value);
	}
}

// ---------------------------------------------------------------------------------------------
// Worker → UI: pose frames

/** Numbers per robot in a frame. */
export const ROBOT_STRIDE = 8;

/** Offset of each field within a robot's stride. Positions are in cells; integers are cell centres. */
export const F = { id: 0, x: 1, z: 2, heading: 3, lift: 4, state: 5, battery: 6, pod: 7 } as const;

/** Robot states by code: a frame stores the index. */
export const ROBOT_STATES: readonly RobotState[] = [
	'idle',
	'moving',
	'turning',
	'lifting',
	'lowering',
	'atStation',
	'charging',
	'waiting',
	'faulted'
];

const STATE_CODE = new Map(ROBOT_STATES.map((s, i) => [s, i]));
export const stateCode = (state: RobotState): number => STATE_CODE.get(state) as number;

/** One robot in a frame, as plain fields. */
export interface RobotFrame {
	id: number;
	x: number;
	z: number;
	heading: number;
	lift: number;
	state: RobotState;
	battery: number;
	/** The pod it carries (or is lifting), else null. */
	pod: number | null;
}

/** Packs robots into a frame buffer. */
export function encodeRobots(robots: readonly RobotFrame[]): Float32Array {
	const buf = new Float32Array(robots.length * ROBOT_STRIDE);
	for (const [i, r] of robots.entries()) writeRobot(buf, i, r);
	return buf;
}

export function writeRobot(buf: Float32Array, i: number, r: RobotFrame): void {
	const o = i * ROBOT_STRIDE;
	buf[o + F.id] = r.id;
	buf[o + F.x] = r.x;
	buf[o + F.z] = r.z;
	buf[o + F.heading] = r.heading;
	buf[o + F.lift] = r.lift;
	buf[o + F.state] = stateCode(r.state);
	buf[o + F.battery] = r.battery;
	buf[o + F.pod] = r.pod ?? -1;
}

/** Reads robot `i` back out of a frame buffer. For tests and panels; the 3D view reads the buffer directly. */
export function readRobot(buf: Float32Array, i: number): RobotFrame {
	const o = i * ROBOT_STRIDE;
	const pod = buf[o + F.pod] as number;
	return {
		id: buf[o + F.id] as number,
		x: buf[o + F.x] as number,
		z: buf[o + F.z] as number,
		heading: buf[o + F.heading] as number,
		lift: buf[o + F.lift] as number,
		state: ROBOT_STATES[buf[o + F.state] as number] as RobotState,
		battery: buf[o + F.battery] as number,
		pod: pod < 0 ? null : pod
	};
}

export const robotCount = (buf: Float32Array): number => Math.floor(buf.length / ROBOT_STRIDE);

// ---------------------------------------------------------------------------------------------
// Worker → UI: views of entities

/** What never moves during a run on a tote G2P floor, sent once with `ready`. */
export interface ToteWorld {
	facility: 'toteG2P';
	layout: Layout;
	stations: { id: number; kind: StationKind; picker: Picker | null; cell: Cell }[];
	chargers: { id: number; cell: Cell }[];
	pods: { id: number; home: Cell }[];
}

/** What never moves during a run on a pallet shipping floor, sent once with `ready`. Pallets come and go, so they travel in diffs. */
export interface PalletWorld {
	facility: 'palletShip';
	layout: Layout;
	/** Docks, depalletizers, palletizers and the conveyor (which stands for the case buffer too). */
	stations: { id: number; kind: StationKind; cell: Cell }[];
	chargers: { id: number; cell: Cell }[];
}

/** What never moves during a run on a congestion demo floor, sent once with `ready`. */
export interface CongestionWorld {
	facility: 'congestion';
	layout: Layout;
	/** Always empty: a congestion floor has no stations. Kept so every world has the same fixture lists. */
	stations: { id: number; kind: StationKind; cell: Cell }[];
	chargers: { id: number; cell: Cell }[];
	/** The robot that shuttles west and east along the middle row. */
	primaryRobotId: number | null;
}

/** What never moves during a run, sent once with `ready`: the floor, and the fixtures its facility has. */
export type StaticWorld = ToteWorld | PalletWorld | CongestionWorld;

/** Order statuses in lifecycle order, for counts: every facility's. */
export const ORDER_STATUSES: readonly OrderStatus[] = [
	'pending',
	'allocated',
	'picking',
	'packing',
	'building',
	'staged',
	'loaded',
	'shipped',
	'exception'
];

/** The order statuses a facility's orders go through, in lifecycle order, for its filters. */
export const FACILITY_ORDER_STATUSES: Readonly<Record<FacilityKind, readonly OrderStatus[]>> = {
	toteG2P: ['pending', 'allocated', 'picking', 'packing', 'shipped', 'exception'],
	palletShip: ['pending', 'allocated', 'building', 'staged', 'loaded', 'shipped', 'exception'],
	congestion: []
};

/** A row of the orders table. */
export interface OrderView {
	id: number;
	status: OrderStatus;
	priority: number;
	lines: number;
	units: number;
	picked: number;
	createdTick: number;
	cutoffTick: number | null;
	releasedTick: number | null;
	shippedTick: number | null;
	stationId: number | null;
}

export interface StationView {
	id: number;
	kind: StationKind;
	picker: Picker | null;
	/** Orders open at it (pick stations) or totes being packed or waiting (pack stations). */
	openOrders: number;
	/** The pod being worked on, if any. */
	podId: number | null;
	/** Robots waiting in its queue. */
	queued: number;
}

export interface TaskView {
	id: number;
	kind: TaskKind;
	phase: TaskPhase;
	podId: number | null;
	stationId: number | null;
	chargerId: number | null;
	picks: number;
	picksDone: number;
}

export interface BinView {
	face: number;
	bin: number;
	skuId: number | null;
	sku: string | null;
	qty: number;
	/** What the system believes is there, if a record exists. */
	recordQty: number | null;
	reserved: number;
}

export interface LineView {
	skuId: number;
	sku: string;
	qty: number;
	picked: number;
	allocs: { inventoryId: number; podId: number; qty: number; scheduled: boolean }[];
}

/** A fault, for the faults panel and the inspector. Ticks are null until it reaches that step. */
export interface FaultView {
	id: number;
	type: FaultType;
	source: FaultSource;
	phase: FaultPhase;
	target: EntityRef;
	startTick: number;
	detectedTick: number | null;
	recoveringTick: number | null;
	resolvedTick: number | null;
	/** Resolved before it was ever noticed (resolved by hand while scheduled, or its target went). */
	cancelled: boolean;
	technicianId: number | null;
	/** The order an item fault spoiled. */
	orderId: number | null;
	/** Where it happened, when that matters (a robot's stop, a dropped pod). */
	cell: Cell | null;
}

/** A technician walking from `from` to `to`; at `to` from `arriveTick` on. */
export interface TechnicianView {
	id: number;
	from: Cell;
	to: Cell;
	departTick: number;
	arriveTick: number;
	faultId: number | null;
}

/** A fault type the inspector offers for an entity, and why it can't be injected now (null if it can). */
export interface InjectOption {
	fault: FaultType;
	problem: string | null;
}

/** Faults on an entity, and what can be injected into it: part of a robot's, pod's or station's view. */
export interface FaultFields {
	/** Its faults not yet resolved, oldest first (item faults queue on a station). */
	faults: FaultView[];
	inject: InjectOption[];
}

/** The inspector's view of one entity. `entity` says which kind; the rest depends on it. */
export type EntityView =
	| ({
			entity: 'robot';
			id: number;
			state: RobotState;
			cell: Cell;
			heading: number;
			battery: number;
			podId: number | null;
			odometer: number;
			task: TaskView | null;
			/** Where its plan ends and when; null at rest. */
			goal: Cell | null;
			arrivesTick: number | null;
			/** Cells still ahead on its plan. */
			pathCells: number;
	  } & FaultFields)
	| ({ entity: 'pod'; id: number; home: Cell; cell: Cell; carriedBy: number | null; taskId: number | null; bins: BinView[] } & FaultFields)
	| ({
			entity: 'station';
			id: number;
			kind: StationKind;
			picker: Picker | null;
			cell: Cell;
			view: StationView;
			/** Orders open at it, oldest first. */
			orders: number[];
			/** The robot presenting a pod, then those queued, nearest first. */
			robots: number[];
			/** Out of service: down, or an arm awaiting recalibration. */
			down: boolean;
	  } & FaultFields)
	| {
			entity: 'order';
			id: number;
			order: OrderView;
			lines: LineView[];
			toteId: number | null;
			/** Robots and pods serving it now. */
			robots: number[];
			pods: number[];
	  }
	| { entity: 'charger'; id: number; cell: Cell; robotId: number | null }
	| {
			entity: 'trailer';
			id: number;
			trailer: TrailerView;
			/** Inbound: the pallets on board, in unloading order. */
			load: { skuId: number; sku: string | null; cases: number }[];
	  }
	| { entity: 'fault'; id: number; fault: FaultView };

// ---------------------------------------------------------------------------------------------
// Worker → UI messages

export interface ReadyMessage {
	type: 'ready';
	engineVersion: string;
	scenario: Scenario;
	tickMs: number;
	world: StaticWorld;
}

/**
 * The scenario as it now stands: the one loaded, plus every settings and speed change the sim
 * has applied since. Sent after each change, so the settings panel and the URL follow the run.
 */
export interface ScenarioMessage {
	type: 'scenario';
	scenario: Scenario;
}

export interface FrameMessage {
	type: 'frame';
	/** Ticks done, plus how far into the next tick the frame is drawn (0 to 1). */
	tick: number;
	paused: boolean;
	/** The speed asked for, and the speed reached over the last second (lower when the sim can't keep up). */
	speed: number;
	actualSpeed: number;
	/** The furthest tick recorded on this branch of the run. */
	head: number;
	/**
	 * Behind the head, replaying the recorded run: play, pause and speed don't change the recording,
	 * and any other change branches the run there.
	 */
	replaying: boolean;
	/** The tick a seek in progress is heading for, or null. */
	seekTarget: number | null;
	robots: Float32Array;
}

/** What every diff carries, whatever the facility. */
export interface DiffCommon {
	type: 'diff';
	tick: number;
	/**
	 * A complete picture rather than changes, after a seek: the facility's rows (orders, say) hold
	 * the newest in the run, `samples` the whole series and `faults` every fault, and they replace
	 * what the page has.
	 */
	full?: boolean;
	/** Metric samples taken since the last diff, oldest first: one per simulated minute. */
	samples: MetricSample[];
	metrics: MetricsSummary;
	/** Faults created or changed since the last diff. */
	faults: FaultView[];
	/** Every technician (there are few). */
	technicians: TechnicianView[];
}

/** A diff from a tote G2P floor. */
export interface ToteDiff extends DiffCommon {
	facility: 'toteG2P';
	/** Orders created or changed since the last diff. */
	orders: OrderView[];
	/** Every order in the run, by status (the page may keep fewer than all of them). */
	orderCounts: Record<OrderStatus, number>;
	stations: StationView[];
	/** Pods lying on the floor, and where. */
	droppedPods: { id: number; cell: Cell }[];
}

/** A trailer at a dock door or waiting in the yard. */
export interface TrailerView {
	id: number;
	kind: 'inbound' | 'outbound';
	/** Its dock, or null while it waits in the yard. */
	dockId: number | null;
	arriveTick: number;
	/** Outbound: when it is due to leave. */
	departTick: number | null;
	/** Inbound: pallets still on board. Outbound: pallets loaded. */
	pallets: number;
	/** Outbound: the orders aboard. */
	orders: number[];
}

/** A pallet standing on the floor (at a dock, a depalletizer or a palletizer); carried ones ride on their forklift's frame. */
export interface PalletView {
	id: number;
	cell: Cell;
	cases: number;
	/** The SKU of a single-SKU (inbound) pallet; null for a mixed (outbound) one. */
	skuId: number | null;
}

/** The case buffer and the conveyor that feeds it. */
export interface BufferView {
	/** Cases in the buffer, and how many of them are booked for orders. */
	cases: number;
	booked: number;
	capacity: number;
	/** Cases on the conveyor, and its capacity. */
	conveyor: number;
	conveyorCapacity: number;
	jammed: boolean;
}

/** A diff from a pallet shipping floor. */
export interface PalletDiff extends DiffCommon {
	facility: 'palletShip';
	/** Store orders created or changed since the last diff. */
	orders: OrderView[];
	orderCounts: Record<OrderStatus, number>;
	/** Docks and cell stations: `podId` is the pallet at it, `openOrders` the orders it holds, `queued` the forklifts waiting. */
	stations: StationView[];
	/** Every trailer (there are few). */
	trailers: TrailerView[];
	/** Every pallet standing on the floor. */
	pallets: PalletView[];
	buffer: BufferView;
	/** Pallets dropped by a forklift, and where. */
	droppedPods: { id: number; cell: Cell }[];
}

/**
 * A diff from a congestion demo floor. Its planning figures are in `metrics.planning`. It has no
 * orders, stations or pods, so those rows are always empty; they are kept so every diff has them.
 */
export interface CongestionDiff extends DiffCommon {
	facility: 'congestion';
	orders: OrderView[];
	orderCounts: Record<OrderStatus, number>;
	stations: StationView[];
	droppedPods: { id: number; cell: Cell }[];
}

/** What changed since the last diff, sent a few times a second. Its facility says which rows it has. */
export type DiffMessage = ToteDiff | PalletDiff | CongestionDiff;

export interface InspectMessage {
	type: 'inspect';
	ref: EntityRef;
	/** null once the entity is gone (a finished task, for example). */
	view: EntityView | null;
	/** Its most recent events, newest first. */
	timeline: SimEvent[];
}

export interface OverlayMessage {
	type: 'overlay';
	/** Remaining planned paths as line segments, four numbers each (x1, z1, x2, z2, in cells); null when off. */
	paths: Float32Array | null;
	/** Per cell (row-major), how many robot holds the reservation table has on it over the next `horizonTicks`; null when off. */
	heat: Uint16Array | null;
	horizonTicks: number;
}

/** A file the page asked for: CSV text, or a replay's JSON. */
export interface ExportMessage {
	type: 'export';
	what: ExportKind;
	text: string;
}

/** Something the page should tell the user that isn't an error (a branch, an export's limits). */
export interface NoticeMessage {
	type: 'notice';
	message: string;
}

export interface ErrorMessage {
	type: 'error';
	message: string;
	/** The run has stopped and won't advance until the next load. Other errors leave it running. */
	fatal?: boolean;
}

export type WorkerMessage =
	| ReadyMessage
	| ScenarioMessage
	| FrameMessage
	| DiffMessage
	| InspectMessage
	| OverlayMessage
	| ExportMessage
	| NoticeMessage
	| ErrorMessage;

const WORKER_TYPES = new Set<WorkerMessage['type']>([
	'ready',
	'scenario',
	'frame',
	'diff',
	'inspect',
	'overlay',
	'export',
	'notice',
	'error'
]);

/** Narrow a message from the worker. Checks the envelope and the fields the UI indexes into. */
export function isWorkerMessage(value: unknown): value is WorkerMessage {
	if (!isObject(value)) return false;
	const v = value as Record<string, unknown>;
	if (!WORKER_TYPES.has(v.type as WorkerMessage['type'])) return false;
	switch (v.type as WorkerMessage['type']) {
		case 'ready':
			return (
				isScenario(v.scenario) &&
				isObject(v.world) &&
				(v.world as Record<string, unknown>).facility === scenarioFacility(v.scenario as Scenario) &&
				typeof v.tickMs === 'number'
			);
		case 'scenario':
			return isScenario(v.scenario);
		case 'frame':
			return (
				v.robots instanceof Float32Array &&
				v.robots.length % ROBOT_STRIDE === 0 &&
				typeof v.tick === 'number' &&
				typeof v.paused === 'boolean' &&
				Number.isFinite(v.speed) &&
				Number.isFinite(v.actualSpeed) &&
				Number.isSafeInteger(v.head) &&
				typeof v.replaying === 'boolean' &&
				(v.seekTarget === null || Number.isSafeInteger(v.seekTarget))
			);
		case 'diff':
			return (
				Array.isArray(v.samples) &&
				isObject(v.metrics) &&
				Array.isArray(v.faults) &&
				Array.isArray(v.technicians) &&
				(v.full === undefined || typeof v.full === 'boolean') &&
				isFacilityDiff(v)
			);
		case 'inspect':
			return isEntityRef(v.ref) && Array.isArray(v.timeline);
		case 'overlay':
			return (v.paths === null || v.paths instanceof Float32Array) && (v.heat === null || v.heat instanceof Uint16Array);
		case 'export':
			return (EXPORT_KINDS as readonly unknown[]).includes(v.what) && typeof v.text === 'string';
		case 'notice':
			return typeof v.message === 'string';
		case 'error':
			return typeof v.message === 'string' && (v.fatal === undefined || typeof v.fatal === 'boolean');
	}
}

/** The facility-specific part of a diff: the rows its facility sends. */
function isFacilityDiff(v: Record<string, unknown>): boolean {
	switch (v.facility) {
		case 'toteG2P':
			return Array.isArray(v.orders) && isObject(v.orderCounts) && Array.isArray(v.stations) && Array.isArray(v.droppedPods);
		case 'palletShip':
			return (
				Array.isArray(v.orders) &&
				isObject(v.orderCounts) &&
				Array.isArray(v.stations) &&
				Array.isArray(v.trailers) &&
				Array.isArray(v.pallets) &&
				isObject(v.buffer) &&
				Array.isArray(v.droppedPods)
			);
		case 'congestion':
			return Array.isArray(v.orders) && isObject(v.orderCounts) && Array.isArray(v.stations) && Array.isArray(v.droppedPods);
		default:
			return false;
	}
}

/** Entity kinds the inspector can show. */
export const INSPECTABLE: readonly EntityKind[] = ['robot', 'pod', 'station', 'order', 'charger', 'fault', 'trailer'];

function isObject(value: unknown): value is object {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}
