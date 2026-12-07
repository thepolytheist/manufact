/**
 * Domain events: the record of what happened, when, and to which entities. Systems emit them;
 * the inspector's timelines, metrics and replay read them. The log is append-only.
 *
 * Events are a derived record, not state: the state hash doesn't cover them, and a run
 * restored from a snapshot starts a fresh log.
 */
import type { SimCommand } from './commands';
import { cloneJson, deepFreeze } from './json';
import type { EntityKind, EntityRef, FaultSource, FaultType, OrderStatus, TaskKind } from './model';

/** Payload of each event type. Add a type here and `SimEvent` and `emit` pick it up. */
export interface EventPayloads {
	SimStarted: { seed: number; engineVersion: string };
	CommandApplied: { command: SimCommand };
	OrderCreated: { lines: number; priority: number };
	OrderStatusChanged: { from: OrderStatus; to: OrderStatus };
	/** An order moved to another pick station because its own went down. */
	OrderRerouted: { from: number; to: number };
	/** A pod trip was sent to another pick station because its own went down. */
	TaskRerouted: { from: number; to: number };
	PodAssigned: { stationId: number };
	RobotArrived: { x: number; z: number };
	ItemPicked: { skuId: number; qty: number };
	/** A fault took effect. Refs: the fault, its target. */
	FaultInjected: { fault: FaultType; source: FaultSource };
	/** The system noticed it. */
	FaultDetected: { fault: FaultType };
	/** Repair started (a technician on site, a reboot, the exception desk). */
	FaultRecovering: { fault: FaultType };
	/** It is over; `cancelled` if it ended before anyone noticed (or never took effect). */
	FaultResolved: { fault: FaultType; cancelled: boolean };
	/** A technician set out for a fault; refs: the fault, the technician, the target. */
	TechnicianDispatched: { fault: FaultType; arriveTick: number };
	/** `late` if it shipped after its cutoff. */
	OrderShipped: { late: boolean };
	/** The pack scan compared a tote with its order: `ok`, or why not. */
	PackVerified: { ok: boolean; reason: string | null };
	TaskCreated: { kind: TaskKind };
	TaskAssigned: { kind: TaskKind };
	/** `picks` is how many picks the trip made: 0 for anything but a pod trip. */
	TaskCompleted: { kind: TaskKind; picks: number };
	/** A robot gave a task back unfinished, e.g. to go and charge. */
	TaskReleased: { kind: TaskKind; reason: string };
	PodLifted: Record<string, never>;
	PodLowered: Record<string, never>;
	ChargingStarted: { battery: number };
	ChargingFinished: { battery: number };
	BatteryDepleted: Record<string, never>;
	/** A robot fault took hold: the robot stopped where it came to rest. */
	RobotStopped: { fault: FaultType };
	/** A robot has failed to find a path for a while. */
	RobotStuck: { sinceTick: number };
	/** Robots waiting on each other in a cycle. */
	DeadlockDetected: { robots: number[] };
	/** A robot was sent out of another's way. */
	RobotYielded: { forRobot: number };
	/** A robotic arm failed to grasp an item; it retries until it runs out of attempts. */
	GraspFailed: { attempt: number };
	/** Placeholder inbound: an empty bin was refilled. */
	/** `qty` units went into the bin; `recounted` if the record was also set to the bin's count. */
	BinRestocked: { inventoryId: number; qty: number; recounted: boolean };
	/** A cycle count set a bin's record to what the bin really holds. */
	BinCounted: { inventoryId: number; before: number; after: number };
	/** The problem-solve desk sorted out a tote that failed its pack scan: units written off, and units still missing (re-picked). */
	ToteSolved: { writtenOff: number; missing: number };
	/** The desk put a re-pick's units into the order's held tote, which goes back to packing. */
	ToteMerged: { units: number };
	/** Pallet floors: a trailer backed onto a dock door. Refs: the trailer, the dock. */
	TrailerArrived: { kind: 'inbound' | 'outbound'; pallets: number };
	/** A trailer left its dock: emptied (inbound) or with `orders` aboard (outbound). */
	TrailerDeparted: { kind: 'inbound' | 'outbound'; orders: number };
	/** A depalletizer finished a pallet: every case is on the conveyor. Refs: the pallet, the station. */
	PalletEmptied: { cases: number };
	/** A palletizer finished an order's pallet. Refs: the order, the pallet, the station. */
	PalletBuilt: { cases: number };
	/** A built pallet went onto a trailer. Refs: the order, the pallet, the trailer, the dock. */
	PalletLoaded: Record<string, never>;
	/** A palletizer's scan found a damaged case: it is written off and the line takes another. */
	CaseDamaged: { skuId: number };
}

export type EventType = keyof EventPayloads;

interface EventHeader<T extends EventType> {
	/** Position in the log, from 0. */
	seq: number;
	tick: number;
	type: T;
	/** The entities involved; the first is the main subject. */
	refs: EntityRef[];
}

export type SimEvent = { [T in EventType]: EventHeader<T> & EventPayloads[T] }[EventType];
export type EventOf<T extends EventType> = Extract<SimEvent, { type: T }>;

export type EventListener = (event: SimEvent) => void;

/** Receives an error a subscriber threw, after every subscriber has seen the event. */
export type ListenerErrorHandler = (error: unknown, event: SimEvent) => void;

const refKey = (kind: EntityKind, id: number) => `${kind}:${id}`;

export interface EventLogOptions {
	/** Receives errors subscribers throw; without it they are rethrown together after each event. */
	onListenerError?: ListenerErrorHandler | undefined;
	/**
	 * Keep about this many of the newest events and forget older ones (unlimited by default). Once
	 * the log passes 1.25 × `retain`, the oldest are dropped down to `retain`, so the work is spread out.
	 */
	retain?: number | undefined;
	/** The seq an empty log starts at (default 0): a log restored from a snapshot continues the numbering. */
	startSeq?: number | undefined;
}

/**
 * Stored events are frozen copies: changing what you passed to `emit`, or an event a query
 * returned, can't change the log. Subscribers are isolated from each other: if one throws, the
 * rest still run, and the errors go to `onListenerError`, or are rethrown together as an
 * AggregateError once every subscriber has been called.
 *
 * `seq` numbers are absolute and never reused. With `retain`, the log keeps only the newest events:
 * `firstSeq` is the oldest still held, and the queries answer from what is held.
 */
export class EventLog {
	private events: SimEvent[] = [];
	/** The seq of `events[0]`. */
	private base = 0;
	/** Event seqs per entity, for timelines. */
	private readonly byEntity = new Map<string, number[]>();
	private readonly listeners = new Set<EventListener>();
	private readonly onListenerError: ListenerErrorHandler | undefined;
	private readonly retain: number;

	constructor(options: EventLogOptions | ListenerErrorHandler = {}) {
		const opts = typeof options === 'function' ? { onListenerError: options } : options;
		this.onListenerError = opts.onListenerError;
		const retain = opts.retain ?? Number.POSITIVE_INFINITY;
		if (!(retain === Number.POSITIVE_INFINITY || (Number.isSafeInteger(retain) && retain >= 1)))
			throw new RangeError(`retain must be a whole number of events, at least 1, got ${retain}`);
		this.retain = retain;
		this.base = opts.startSeq ?? 0;
	}

	/** The seq the next event will get: the number of events ever logged, including any forgotten. */
	get length(): number {
		return this.base + this.events.length;
	}

	/** The seq of the oldest event still held. */
	get firstSeq(): number {
		return this.base;
	}

	/** Appends an event and notifies subscribers. */
	emit<T extends EventType>(tick: number, type: T, refs: EntityRef[], payload: EventPayloads[T]): EventOf<T> {
		const event = deepFreeze(cloneJson({ ...payload, seq: this.length, tick, type, refs })) as unknown as EventOf<T>;
		this.append(event);
		const errors: unknown[] = [];
		for (const listener of [...this.listeners]) {
			try {
				listener(event);
			} catch (error) {
				errors.push(error);
			}
		}
		if (errors.length > 0) {
			if (!this.onListenerError) throw new AggregateError(errors, `${errors.length} event subscriber(s) threw on ${type}`);
			for (const error of errors) this.onListenerError(error, event);
		}
		return event;
	}

	private append(event: SimEvent): void {
		this.events.push(event);
		for (const ref of event.refs) {
			const key = refKey(ref.kind, ref.id);
			const list = this.byEntity.get(key);
			// An event can name the same entity twice; list it once.
			if (list === undefined) this.byEntity.set(key, [event.seq]);
			else if (list[list.length - 1] !== event.seq) list.push(event.seq);
		}
		if (this.events.length > this.retain * 1.25) this.forget(this.events.length - this.retain);
	}

	/** Drops the oldest `count` events, and their timeline entries. */
	private forget(count: number): void {
		this.events = this.events.slice(count);
		this.base += count;
		for (const [key, seqs] of this.byEntity) {
			let i = 0;
			while (i < seqs.length && (seqs[i] as number) < this.base) i++;
			if (i === seqs.length) this.byEntity.delete(key);
			else if (i > 0) this.byEntity.set(key, seqs.slice(i));
		}
	}

	/** Every held event involving `ref`, oldest first; with `limit`, only the last `limit` of them. */
	timeline(ref: EntityRef, limit?: number): SimEvent[] {
		const seqs = this.byEntity.get(refKey(ref.kind, ref.id)) ?? [];
		const from = limit === undefined ? 0 : Math.max(0, seqs.length - Math.max(0, Math.floor(limit)));
		const out: SimEvent[] = [];
		for (let i = from; i < seqs.length; i++) out.push(this.events[(seqs[i] as number) - this.base] as SimEvent);
		return out;
	}

	/**
	 * Held events with `seq` at or after `from`: what a consumer that has seen `from` events hasn't.
	 * Events already forgotten are not returned; compare `firstSeq` to tell.
	 */
	since(from: number): SimEvent[] {
		return this.events.slice(Math.max(0, from - this.base));
	}

	/** Held events of one type. */
	ofType<T extends EventType>(type: T): EventOf<T>[] {
		return this.events.filter((e): e is EventOf<T> => e.type === type);
	}

	/** Calls `listener` for every new event. Returns a function that unsubscribes. */
	subscribe(listener: EventListener): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	/** The held events. */
	toJSON(): SimEvent[] {
		return [...this.events];
	}

	/** A log holding `events`, which must be contiguous; they may start at any seq. */
	static fromJSON(events: readonly SimEvent[], options?: EventLogOptions | ListenerErrorHandler): EventLog {
		const log = new EventLog(options);
		// The first seq, fixed before loading: retention moves `base` on as older events are forgotten.
		const start = events[0]?.seq ?? log.base;
		log.base = start;
		events.forEach((event, i) => {
			if (event.seq !== start + i) throw new Error(`event ${i} has seq ${event.seq}; the log must be contiguous from ${start}`);
			log.append(deepFreeze(cloneJson(event)));
		});
		return log;
	}
}
