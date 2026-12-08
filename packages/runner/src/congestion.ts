/**
 * What the runner sends for a congestion demo floor: its chargers and which robot is the primary.
 * Robots, chargers and the inspector use the shared views; the planning figures travel in every
 * diff's `metrics.planning`. Also `timedPlanner`, which measures how long planning takes on the
 * host's clock, outside the sim's state.
 */
import type { CongestionWorld } from '@manufact/protocol';
import {
	type MetricSample,
	type PathPlanner,
	type PlanContext,
	type PlanningSample,
	type PlanRequest,
	primaryRobot,
	rows,
	type SimState
} from '@manufact/sim-core';
import { elapsed, toCsv } from './csv';

export function congestionWorld(state: SimState): CongestionWorld {
	if (!state.layout) throw new Error('the sim has no floor');
	return {
		facility: 'congestion',
		layout: state.layout,
		stations: [],
		chargers: rows(state.world.charger).map(({ id, cell }) => ({ id, cell })),
		primaryRobotId: primaryRobot(state.world)?.id ?? null
	};
}

/** Wall-clock time spent planning, on the host's clock. Not part of the sim's state, so it never touches a hash. */
export interface PlanTiming {
	calls: number;
	ms: number;
	maxMs: number;
}

/**
 * Wraps a planner so every call is timed with `now` (milliseconds, e.g. `performance.now`). Plans
 * are the inner planner's, unchanged, so a run with it gives the same states as one without.
 */
export function timedPlanner(inner: PathPlanner, now: () => number): PathPlanner & { timing: PlanTiming } {
	const timing: PlanTiming = { calls: 0, ms: 0, maxMs: 0 };
	return {
		name: inner.name,
		timing,
		plan(request: PlanRequest, ctx: PlanContext) {
			const start = now();
			try {
				return inner.plan(request, ctx);
			} finally {
				const took = now() - start;
				timing.calls++;
				timing.ms += took;
				timing.maxMs = Math.max(timing.maxMs, took);
			}
		}
	};
}

export const PLANNING_HEADER = [
	'minute',
	'elapsed',
	'plan_calls',
	'plans_found',
	'success_rate',
	'expansions',
	'waiting_share',
	'trips',
	'mean_trip_s',
	'congestion_factor',
	'primary_trips'
] as const;

const ZERO: PlanningSample = {
	planCalls: 0,
	plansFound: 0,
	expansions: 0,
	waitingTicks: 0,
	robotTicks: 0,
	trips: 0,
	tripTicks: 0,
	freeFlowTicks: 0,
	primaryTrips: 0
};

/**
 * One row per simulated minute of a congestion floor's planning totals. Counts are cumulative; the
 * rates and shares are over that minute alone: empty when nothing happened in it, or when the
 * minute before it was dropped from the series.
 */
export function planningCsv(series: readonly MetricSample[], tickMs: number): string {
	const body = series.flatMap((s, i) => {
		const p = s.planning;
		if (!p) return [];
		// Minute 1 counts from zero. A later sample with none before it (the oldest were dropped past
		// MAX_SERIES) has no minute to compare with, so its per-minute cells are left empty.
		const prev = i > 0 ? series[i - 1]?.planning : s.minute === 1 ? ZERO : undefined;
		const d = (key: keyof typeof p) => (prev ? p[key] - prev[key] : 0);
		const ratio = (n: number, of: number) => (prev && of > 0 ? n / of : null);
		return [
			[
				s.minute,
				elapsed(s.minute * 60_000),
				p.planCalls,
				p.plansFound,
				ratio(d('plansFound'), d('planCalls')),
				p.expansions,
				ratio(d('waitingTicks'), d('robotTicks')),
				p.trips,
				prev && d('trips') > 0 ? (d('tripTicks') * tickMs) / 1000 / d('trips') : null,
				ratio(d('tripTicks'), d('freeFlowTicks')),
				p.primaryTrips
			]
		];
	});
	return toCsv(PLANNING_HEADER, body);
}
