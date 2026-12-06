/**
 * UI state, fed by worker messages. Panels read it through `useApp`; the 3D view reads robot
 * poses straight from the bridge's frame buffers instead, so moving robots never re-render React.
 * `reduce` is the pure part: what a message changes.
 */
import type {
	DiffMessage,
	FaultView,
	InspectMessage,
	OrderView,
	OverlayMessage,
	ReadyMessage,
	Scenario,
	StationView,
	TechnicianView,
	WorkerMessage
} from '@manufact/protocol';
import type { EntityRef, MetricsSummary, OrderStatus } from '@manufact/sim-core';
import { create } from 'zustand';

export const ORDER_STATUSES: readonly OrderStatus[] = ['pending', 'allocated', 'picking', 'packing', 'shipped', 'exception'];

export type CameraMode = 'orbit' | 'top' | 'follow';

export interface ClockView {
	tick: number;
	paused: boolean;
	speed: number;
	actualSpeed: number;
}

export interface AppState {
	ready: ReadyMessage | null;
	/** The scenario as it now stands: the loaded one plus the settings and speed changes applied since. */
	scenario: Scenario | null;
	/** The settings panel is open (it takes the inspector's place). */
	settingsOpen: boolean;
	clock: ClockView;
	orders: ReadonlyMap<number, OrderView>;
	/** Orders per status, kept in step with `orders`. */
	counts: Record<OrderStatus, number>;
	stations: readonly StationView[];
	metrics: MetricsSummary | null;
	/** Every fault seen this run, by id. */
	faults: ReadonlyMap<number, FaultView>;
	technicians: readonly TechnicianView[];
	droppedPods: DiffMessage['droppedPods'];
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
}

/** Errors kept for display. */
const MAX_ERRORS = 5;

const zeroCounts = (): Record<OrderStatus, number> => Object.fromEntries(ORDER_STATUSES.map((s) => [s, 0])) as Record<OrderStatus, number>;

export function initialState(): AppState {
	return {
		ready: null,
		scenario: null,
		settingsOpen: false,
		clock: { tick: 0, paused: false, speed: 1, actualSpeed: 0 },
		orders: new Map(),
		counts: zeroCounts(),
		stations: [],
		metrics: null,
		faults: new Map(),
		technicians: [],
		droppedPods: [],
		selection: null,
		inspect: null,
		overlays: { paths: false, heat: false },
		overlay: null,
		camera: 'orbit',
		errors: [],
		stopped: false,
		notice: null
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
				clock: { tick: 0, paused: false, speed: message.scenario.speed, actualSpeed: 0 },
				orders: new Map(),
				counts: zeroCounts(),
				stations: [],
				metrics: null,
				faults: new Map(),
				technicians: [],
				droppedPods: [],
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
			return { clock: { tick: message.tick, paused: message.paused, speed: message.speed, actualSpeed: message.actualSpeed } };
		case 'diff': {
			const update: Partial<AppState> = {
				stations: message.stations,
				metrics: message.metrics,
				technicians: message.technicians,
				droppedPods: message.droppedPods
			};
			if (message.faults.length > 0) {
				const faults = new Map(state.faults);
				for (const f of message.faults) faults.set(f.id, f);
				update.faults = faults;
			}
			if (message.orders.length > 0) {
				const orders = new Map(state.orders);
				const counts = { ...state.counts };
				for (const order of message.orders) {
					const before = orders.get(order.id);
					if (before) counts[before.status]--;
					counts[order.status]++;
					orders.set(order.id, order);
				}
				update.orders = orders;
				update.counts = counts;
			}
			return update;
		}
		case 'inspect':
			// A view of something no longer selected arrives late after a new click: drop it.
			return sameRef(state.selection, message.ref) ? { inspect: message } : {};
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
