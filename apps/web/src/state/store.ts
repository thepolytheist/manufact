/**
 * UI state, fed by worker messages. Panels read it through `useApp`; the 3D view reads robot
 * poses straight from the bridge's frame buffers instead, so moving robots never re-render React.
 * `reduce` is the pure part: what a message changes.
 */
import {
	type DiffMessage,
	type FaultView,
	type InspectMessage,
	ORDER_STATUSES,
	type OrderView,
	type OverlayMessage,
	type PalletDiff,
	type ReadyMessage,
	type Scenario,
	type StationView,
	type TechnicianView,
	type WorkerMessage
} from '@manufact/protocol';
import { type EntityRef, MAX_SERIES, type MetricSample, type MetricsSummary, type OrderStatus } from '@manufact/sim-core';
import { create } from 'zustand';

export { ORDER_STATUSES };

export type CameraMode = 'orbit' | 'top' | 'follow';

export interface ClockView {
	tick: number;
	paused: boolean;
	speed: number;
	actualSpeed: number;
	/** The furthest tick recorded on this branch; the scrubber's end. */
	head: number;
	/** Behind the head, replaying the recording (a change here branches the run). */
	replaying: boolean;
	/** Where a seek in progress is heading, or null. */
	seekTarget: number | null;
}

export interface AppState {
	ready: ReadyMessage | null;
	/** The scenario as it now stands: the loaded one plus the settings and speed changes applied since. */
	scenario: Scenario | null;
	/** The settings panel is open (it takes the inspector's place). */
	settingsOpen: boolean;
	/** The metrics dashboard is open. */
	metricsOpen: boolean;
	clock: ClockView;
	/** The orders the page keeps: every open order, and the newest finished ones up to `MAX_ORDERS` in all. */
	orders: ReadonlyMap<number, OrderView>;
	/** Every order in the run per status, from the worker (`orders` may hold fewer). */
	counts: Record<OrderStatus, number>;
	/** Metric samples, one per simulated minute, oldest first; at most `MAX_SERIES`. */
	series: readonly MetricSample[];
	stations: readonly StationView[];
	metrics: MetricsSummary | null;
	/** Every fault seen this run, by id. */
	faults: ReadonlyMap<number, FaultView>;
	technicians: readonly TechnicianView[];
	droppedPods: DiffMessage['droppedPods'];
	/** A pallet floor's trailers, standing pallets and case buffer, from the latest diff; null on other floors. */
	pallet: PalletState | null;
	selection: EntityRef | null;
	/** The latest view of the selection; null until it arrives. */
	inspect: InspectMessage | null;
	overlays: { paths: boolean; heat: boolean };
	overlay: OverlayMessage | null;
	camera: CameraMode;
	/** Recent errors from the worker, newest last. */
	errors: readonly string[];
	/** The run stopped on an error and won't advance until a scenario loads again. */
	stopped: boolean;
	/** A one-off message, such as a URL parameter that was ignored. */
	notice: string | null;
	/** The sidecar the sim runs in (a ws:// address), or null for the page's own Web Worker. */
	sidecar: string | null;
	/** A sidecar the page could switch to (the one in use, or one the desktop app started), or null. */
	sidecarAvailable: string | null;
}

export type PalletState = Pick<PalletDiff, 'trailers' | 'pallets' | 'buffer'>;

/** Errors kept for display. */
const MAX_ERRORS = 5;
/**
 * Orders the page keeps. Past this, the oldest shipped orders are dropped, so a long run doesn't
 * grow the page without bound; open orders are always kept. The worker keeps more (see the
 * `keepShippedOrders` setting), and the orders CSV exports what it keeps.
 */
export const MAX_ORDERS = 5000;

/** Drops the oldest shipped orders (by id) until at most `max` remain, or only open ones are left. */
export function capOrders(orders: Map<number, OrderView>, max = MAX_ORDERS): void {
	if (orders.size <= max) return;
	const shipped = [...orders.values()].filter((o) => o.status === 'shipped').map((o) => o.id);
	shipped.sort((a, b) => a - b);
	for (const id of shipped) {
		if (orders.size <= max) return;
		orders.delete(id);
	}
}

const zeroCounts = (): Record<OrderStatus, number> => Object.fromEntries(ORDER_STATUSES.map((s) => [s, 0])) as Record<OrderStatus, number>;

export function initialState(): AppState {
	return {
		ready: null,
		scenario: null,
		settingsOpen: false,
		metricsOpen: false,
		clock: { tick: 0, paused: false, speed: 1, actualSpeed: 0, head: 0, replaying: false, seekTarget: null },
		orders: new Map(),
		counts: zeroCounts(),
		series: [],
		stations: [],
		metrics: null,
		faults: new Map(),
		technicians: [],
		droppedPods: [],
		pallet: null,
		selection: null,
		inspect: null,
		overlays: { paths: false, heat: false },
		overlay: null,
		camera: 'orbit',
		errors: [],
		stopped: false,
		notice: null,
		sidecar: null,
		sidecarAvailable: null
	};
}

const sameRef = (a: EntityRef | null, b: EntityRef | null) => a !== null && b !== null && a.kind === b.kind && a.id === b.id;

/** What a worker message changes. Frames only move the clock; the scene reads their poses from the bridge. */
export function reduce(state: AppState, message: WorkerMessage): Partial<AppState> {
	switch (message.type) {
		case 'ready':
			return {
				ready: message,
				scenario: message.scenario,
				clock: { tick: 0, paused: false, speed: message.scenario.speed, actualSpeed: 0, head: 0, replaying: false, seekTarget: null },
				orders: new Map(),
				counts: zeroCounts(),
				series: [],
				stations: [],
				metrics: null,
				faults: new Map(),
				technicians: [],
				droppedPods: [],
				pallet: null,
				selection: null,
				inspect: null,
				overlay: null,
				errors: [],
				stopped: false,
				// Nothing is selected on the new floor, so there is no robot to follow: frame the floor instead.
				...(state.camera === 'follow' ? { camera: 'orbit' as const } : {})
			};
		case 'scenario':
			return { scenario: message.scenario };
		case 'frame':
			return {
				clock: {
					tick: message.tick,
					paused: message.paused,
					speed: message.speed,
					actualSpeed: message.actualSpeed,
					head: message.head,
					replaying: message.replaying,
					seekTarget: message.seekTarget
				}
			};
		case 'diff': {
			const update: Partial<AppState> = {
				stations: message.stations,
				metrics: message.metrics,
				technicians: message.technicians,
				droppedPods: message.droppedPods,
				pallet: message.facility === 'palletShip' ? { trailers: message.trailers, pallets: message.pallets, buffer: message.buffer } : null
			};
			// A full diff (after a seek) replaces what the page holds: orders and faults from the old
			// position may not exist yet at the new one.
			const full = message.full === true;
			if (full || message.faults.length > 0) {
				const faults = new Map(full ? [] : state.faults);
				for (const f of message.faults) faults.set(f.id, f);
				update.faults = faults;
			}
			if (full || message.orders.length > 0) {
				const orders = new Map(full ? [] : state.orders);
				for (const order of message.orders) orders.set(order.id, order);
				capOrders(orders);
				update.orders = orders;
			}
			update.counts = message.orderCounts;
			if (full || message.samples.length > 0) {
				const series = [...(full ? [] : state.series), ...message.samples];
				update.series = series.length > MAX_SERIES ? series.slice(-MAX_SERIES) : series;
			}
			if (full) {
				// What is selected may not exist at the new position; its next view says so.
				update.inspect = null;
			}
			return update;
		}
		case 'inspect':
			// A view of something no longer selected arrives late after a new click: drop it.
			return sameRef(state.selection, message.ref) ? { inspect: message } : {};
		case 'export':
			// The bridge saves the file; nothing to keep.
			return {};
		case 'notice':
			return { notice: message.message };
		case 'overlay':
			return { overlay: message.paths === null && message.heat === null ? null : message };
		case 'error':
			// Before the first ready there is no run to keep: even a refused load means nothing started.
			return {
				errors: [...state.errors, message.message].slice(-MAX_ERRORS),
				...(message.fatal || state.ready === null ? { stopped: true, clock: { ...state.clock, paused: true, actualSpeed: 0 } } : {})
			};
	}
}

export const useApp = create<AppState>()(() => initialState());

export function dispatch(message: WorkerMessage): void {
	useApp.setState((state) => reduce(state, message));
}

/** Where pallet `id` stands on the floor now, from the latest diff; undefined if it is carried or gone. */
export const standingPallet = (id: number): { x: number; z: number } | undefined =>
	useApp.getState().pallet?.pallets.find((p) => p.id === id)?.cell;
