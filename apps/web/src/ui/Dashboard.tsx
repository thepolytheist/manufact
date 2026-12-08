import type { MetricSample, MetricsSummary, PlanningSummary } from '@manufact/sim-core';
import { type ReactNode, useMemo, useState } from 'react';
import { bridge } from '../state/bridge';
import { useApp } from '../state/store';
import { cycleTimes, level, planningCharts, robotShares, rollingRate, windowed } from './charts';
import { LineChart } from './LineChart';

/** Time windows the charts offer, in sim minutes (null: the whole run). */
const WINDOWS: { label: string; minutes: number | null }[] = [
	{ label: '1 h', minutes: 60 },
	{ label: '4 h', minutes: 240 },
	{ label: 'All', minutes: null }
];

const CHART = { width: 262, height: 118 };
const S1 = 'var(--series-1)';
const S2 = 'var(--series-2)';
const S3 = 'var(--series-3)';

const whole = (v: number) => String(Math.round(v));
const oneDecimal = (v: number) => (Math.abs(v) >= 100 ? String(Math.round(v)) : String(Math.round(v * 10) / 10));

function Tile({ label, value, sub, title }: { label: string; value: ReactNode; sub?: ReactNode; title?: string }) {
	return (
		<div className="tile" title={title}>
			<div className="tile-label">{label}</div>
			<div className="tile-value">{value}</div>
			{sub !== undefined && <div className="tile-sub">{sub}</div>}
		</div>
	);
}

/** Headline figures, four live charts over a chosen window, and CSV export of the run. */
export function Dashboard() {
	const open = useApp((s) => s.metricsOpen);
	const metrics = useApp((s) => s.metrics);
	const series = useApp((s) => s.series);
	const tickMs = useApp((s) => s.ready?.tickMs ?? 100);
	const [window, setWindow] = useState<number | null>(60);
	const charts = useMemo(() => buildCharts(series, window, tickMs), [series, window, tickMs]);
	const planning = metrics?.planning;
	if (!open) return null;

	return (
		<section className="dashboard" aria-label="Metrics" data-testid="dashboard">
			<header>
				<h2>Metrics</h2>
				<fieldset className="group">
					<legend className="sr-only">Chart window</legend>
					{WINDOWS.map((w) => (
						<button
							key={w.label}
							type="button"
							aria-pressed={window === w.minutes}
							className={window === w.minutes ? 'on' : ''}
							onClick={() => setWindow(w.minutes)}
						>
							{w.label}
						</button>
					))}
				</fieldset>
				<button type="button" onClick={() => bridge().exportFile('metrics')} title="Every minute's totals and rates, as CSV">
					Metrics CSV
				</button>
				{!planning && (
					<button type="button" onClick={() => bridge().exportFile('orders')} title="Every order in the run, as CSV">
						Orders CSV
					</button>
				)}
				<button type="button" aria-label="Close" onClick={() => useApp.setState({ metricsOpen: false })}>
					×
				</button>
			</header>
			{metrics && planning && <PlanningView metrics={metrics} planning={planning} series={series} window={window} tickMs={tickMs} />}
			{metrics && !planning && (
				<div className="tiles">
					<Tile label="Orders/h" value={metrics.ordersPerHour} sub={`${metrics.linesPerHour} lines/h`} title="Shipped over the last hour" />
					<Tile label="Shipped" value={metrics.ordersShipped} sub={`${metrics.ordersLate} late`} />
					<Tile
						label="Cycle time"
						value={metrics.cycleMinutes ? `${metrics.cycleMinutes.p50} min` : '–'}
						sub={metrics.cycleMinutes ? `p95 ${metrics.cycleMinutes.p95} min` : 'median'}
						title="Creation to shipping: median, and 95th percentile"
					/>
					<Tile
						label="Robots busy"
						value={pct(metrics.robotUtilization)}
						sub={`${pct(metrics.chargingShare)} charging`}
						title="Share of robot time on pod trips"
					/>
					<Tile label="Stations idle" value={pct(metrics.stationIdleShare)} title="Share of station time with nothing to work on" />
					<Tile
						label="Faults"
						value={metrics.faults.active}
						sub={`${metrics.faults.resolved} resolved · MTTR ${metrics.faultMttrMinutes === null ? '–' : `${metrics.faultMttrMinutes} min`}`}
						title="Active now; resolved so far; mean time to repair"
					/>
					{metrics.pallet && (
						<>
							<Tile
								label="Trailers in"
								value={metrics.pallet.trailersIn}
								sub={`${metrics.pallet.trailersOut} dispatched`}
								title="Inbound trailers docked, and outbound trailers dispatched"
							/>
							<Tile
								label="Pallets in"
								value={metrics.pallet.palletsReceived}
								sub={`${metrics.pallet.palletsBuilt} built · ${metrics.pallet.palletsLoaded} loaded`}
								title="Inbound pallets received; outbound pallets loaded and built"
							/>
							<Tile
								label="Cases"
								value={metrics.pallet.casesDepalletized}
								sub={`${metrics.pallet.casesWrittenOff} written off`}
								title="Cases depalletized onto the conveyor; damaged cases written off"
							/>
						</>
					)}
				</div>
			)}
			{!planning && (
				<div className="charts">
					<LineChart
						title="Throughput"
						unit="/h"
						series={[
							{ key: 'orders', label: 'Orders/h', color: S1, points: charts.orders },
							{ key: 'lines', label: 'Lines/h', color: S2, points: charts.lines }
						]}
						xDomain={charts.x}
						format={whole}
						tickMs={tickMs}
						{...CHART}
					/>
					<LineChart
						title="Cycle time of shipped orders"
						unit="min"
						series={[{ key: 'mean', label: 'Mean', color: S1, points: charts.cycle.mean }]}
						band={{ label: 'Longest', upper: charts.cycle.max }}
						xDomain={charts.x}
						format={oneDecimal}
						tickMs={tickMs}
						{...CHART}
					/>
					<LineChart
						title="Robot time, per 10 min"
						unit="%"
						series={[
							{ key: 'working', label: 'Working', color: S1, points: charts.robots.working },
							{ key: 'charging', label: 'Charging', color: S2, points: charts.robots.charging },
							{ key: 'faulted', label: 'Faulted', color: S3, points: charts.robots.faulted }
						]}
						xDomain={charts.x}
						yMax={100}
						format={whole}
						tickMs={tickMs}
						{...CHART}
					/>
					<LineChart
						title="Open orders"
						unit="orders"
						series={[{ key: 'open', label: 'Open orders', color: S1, points: charts.open }]}
						xDomain={charts.x}
						format={whole}
						integer
						tickMs={tickMs}
						{...CHART}
					/>
					<LineChart
						title="Faults active"
						unit="faults"
						series={[{ key: 'faults', label: 'Faults active', color: S1, points: charts.faults }]}
						xDomain={charts.x}
						format={whole}
						integer
						tickMs={tickMs}
						{...CHART}
					/>
				</div>
			)}
		</section>
	);
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
const secs = (x: number | null) => (x === null ? '–' : `${x} s`);

/** A congestion floor's dashboard: how the planner copes, as tiles and per-minute charts. */
function PlanningView({
	metrics,
	planning,
	series,
	window,
	tickMs
}: {
	metrics: MetricsSummary;
	planning: PlanningSummary;
	series: readonly MetricSample[];
	window: number | null;
	tickMs: number;
}) {
	const charts = useMemo(() => {
		const shown = windowed(series, window);
		const last = series.at(-1)?.minute ?? 0;
		const first = window === null ? Math.max(0, (series[0]?.minute ?? 1) - 1) : Math.max(0, last - window);
		return { x: [first, Math.max(last, first + (window ?? 60))] as const, ...planningCharts(series, shown) };
	}, [series, window]);
	const t = planning.totals;
	const f = planning.failShares;
	const p = planning.primary;
	return (
		<>
			<div className="tiles" data-testid="planning-tiles">
				<Tile
					label="Plan calls"
					value={t.planner.calls}
					sub={`${planning.callsPerSecond}/s · ${t.planner.found} found`}
					title="Path planner calls so far, per simulated second, and how many found a path"
				/>
				<Tile
					label="Plans found"
					value={`${(planning.successRate * 100).toFixed(1)}%`}
					sub={`${planning.expansionsPerCall} nodes/call`}
					title="Share of plan calls that found a path; mean search nodes expanded per call"
				/>
				<Tile
					label="Robots waiting"
					value={pct(planning.waitingShare)}
					sub={`${t.stuck} stuck · ${t.deadlocks} deadlocks`}
					title="Share of robot time spent waiting after a failed plan; robots counted stuck, and deadlock cycles found"
				/>
				<Tile
					label="Why plans fail"
					value={`${pct(f.goalHeld)} goal held`}
					sub={`${pct(f.walledOff)} walled off · ${pct(f.limit + f.exhausted)} search`}
					title="Failed searches by reason: someone rests on the goal; robots resting in the way wall it off; the search ran out (limit or no path)"
				/>
				<Tile
					label="Trips"
					value={t.trips}
					sub={planning.trip ? `mean ${secs(planning.trip.meanSeconds)} · ×${planning.trip.congestionFactor}` : 'none yet'}
					title="Charger-to-charger trips finished; mean trip time; congestion factor: trip time over the time alone on an empty floor"
				/>
				<Tile
					label="Primary robot"
					value={`${p.trips} trips`}
					sub={`${p.meanSeconds === null ? 'none yet' : `mean ${secs(p.meanSeconds)} · ×${p.congestionFactor}`} · ${pct(p.waitingShare)} waiting`}
					title="The west–east robot: trips finished, mean trip time and congestion factor, and its share of time waiting"
				/>
				<Tile label="Sim time" value={`${Math.round(metrics.simHours * 60)} min`} />
			</div>
			<div className="charts">
				<LineChart
					title="Plan calls, per minute"
					unit="calls"
					series={[{ key: 'calls', label: 'Plan calls', color: S1, points: charts.calls }]}
					xDomain={charts.x}
					format={whole}
					integer
					tickMs={tickMs}
					{...CHART}
				/>
				<LineChart
					title="Plans found, per minute"
					unit="%"
					series={[{ key: 'success', label: 'Found', color: S1, points: charts.success }]}
					xDomain={charts.x}
					yMax={100}
					format={oneDecimal}
					tickMs={tickMs}
					{...CHART}
				/>
				<LineChart
					title="Robot time waiting, per minute"
					unit="%"
					series={[{ key: 'waiting', label: 'Waiting', color: S2, points: charts.waiting }]}
					xDomain={charts.x}
					yMax={100}
					format={whole}
					tickMs={tickMs}
					{...CHART}
				/>
				<LineChart
					title="Trips finished, per minute"
					unit="trips"
					series={[{ key: 'trips', label: 'Trips', color: S3, points: charts.trips }]}
					xDomain={charts.x}
					format={whole}
					integer
					tickMs={tickMs}
					{...CHART}
				/>
			</div>
		</>
	);
}

function buildCharts(series: readonly MetricSample[], window: number | null, tickMs: number) {
	const shown = windowed(series, window);
	const last = series.at(-1)?.minute ?? 0;
	const first = window === null ? Math.max(0, (series[0]?.minute ?? 1) - 1) : Math.max(0, last - window);
	return {
		x: [first, Math.max(last, first + (window ?? 60))] as const,
		orders: rollingRate(series, shown, 'ordersShipped'),
		lines: rollingRate(series, shown, 'picks'),
		cycle: cycleTimes(series, shown, tickMs),
		robots: robotShares(series, shown),
		open: level(shown, 'openOrders'),
		faults: level(shown, 'faultsActive')
	};
}
