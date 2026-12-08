/**
 * What the runner sends depends on the kind of warehouse: the fixtures in `ready`, what a robot
 * frame carries, the facility's rows in each diff, the inspector's views and the CSV exports.
 * Each facility gives the runner these as one `FacilityViews`; everything else the runner does
 * (pacing, recording, seek, faults, technicians, overlays) is the same for all of them.
 */
import type { DiffCommon, DiffMessage, EntityView, StaticWorld } from '@manufact/protocol';
import { type EntityRef, type FacilityKind, get, rows, type SimEvent, type SimState } from '@manufact/sim-core';
import { congestionWorld, planningCsv } from './congestion';
import { metricsCsv, ordersCsv } from './csv';
import { bufferView, palletEntityView, palletStationViews, palletWorld, standingPallets, trailerViews } from './pallet';
import {
	droppedPods,
	entityView,
	fullDiffOrders,
	orderCounts,
	orderView,
	robotFrames,
	staticWorld,
	stationViews,
	tallyOrders,
	touchedOrders
} from './views';

/** The facility's part of a diff: everything but what every diff carries. */
export type FacilityDiff = DiffMessage extends infer D ? (D extends DiffMessage ? Omit<D, keyof DiffCommon> : never) : never;

/** Builds a run's facility rows for each diff, keeping whatever it needs between diffs (running tallies, say). */
export interface FacilityDiffer {
	/**
	 * The rows for the next diff. `events` are the events since the last diff; `full` asks for a
	 * complete picture (after a seek), built from the state rather than from events.
	 */
	next(state: SimState, events: readonly SimEvent[], full: boolean): FacilityDiff;
}

export interface FacilityViews {
	staticWorld(state: SimState): StaticWorld;
	/** One frame of every robot, drawn at `tick` (fractional ticks are between two). */
	robotFrames(state: SimState, tick: number): Float32Array;
	entityView(state: SimState, ref: EntityRef): EntityView | null;
	/** A differ that starts from `state`, as after a load or a seek. */
	differ(state: SimState): FacilityDiffer;
	/** The metrics series as CSV. */
	metricsCsv(state: SimState): string;
	/** The facility's rows (orders) as CSV, with a notice when the sim no longer holds them all. */
	rowsCsv(state: SimState): { csv: string; notice: string | null };
}

/** Orders a full diff carries (the newest), matching what the page keeps. */
export const FULL_DIFF_ORDERS = 5000;

/**
 * Orders for each diff, which every facility sends the same way: the orders events touched since
 * the last diff (every held one, newest kept, after a seek), and running counts per status.
 */
function orderRows(state: SimState) {
	const counts = orderCounts(state);
	return (now: SimState, events: readonly SimEvent[], full: boolean) => {
		const ids = full ? fullDiffOrders(now, FULL_DIFF_ORDERS) : touchedOrders(events);
		const orders = ids.flatMap((id) => {
			const order = get(now.world.order, id);
			return order ? [orderView(order)] : [];
		});
		// After a seek, count from the state it landed on: the re-run's events may not all be held any more.
		if (full) Object.assign(counts, orderCounts(now));
		else tallyOrders(counts, events);
		return { orders, orderCounts: { ...counts } };
	};
}

function rowsCsv(state: SimState): { csv: string; notice: string | null } {
	let held = 0;
	for (const order of rows(state.world.order)) if (order.status === 'shipped') held++;
	const forgotten = state.metrics.ordersShipped - held;
	const keep = state.settings.keepShippedOrders.toLocaleString('en');
	return {
		csv: ordersCsv(state),
		notice:
			forgotten > 0
				? `The orders file covers the newest ${keep} shipped orders; ${forgotten.toLocaleString('en')} earlier ones aren't kept.`
				: null
	};
}

const toteViews: FacilityViews = {
	staticWorld,
	robotFrames,
	entityView,
	differ(state) {
		const orders = orderRows(state);
		return {
			next: (now, events, full) => ({
				facility: 'toteG2P',
				...orders(now, events, full),
				stations: stationViews(now),
				droppedPods: droppedPods(now)
			})
		};
	},
	metricsCsv: (state) => metricsCsv(state.metrics.series, state.clock.tickMs),
	rowsCsv
};

const palletViews: FacilityViews = {
	staticWorld: palletWorld,
	// Forklifts carry pallets the way robots carry pods, so their frames are the same.
	robotFrames,
	entityView: palletEntityView,
	differ(state) {
		const orders = orderRows(state);
		return {
			next: (now, events, full) => ({
				facility: 'palletShip',
				...orders(now, events, full),
				stations: palletStationViews(now),
				trailers: trailerViews(now),
				pallets: standingPallets(now),
				buffer: bufferView(now),
				droppedPods: droppedPods(now)
			})
		};
	},
	metricsCsv: (state) => metricsCsv(state.metrics.series, state.clock.tickMs),
	rowsCsv
};

const congestionViews: FacilityViews = {
	staticWorld: congestionWorld,
	robotFrames,
	entityView,
	differ: (state) => ({
		next: () => ({ facility: 'congestion', orders: [], orderCounts: orderCounts(state), stations: [], droppedPods: [] })
	}),
	metricsCsv: (state) => planningCsv(state.metrics.series, state.clock.tickMs),
	// A congestion floor has no orders.
	rowsCsv: () => ({ csv: '', notice: 'A congestion demo floor has no orders.' })
};

const VIEWS: Readonly<Record<FacilityKind, FacilityViews>> = { toteG2P: toteViews, palletShip: palletViews, congestion: congestionViews };

/** The views for a run of `kind`. */
export function facilityViews(kind: FacilityKind): FacilityViews {
	return VIEWS[kind];
}
