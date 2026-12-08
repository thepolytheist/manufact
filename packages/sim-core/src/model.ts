/**
 * The domain model: what exists in the warehouse. Every entity is plain data in a `Table`
 * (see store.ts). Systems change entities; they never hold references between ticks, only IDs.
 */
import type { Cell } from '@manufact/layouts';
import type { Plan } from './nav/plan';
import type { Kinematics } from './robots/kinematics';
import { createTable, type Table } from './store';

export type { Cell } from '@manufact/layouts';

/** Facing direction: 0 north (−z), 1 east (+x), 2 south (+z), 3 west (−x). */
export type Heading = 0 | 1 | 2 | 3;

export type RobotState =
	| 'idle'
	| 'moving'
	| 'turning'
	| 'lifting'
	| 'lowering'
	| 'atStation'
	| 'charging'
	/** Couldn't find a path; retrying. */
	| 'waiting'
	| 'faulted';

/** A grid drive unit. It drives under a pod, lifts it and carries it to a station. */
export interface Robot {
	id: number;
	cell: Cell;
	heading: Heading;
	state: RobotState;
	/** State of charge, 0 to 1. */
	battery: number;
	/** The pod it is carrying, if any. */
	podId: number | null;
	/** Its own speed, acceleration and handling times. Settings set them; faults may change one robot's. */
	kin: Kinematics;
	/** Metres driven so far. */
	odometer: number;
	/** The task it is working on, if any. */
	taskId: number | null;
	/** Where it is going, with absolute ticks; null while at rest. */
	plan: Plan | null;
	/** Busy in place (lifting, lowering, at a station) until this tick. */
	busyUntil: number | null;
	/** After a failed plan, the tick to try again. */
	retryAt: number;
	/** First tick of the current run of failed plans; null when it last planned fine. */
	stuckSince: number | null;
	/** The fault it has, if any: at most one at a time. */
	faultId: number | null;
}

/** One storage slot on a pod face. This is the physical truth; see InventoryRecord for the system's view. */
export interface Bin {
	skuId: number | null;
	qty: number;
}

export interface PodFace {
	bins: Bin[];
}

/** A shelf pod: four faces of bins, normally standing on its home storage cell. */
export interface Pod {
	id: number;
	home: Cell;
	/** Where it is now: its home cell, or under the robot carrying it. */
	cell: Cell;
	/** The robot carrying it, if any. */
	carriedBy: number | null;
	faces: PodFace[];
	/** The fault it has (a drop, a stock discrepancy), if any. */
	faultId: number | null;
	/** Pallet floors only: the cases an inbound pallet arrived with. Absent on tote pods. */
	received?: number;
}

/** A stock-keeping unit: one kind of item. */
export interface Sku {
	id: number;
	code: string;
	/** What the barcode label says. Normally equals `code`; a mislabeling fault makes them differ. */
	label: string;
}

/**
 * What the warehouse system believes is in a bin. It starts equal to the bin's contents; an
 * inventory discrepancy fault makes them differ until a cycle count corrects it.
 */
export interface InventoryRecord {
	id: number;
	skuId: number;
	podId: number;
	face: number;
	bin: number;
	qty: number;
	/** Units promised to released orders and not picked yet. Never more than `qty`. */
	reserved: number;
	/** When the system last saw the bin run out (qty 0), for restocking; null while stocked. */
	emptySince: number | null;
}

/**
 * Where an order is. Tote orders go pending → allocated → picking → packing → shipped (or
 * exception). Pallet orders go pending → allocated → building (cases being stacked) → staged (the
 * pallet is built) → loaded (on a trailer) → shipped when the trailer leaves.
 */
export type OrderStatus = 'pending' | 'allocated' | 'picking' | 'packing' | 'shipped' | 'exception' | 'building' | 'staged' | 'loaded';

/** Units of a line booked against one inventory record. */
export interface Allocation {
	inventoryId: number;
	qty: number;
	/** True once a pod trip carries this pick. */
	scheduled: boolean;
}

export interface OrderLine {
	skuId: number;
	qty: number;
	/** Units the system has recorded as picked. */
	picked: number;
	/** Where its units are booked; empty until the order is released. */
	allocs: Allocation[];
	/** Pallet orders: cases booked in the buffer and not sent to the palletizer yet. */
	booked?: number;
	/** Pallet orders: cases sent down the conveyor to the palletizer and not stacked yet. */
	sent?: number;
}

export interface Order {
	id: number;
	status: OrderStatus;
	/** Higher goes first. */
	priority: number;
	createdTick: number;
	/** Tick by which it must ship, if any. */
	cutoffTick: number | null;
	lines: OrderLine[];
	/** The pick station it was released to. */
	stationId: number | null;
	/** The tote collecting its items. */
	toteId: number | null;
	releasedTick: number | null;
	shippedTick: number | null;
	/** Times it went back for a re-pick after failing its pack scan. */
	repicks: number;
	/** Pallet orders: the pallet being built for it (a pod), once it is released. */
	palletId?: number | null;
	/** Pallet orders: the trailer it was loaded onto. */
	trailerId?: number | null;
	/** Pallet orders being built: when the buffer may send its next case. */
	nextCaseTick?: number | null;
}

export interface ToteItem {
	skuId: number;
	qty: number;
	/** The label scanned when it went in, checked again at pack verification. */
	label: string;
}

/**
 * Where a tote is: at its pick station being filled, riding the conveyor to packing, waiting
 * there, being packed, or verified and waiting for the carrier. A tote that failed its pack scan,
 * or a re-pick for one, rides to the problem-solve desk (`toDesk`), waits there (`atDesk`), is
 * worked on (`solving`), and, if units are missing, is `held` there until the re-pick arrives.
 */
export type ToteStatus = 'open' | 'conveyor' | 'queued' | 'packing' | 'packed' | 'toDesk' | 'atDesk' | 'solving' | 'held';

export interface Tote {
	id: number;
	orderId: number | null;
	stationId: number | null;
	items: ToteItem[];
	status: ToteStatus;
	/** When it reaches packing (on the conveyor), or when its pack scan ends (packing). */
	dueTick: number | null;
}

/**
 * Tote floors have pick, pack, ship and exception stations. Pallet floors have inbound and
 * outbound dock doors, depalletizers and palletizers, and one `conveyor` station standing for the
 * conveyor and case buffer (a jam takes it out).
 */
export type StationKind = 'pick' | 'pack' | 'ship' | 'exception' | 'inbound' | 'outbound' | 'depal' | 'pal' | 'conveyor';

/** Who picks at a station. Configurable per station. */
export type Picker = 'human' | 'arm';

export interface Station {
	id: number;
	kind: StationKind;
	/** Pick stations only. */
	picker: Picker | null;
	cell: Cell;
	/** Waiting cells, from the highway end to the station. */
	queue: Cell[];
	/** Cells from the station back to the highway. */
	exit: Cell[];
	/** The fault that has it out of service (down, or an arm that can't grasp), if any. */
	faultId: number | null;
	/** Pallet cell stations: when the case being worked (depalletized or stacked) is done; null when idle. */
	dueTick?: number | null;
}

export interface Charger {
	id: number;
	cell: Cell;
	/** The robot docked here, if any. */
	robotId: number | null;
}

export type FaultType =
	| 'robotStall'
	| 'localizationLoss'
	| 'slowRobot'
	| 'batteryFault'
	| 'droppedPod'
	| 'commsLoss'
	| 'stationDown'
	| 'graspFailure'
	| 'mispick'
	| 'wrongQuantity'
	| 'mislabeledItem'
	| 'inventoryDiscrepancy'
	| 'conveyorJam'
	| 'damagedCase';

/**
 * Where a fault is in its life: waiting for its tick, in effect, noticed by the system, being
 * repaired, and over. See faults/catalog.ts for what each type does and how it is found and fixed.
 */
export type FaultPhase = 'scheduled' | 'active' | 'detected' | 'recovering' | 'resolved';

/** Who started it: a person (now or at a set tick), the background fault rates, or the sim itself (a battery running flat). */
export type FaultSource = 'manual' | 'scheduled' | 'random' | 'system';

export interface Fault {
	id: number;
	type: FaultType;
	target: EntityRef;
	source: FaultSource;
	phase: FaultPhase;
	/** The tick it takes effect (or took effect). */
	startTick: number;
	detectedTick: number | null;
	recoveringTick: number | null;
	resolvedTick: number | null;
	/** Resolved without ever taking effect, or by hand before anyone noticed: left out of repair times. */
	cancelled: boolean;
	/** The technician sent to fix it, if any. */
	technicianId: number | null;
	/** When the repair under way ends. */
	repairDue: number | null;
	/** Item faults: the order whose tote the bad pick went into. */
	orderId: number | null;
	/** Where it is on the floor, when that isn't its target's place (a dropped pod). */
	cell: Cell | null;
}

/**
 * A floor technician. They walk (off the robot grid) to faults that need hands, repair them, and
 * walk back to their home in the pack/ship area. Position between `from` and `to` is by tick.
 */
export interface Technician {
	id: number;
	home: Cell;
	/** The fault they are on, if any. */
	faultId: number | null;
	from: Cell;
	to: Cell;
	departTick: number;
	arriveTick: number;
}

export type TaskKind =
	/** Bring a pod from its home to a station and back. */
	| 'fetchPod'
	| 'charge'
	/** Go to a parking spot off the highway and wait for work. */
	| 'park'
	/** Move out of another robot's way. */
	| 'yield'
	/** Reserved: rescue is done by technicians (see Technician), not robots. */
	| 'rescue'
	/** Pallet floors: carry a pallet (a pod) from where it stands to a station or dock, and set it down there. */
	| 'movePallet'
	/** Congestion demo: drive to a charger on the far side of the floor (`chargerId`), pause, and go again. */
	| 'shuttle';

export type TaskPhase =
	| 'toPod'
	| 'lift'
	| 'toStation'
	| 'atStation'
	| 'toHome'
	| 'lower'
	/** Charge task waiting for a free charger, parked meanwhile. */
	| 'awaitCharger'
	| 'toCharger'
	| 'charging'
	| 'toSpot';

/** One pick a pod trip brings a pod to a station for: units of an order line from one bin. */
export interface Pick {
	orderId: number;
	/** Index of the line in the order. */
	line: number;
	inventoryId: number;
	qty: number;
	done: boolean;
}

/**
 * A unit of robot work. Open tasks wait for the allocator; assigned ones belong to a robot. A
 * finished task is removed from the table (the event log keeps its history), so the table only
 * ever holds current work.
 */
export interface Task {
	id: number;
	kind: TaskKind;
	status: 'open' | 'assigned';
	robotId: number | null;
	phase: TaskPhase;
	podId: number | null;
	stationId: number | null;
	chargerId: number | null;
	/** Parking spot for park, yield and waiting charge tasks. */
	spot: Cell | null;
	/** fetchPod: the picks to make at the station, in the order they were added. */
	picks: Pick[];
	/** fetchPod at the station: when the pick (or grasp attempt) under way ends; null between picks. */
	pickDue: number | null;
	/** fetchPod at the station: failed grasp attempts on the current pick. */
	graspFails: number;
	createdTick: number;
	/** Shuttle tasks: ticks the trip would take alone on an empty floor, from where and when it started. */
	freeFlowTicks?: number;
}

/**
 * A trailer at a pallet floor's dock door, or waiting in the yard for one (`dockId` null).
 * Inbound trailers bring single-SKU pallets; outbound ones take built pallets away.
 */
export interface Trailer {
	id: number;
	kind: 'inbound' | 'outbound';
	dockId: number | null;
	/** Inbound: the pallets still on board, unloaded in order. */
	pallets: { skuId: number; cases: number }[];
	/** Outbound: the orders whose pallets are loaded. */
	orders: number[];
	/** When it reached (or reaches) its dock. */
	arriveTick: number;
	/** Outbound: when it is scheduled to leave. */
	departTick: number | null;
	/**
	 * Outbound: the pallets it takes, fixed from `trailerPallets` once it is at its door, so a later
	 * change applies only to trailers that dock after it. Absent until then, and on inbound trailers.
	 */
	capacity?: number;
}

/**
 * A case on the conveyor: from a depalletizer to the buffer, or from the buffer to a palletizer
 * (`from`/`to` are station ids; null is the buffer). It arrives at `dueTick`; one that has reached
 * its palletizer waits there (`dueTick` null) to be stacked.
 */
export interface Case {
	id: number;
	skuId: number;
	orderId: number | null;
	from: number | null;
	to: number | null;
	departTick: number;
	dueTick: number | null;
}

/** Cases of one SKU in the case buffer, and how many of them are booked for orders. */
export interface BufferStock {
	id: number;
	skuId: number;
	qty: number;
	reserved: number;
}

/** Each entity kind and its type. Adding a kind here adds a table to the world. */
export interface EntityTypes {
	robot: Robot;
	pod: Pod;
	sku: Sku;
	inventory: InventoryRecord;
	order: Order;
	tote: Tote;
	station: Station;
	charger: Charger;
	fault: Fault;
	task: Task;
	technician: Technician;
	/** Pallet floors only. */
	trailer: Trailer;
	case: Case;
	buffer: BufferStock;
}

export type EntityKind = keyof EntityTypes;

export const ENTITY_KINDS: readonly EntityKind[] = [
	'robot',
	'pod',
	'sku',
	'inventory',
	'order',
	'tote',
	'station',
	'charger',
	'fault',
	'task',
	'technician'
];

/** The tables of a pallet floor: tote's, without inventory and totes, plus trailers, cases and the buffer. */
export const PALLET_ENTITY_KINDS: readonly EntityKind[] = [
	'robot',
	'pod',
	'sku',
	'order',
	'station',
	'charger',
	'fault',
	'task',
	'technician',
	'trailer',
	'case',
	'buffer'
];

/** The tables of a congestion demo floor: robots and chargers, plus the tables the shared systems look in. */
export const CONGESTION_ENTITY_KINDS: readonly EntityKind[] = [
	'robot',
	'pod',
	'order',
	'station',
	'charger',
	'fault',
	'task',
	'technician'
];

/** A typed pointer to an entity, used by events and faults. */
export interface EntityRef {
	kind: EntityKind;
	id: number;
}

export type World = { [K in EntityKind]: Table<EntityTypes[K]> };

/** An empty world with a table for each of `kinds` (every kind by default), created in that order. */
export function createWorld(kinds: readonly EntityKind[] = ENTITY_KINDS): World {
	return Object.fromEntries(kinds.map((kind) => [kind, createTable()])) as World;
}
