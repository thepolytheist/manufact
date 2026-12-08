/**
 * Metrics: running totals kept in the sim state, so they are saved, restored and hashed with
 * everything else. The `metrics` system updates them at the end of every tick from that tick's
 * events and a sample of robot and station states; `metricsSummary` turns them into the figures
 * people read: throughput, cycle time, utilization, idle time, pod reuse and fault repair time.
 * `series` keeps one sample of the running totals per simulated minute, for charts and export.
 */
import type { SimEvent } from './events';
import { stationDown } from './faults/physical';
import type { SimState } from './index';
import { createPlanStats, type PlanStats } from './nav/planner';
import { remove, rows } from './store';
import type { SystemContext } from './systems/context';

/** Cycle times are counted in one-minute buckets up to this many minutes; longer ones share the last. */
const CYCLE_BUCKETS = 480;
/** The rolling window: the last 60 minutes, one bucket each. */
const WINDOW = 60;
/** Samples kept in `series`: seven simulated days of minutes. Past that, the oldest are dropped. */
export const MAX_SERIES = 10_080;

/**
 * The running totals at the end of one simulated minute. Counts are cumulative since the start, so
 * the change over any span is one subtraction; `faultsActive` and `openOrders` are levels at that moment.
 */
export interface MetricSample {
	/** Minutes since the start: the sample is taken as this minute begins (the first is minute 1). */
	minute: number;
	ordersCreated: number;
	ordersShipped: number;
	ordersLate: number;
	ordersException: number;
	/** Orders created and not yet shipped. */
	openOrders: number;
	picks: number;
	unitsPicked: number;
	/** Sum of shipped orders' cycle times, in ticks. With `ordersShipped`, the mean over any span. */
	cycleSum: number;
	/** The longest cycle time of an order shipped during this minute, in ticks; 0 if none shipped. */
	cycleMaxThisMinute: number;
	robotWorking: number;
	robotCharging: number;
	robotFaulted: number;
	robotOther: number;
	/** Pick-station ticks with no pod being worked on, and pick-station ticks in all. */
	stationIdle: number;
	stationTicks: number;
	faultsActive: number;
	/** Faults resolved so far, not counting cancelled ones. */
	faultsResolved: number;
	/** Congestion floors only: the planning totals as they stood. */
	planning?: PlanningSample;
}

/** The planning totals in a minute's sample: cumulative, like the rest of it. */
export interface PlanningSample {
	planCalls: number;
	plansFound: number;
	expansions: number;
	waitingTicks: number;
	robotTicks: number;
	trips: number;
	tripTicks: number;
	freeFlowTicks: number;
	primaryTrips: number;
}

/**
 * Running totals of how the planner copes, kept only on congestion demo floors (absent elsewhere,
 * so other floors' states and hashes are as before). Ticks are sim ticks.
 */
export interface PlanningMetrics {
	/** What the planner did: calls, searches, failures by reason and nodes expanded. */
	planner: PlanStats;
	/** Robot-ticks spent waiting after a failed plan (robot state `waiting`), and robot-ticks in all. */
	waitingTicks: number;
	robotTicks: number;
	/** Times a robot counted as stuck, deadlock cycles found, and robots sent out of someone's way. */
	stuck: number;
	deadlocks: number;
	yields: number;
	/** Trips (charger to charger) finished, their total time, the time they'd take alone on an empty floor, and the longest. */
	trips: number;
	tripTicks: number;
	freeFlowTicks: number;
	tripMax: number;
	/** The same for the primary robot alone, plus its ticks spent waiting. */
	primaryTrips: number;
	primaryTripTicks: number;
	primaryFreeFlowTicks: number;
	primaryTripMax: number;
	primaryWaitingTicks: number;
}

export function createPlanningMetrics(): PlanningMetrics {
	return {
		planner: createPlanStats(),
		waitingTicks: 0,
		robotTicks: 0,
		stuck: 0,
		deadlocks: 0,
		yields: 0,
		trips: 0,
		tripTicks: 0,
		freeFlowTicks: 0,
		tripMax: 0,
		primaryTrips: 0,
		primaryTripTicks: 0,
		primaryFreeFlowTicks: 0,
		primaryTripMax: 0,
		primaryWaitingTicks: 0
	};
}

/** Running totals only pallet floors keep (absent on tote floors). */
export interface PalletMetrics {
	trailersIn: number;
	trailersOut: number;
	/** Inbound pallets taken off trailers, and emptied at depalletizers. */
	palletsReceived: number;
	palletsEmptied: number;
	/** Cases put on the conveyor by depalletizers. */
	casesDepalletized: number;
	/** Outbound pallets built, and loaded onto trailers. */
	palletsBuilt: number;
	palletsLoaded: number;
	/** Cases found damaged at a palletizer and written off. */
	casesWrittenOff: number;
	/** Forklift pallet moves completed. */
	palletMoves: number;
	/** Ticks the conveyor spent jammed. */
	jammedTicks: number;
}

export interface Metrics {
	ordersCreated: number;
	ordersShipped: number;
	/** Shipped after their cutoff. */
	ordersLate: number;
	ordersException: number;
	/** Picks made (each an order line's units from one bin) and the units in them. */
	picks: number;
	unitsPicked: number;
	/** Units that left on a carrier; units written off at the problem-solve desk; units that vanished from bins. */
	unitsShipped: number;
	unitsWrittenOff: number;
	unitsLost: number;
	/** Pod trips completed (lifted, presented, put back), and the picks those trips made. */
	podVisits: number;
	visitPicks: number;
	/** Order cycle time, creation to shipping, in ticks; plus counts per minute of cycle time. */
	cycleSum: number;
	cycleMax: number;
	cycleBuckets: number[];
	/** Robot-ticks spent on pod trips, charging, faulted, or otherwise (idle, parking, yielding). */
	robotTicks: { working: number; charging: number; faulted: number; other: number };
	/** Ticks counted, and per pick station the ticks with no pod being worked on. */
	ticks: number;
	stationIdleTicks: Record<number, number>;
	/** Rolling window: per minute slot, which minute it holds and its shipped orders and picks. */
	windowMinute: number[];
	windowOrders: number[];
	windowPicks: number[];
	/** The longest cycle time shipped in the current minute, in ticks: the next sample's `cycleMaxThisMinute`. */
	minuteCycleMax: number;
	/** One sample per minute, oldest first; at most `MAX_SERIES`. */
	series: MetricSample[];
	/** Pallet floors only. */
	pallet?: PalletMetrics;
	/** Congestion demo floors only. */
	planning?: PlanningMetrics;
}

export function createPalletMetrics(): PalletMetrics {
	return {
		trailersIn: 0,
		trailersOut: 0,
		palletsReceived: 0,
		palletsEmptied: 0,
		casesDepalletized: 0,
		palletsBuilt: 0,
		palletsLoaded: 0,
		casesWrittenOff: 0,
		palletMoves: 0,
		jammedTicks: 0
	};
}

export function createMetrics(pickStationIds: readonly number[]): Metrics {
	return {
		ordersCreated: 0,
		ordersShipped: 0,
		ordersLate: 0,
		ordersException: 0,
		picks: 0,
		unitsPicked: 0,
		unitsShipped: 0,
		unitsWrittenOff: 0,
		unitsLost: 0,
		podVisits: 0,
		visitPicks: 0,
		cycleSum: 0,
		cycleMax: 0,
		cycleBuckets: new Array(CYCLE_BUCKETS + 1).fill(0),
		robotTicks: { working: 0, charging: 0, faulted: 0, other: 0 },
		ticks: 0,
		stationIdleTicks: Object.fromEntries(pickStationIds.map((id) => [id, 0])),
		windowMinute: new Array(WINDOW).fill(-1),
		windowOrders: new Array(WINDOW).fill(0),
		windowPicks: new Array(WINDOW).fill(0),
		minuteCycleMax: 0,
		series: []
	};
}

const minuteOf = (tick: number, tickMs: number): number => Math.floor((tick * tickMs) / 60_000);

/** The window slot for `minute`, cleared first if it still holds an older minute. */
function slot(m: Metrics, minute: number): number {
	const i = minute % WINDOW;
	if (m.windowMinute[i] !== minute) {
		m.windowMinute[i] = minute;
		m.windowOrders[i] = 0;
		m.windowPicks[i] = 0;
	}
	return i;
}

/**
 * Updates the metrics with the tick just run: `events` are the ones it emitted. `busy`, when given,
 * names the stations that worked this tick; by default it is the pick stations with a pod being served.
 */
export function recordMetrics(ctx: SystemContext, events: readonly SimEvent[], busy?: ReadonlySet<number>): void {
	const { state } = ctx;
	const m = state.metrics;
	const { world, clock } = state;
	const end = ctx.now + 1;
	const i = slot(m, minuteOf(end, clock.tickMs));
	for (const e of events) {
		switch (e.type) {
			case 'OrderCreated':
				m.ordersCreated++;
				break;
			case 'ItemPicked':
				m.picks++;
				m.unitsPicked += e.qty;
				m.windowPicks[i] = (m.windowPicks[i] as number) + 1;
				break;
			case 'OrderShipped': {
				m.ordersShipped++;
				if (e.late) m.ordersLate++;
				m.windowOrders[i] = (m.windowOrders[i] as number) + 1;
				const order = world.order.rows[e.refs[0]?.id as number];
				if (order) {
					const cycle = end - order.createdTick;
					m.cycleSum += cycle;
					m.cycleMax = Math.max(m.cycleMax, cycle);
					m.minuteCycleMax = Math.max(m.minuteCycleMax, cycle);
					const b = Math.min(CYCLE_BUCKETS, minuteOf(cycle, clock.tickMs));
					m.cycleBuckets[b] = (m.cycleBuckets[b] as number) + 1;
				}
				break;
			}
			case 'OrderStatusChanged':
				if (e.to === 'exception') m.ordersException++;
				break;
			case 'TaskCompleted':
				if (e.kind === 'fetchPod') {
					m.podVisits++;
					m.visitPicks += e.picks;
				}
				break;
		}
	}

	m.ticks++;
	const busyStations = new Set<number>();
	for (const robot of rows(world.robot)) {
		const task = robot.taskId === null ? undefined : world.task.rows[robot.taskId];
		if (robot.state === 'faulted') m.robotTicks.faulted++;
		else if (task?.kind === 'fetchPod' || task?.kind === 'movePallet') {
			m.robotTicks.working++;
			if (task.kind === 'fetchPod' && task.phase === 'atStation' && task.stationId !== null) busyStations.add(task.stationId);
		} else if (task?.kind === 'charge' || robot.state === 'charging') m.robotTicks.charging++;
		else m.robotTicks.other++;
	}
	for (const id of Object.keys(m.stationIdleTicks)) {
		// A station that is down isn't idle: it can't work. It still counts in the total.
		const station = world.station.rows[Number(id)];
		const down = station !== undefined && stationDown(world, station);
		if (!(busy ?? busyStations).has(Number(id)) && !down) m.stationIdleTicks[Number(id)] = (m.stationIdleTicks[Number(id)] as number) + 1;
	}
	// The tick ended on or past a minute boundary: sample the totals, then forget old shipped orders.
	const minute = minuteOf(end, clock.tickMs);
	if (minute > minuteOf(ctx.now, clock.tickMs)) {
		sample(state, minute);
		forgetShipped(state);
	}
}

/**
 * Deletes the oldest shipped orders (by ship tick, then id) past `keepShippedOrders`, so a long run's
 * order table stays bounded. Open and exception orders are never forgotten; the running totals
 * already counted the forgotten ones.
 */
export function forgetShipped(state: SimState): number {
	const shipped = rows(state.world.order).filter((o) => o.status === 'shipped');
	const excess = shipped.length - state.settings.keepShippedOrders;
	if (excess <= 0) return 0;
	shipped.sort((a, b) => (a.shippedTick ?? 0) - (b.shippedTick ?? 0) || a.id - b.id);
	for (const order of shipped.slice(0, excess)) remove(state.world.order, order.id);
	return excess;
}

/** Appends the totals as they stand to `series`, dropping the oldest sample past `MAX_SERIES`. */
function sample(state: SimState, minute: number): void {
	const m = state.metrics;
	let faultsActive = 0;
	let faultsResolved = 0;
	for (const f of rows(state.world.fault)) {
		if (f.phase === 'resolved') {
			if (!f.cancelled) faultsResolved++;
		} else if (f.phase !== 'scheduled') faultsActive++;
	}
	const stations = Object.values(m.stationIdleTicks);
	m.series.push({
		minute,
		ordersCreated: m.ordersCreated,
		ordersShipped: m.ordersShipped,
		ordersLate: m.ordersLate,
		ordersException: m.ordersException,
		openOrders: m.ordersCreated - m.ordersShipped,
		picks: m.picks,
		unitsPicked: m.unitsPicked,
		cycleSum: m.cycleSum,
		cycleMaxThisMinute: m.minuteCycleMax,
		robotWorking: m.robotTicks.working,
		robotCharging: m.robotTicks.charging,
		robotFaulted: m.robotTicks.faulted,
		robotOther: m.robotTicks.other,
		stationIdle: stations.reduce((a, b) => a + b, 0),
		stationTicks: stations.length * m.ticks,
		faultsActive,
		faultsResolved,
		...(m.planning
			? {
					planning: {
						planCalls: m.planning.planner.calls,
						plansFound: m.planning.planner.found,
						expansions: m.planning.planner.expansions,
						waitingTicks: m.planning.waitingTicks,
						robotTicks: m.planning.robotTicks,
						trips: m.planning.trips,
						tripTicks: m.planning.tripTicks,
						freeFlowTicks: m.planning.freeFlowTicks,
						primaryTrips: m.planning.primaryTrips
					}
				}
			: {})
	});
	m.minuteCycleMax = 0;
	if (m.series.length > MAX_SERIES) m.series.shift();
}

export interface MetricsSummary {
	simHours: number;
	ordersCreated: number;
	ordersShipped: number;
	ordersLate: number;
	ordersException: number;
	/**
	 * Hourly rates of orders shipped and picks made over the last hour, or the run so far if shorter.
	 * Counts are kept per minute, so the window is the current minute so far plus the 59 before it,
	 * and a minute leaves it whole. Orders ship in carrier batches, so `ordersPerHour` moves in
	 * steps; `linesPerHour` is the smoother measure.
	 */
	ordersPerHour: number;
	linesPerHour: number;
	unitsPicked: number;
	/** Units written off at the problem-solve desk (wrong item, wrong label or surplus). */
	unitsWrittenOff: number;
	/** Creation to shipping, in minutes; null until an order has shipped. p50 and p95 are to the minute. */
	cycleMinutes: { mean: number; p50: number; p95: number; max: number } | null;
	/** Share of robot time spent on pod trips, and charging. */
	robotUtilization: number;
	chargingShare: number;
	/** Share of pick-station time with no pod being worked on, over all pick stations. */
	stationIdleShare: number;
	/** Picks per completed pod visit, counting only trips that are done: above 1 means pods serve several lines or orders per trip. */
	picksPerVisit: number;
	/** Mean time from a fault taking effect to its resolution, in minutes; null until one has resolved. Cancelled faults don't count. */
	faultMttrMinutes: number | null;
	/** Faults in effect now (taken effect, not resolved), and resolved so far (cancelled ones not counted). */
	faults: { active: number; resolved: number };
	/** A pallet floor's own totals (absent on tote floors). */
	pallet?: PalletMetrics;
	/** A congestion floor's planning figures (absent elsewhere). */
	planning?: PlanningSummary;
}

/** How the planner copes, as people read it. Times are in seconds. */
export interface PlanningSummary {
	/** The running totals as kept. */
	totals: PlanningMetrics;
	/** Share of plan calls that found a plan; 0 before the first call. */
	successRate: number;
	/** Mean nodes expanded per plan call. */
	expansionsPerCall: number;
	/** Plan calls per simulated second. */
	callsPerSecond: number;
	/** Share of robot time spent waiting after a failed plan. */
	waitingShare: number;
	/** Share of failed searches by reason (each 0 to 1); all 0 before the first failure. */
	failShares: { noStart: number; goalHeld: number; walledOff: number; limit: number; exhausted: number };
	/** Mean and longest trip time, and the congestion factor: total trip time over what the trips would take alone. Null before a trip ends. */
	trip: { meanSeconds: number; maxSeconds: number; congestionFactor: number } | null;
	/** The same for the primary robot, plus the share of its time it spent waiting. */
	primary: { trips: number; meanSeconds: number | null; maxSeconds: number | null; congestionFactor: number | null; waitingShare: number };
}

/** The planning figures of a congestion floor's metrics. */
export function planningSummary(p: PlanningMetrics, ticks: number, tickMs: number): PlanningSummary {
	const s = p.planner;
	const seconds = (t: number) => round((t * tickMs) / 1000, 1);
	const share = (n: number, of: number) => (of === 0 ? 0 : round(n / of, 3));
	const fails = s.failNoStart + s.failGoalHeld + s.failWalledOff + s.failLimit + s.failExhausted;
	return {
		totals: { ...p, planner: { ...s } },
		successRate: share(s.found, s.calls),
		expansionsPerCall: s.calls === 0 ? 0 : round(s.expansions / s.calls),
		callsPerSecond: ticks === 0 ? 0 : round(s.calls / ((ticks * tickMs) / 1000), 2),
		waitingShare: share(p.waitingTicks, p.robotTicks),
		failShares: {
			noStart: share(s.failNoStart, fails),
			goalHeld: share(s.failGoalHeld, fails),
			walledOff: share(s.failWalledOff, fails),
			limit: share(s.failLimit, fails),
			exhausted: share(s.failExhausted, fails)
		},
		trip:
			p.trips === 0
				? null
				: {
						meanSeconds: seconds(p.tripTicks / p.trips),
						maxSeconds: seconds(p.tripMax),
						congestionFactor: p.freeFlowTicks === 0 ? 0 : round(p.tripTicks / p.freeFlowTicks, 2)
					},
		primary: {
			trips: p.primaryTrips,
			meanSeconds: p.primaryTrips === 0 ? null : seconds(p.primaryTripTicks / p.primaryTrips),
			maxSeconds: p.primaryTrips === 0 ? null : seconds(p.primaryTripMax),
			congestionFactor: p.primaryTrips === 0 || p.primaryFreeFlowTicks === 0 ? null : round(p.primaryTripTicks / p.primaryFreeFlowTicks, 2),
			waitingShare: share(p.primaryWaitingTicks, ticks)
		}
	};
}

const round = (x: number, places = 2) => Math.round(x * 10 ** places) / 10 ** places;

/** The figures people read, from the running totals. */
export function metricsSummary(state: SimState): MetricsSummary {
	const m = state.metrics;
	const { tickMs, tick } = state.clock;
	const toMinutes = (ticks: number) => (ticks * tickMs) / 60_000;
	const now = minuteOf(tick, tickMs);
	let orders = 0;
	let picks = 0;
	for (let i = 0; i < WINDOW; i++) {
		if ((m.windowMinute[i] as number) > now - WINDOW) {
			orders += m.windowOrders[i] as number;
			picks += m.windowPicks[i] as number;
		}
	}
	// The window holds the current minute so far and the 59 whole minutes before it, so the rates
	// are over that span (or the run so far, if shorter), not over a full hour.
	const spanMinutes = toMinutes(tick) - Math.max(0, now - (WINDOW - 1));
	const windowHours = spanMinutes / 60 || 1;

	const percentile = (p: number) => {
		const target = Math.ceil(p * m.ordersShipped);
		let seen = 0;
		for (let b = 0; b < m.cycleBuckets.length; b++) {
			seen += m.cycleBuckets[b] as number;
			if (seen >= target) return b + 1;
		}
		return m.cycleBuckets.length;
	};
	const robotTotal = m.robotTicks.working + m.robotTicks.charging + m.robotTicks.faulted + m.robotTicks.other;
	const stations = Object.values(m.stationIdleTicks);
	const stationTotal = stations.length * m.ticks;
	const allFaults = rows(state.world.fault);
	const resolved = allFaults.filter((f) => f.phase === 'resolved' && !f.cancelled);
	const active = allFaults.filter((f) => f.phase !== 'resolved' && f.phase !== 'scheduled').length;

	return {
		simHours: round(toMinutes(tick) / 60, 3),
		ordersCreated: m.ordersCreated,
		ordersShipped: m.ordersShipped,
		ordersLate: m.ordersLate,
		ordersException: m.ordersException,
		ordersPerHour: round(orders / windowHours, 1),
		linesPerHour: round(picks / windowHours, 1),
		unitsPicked: m.unitsPicked,
		unitsWrittenOff: m.unitsWrittenOff,
		cycleMinutes:
			m.ordersShipped === 0
				? null
				: {
						mean: round(toMinutes(m.cycleSum / m.ordersShipped), 1),
						p50: percentile(0.5),
						p95: percentile(0.95),
						max: round(toMinutes(m.cycleMax), 1)
					},
		robotUtilization: robotTotal === 0 ? 0 : round(m.robotTicks.working / robotTotal, 3),
		chargingShare: robotTotal === 0 ? 0 : round(m.robotTicks.charging / robotTotal, 3),
		stationIdleShare: stationTotal === 0 ? 0 : round(stations.reduce((a, b) => a + b, 0) / stationTotal, 3),
		picksPerVisit: m.podVisits === 0 ? 0 : round(m.visitPicks / m.podVisits),
		faultMttrMinutes:
			resolved.length === 0
				? null
				: round(resolved.reduce((n, f) => n + toMinutes((f.resolvedTick as number) - f.startTick), 0) / resolved.length, 1),
		faults: { active, resolved: resolved.length },
		// Left out on tote floors, so their summaries are as before.
		...(m.pallet ? { pallet: { ...m.pallet } } : {}),
		...(m.planning ? { planning: planningSummary(m.planning, m.ticks, tickMs) } : {})
	};
}
