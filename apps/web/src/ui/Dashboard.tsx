import type { MetricSample } from '@manufact/sim-core';
import { type ReactNode, useMemo, useState } from 'react';
import { bridge } from '../state/bridge';
import { useApp } from '../state/store';
import { cycleTimes, level, robotShares, rollingRate, windowed } from './charts';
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
	if (!open) return null;
	const pct = (x: number) => `${Math.round(x * 100)}%`;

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
				<button type="button" onClick={() => bridge().exportFile('orders')} title="Every order in the run, as CSV">
					Orders CSV
				</button>
				<button type="button" aria-label="Close" onClick={() => useApp.setState({ metricsOpen: false })}>
					×
				</button>
			</header>
			{metrics && (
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
		</section>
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
