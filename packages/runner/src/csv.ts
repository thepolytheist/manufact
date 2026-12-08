/**
 * CSV exports of a run, built in the worker from the sim state: the metrics per simulated minute,
 * and every order. RFC 4180 (comma-separated, fields quoted when they hold a comma, quote or line
 * break, quotes doubled, CRLF line ends), with a UTF-8 byte-order mark so spreadsheets read it
 * as UTF-8. Numbers are plain decimals with no grouping or exponent; times are elapsed sim time
 * as h:mm:ss, where hours keep counting past 24.
 */
import type { MetricSample, Order, SimState } from '@manufact/sim-core';
import { rows } from '@manufact/sim-core';

export type Cell = string | number | boolean | null;

const BOM = '﻿';

/** A number as plain decimal text: at most `places` decimals, no exponent, no trailing zeros. */
export function plain(n: number, places = 4): string {
	if (!Number.isFinite(n)) return '';
	// toFixed falls back to an exponent from 1e21 up; BigInt never does.
	if (Number.isInteger(n)) return BigInt(n).toString();
	const text = n.toFixed(places);
	return text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text;
}

function field(value: Cell): string {
	if (value === null) return '';
	const text = typeof value === 'number' ? plain(value) : typeof value === 'boolean' ? (value ? 'yes' : 'no') : value;
	return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** A CSV document: a header row, then one row per record. */
export function toCsv(header: readonly string[], body: readonly (readonly Cell[])[]): string {
	return BOM + [header, ...body].map((row) => `${row.map(field).join(',')}\r\n`).join('');
}

/** Elapsed sim time as h:mm:ss, hours continuing past a day (26:30:00 is day 2, 02:30). */
export function elapsed(ms: number): string {
	const total = Math.floor(ms / 1000);
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${Math.floor(total / 3600)}:${pad(Math.floor(total / 60) % 60)}:${pad(total % 60)}`;
}

export const METRICS_HEADER = [
	'minute',
	'day',
	'sim_time',
	'orders_created',
	'orders_shipped',
	'orders_late',
	'orders_exception',
	'open_orders',
	'picks',
	'units_picked',
	'orders_per_hour_rolling_60min',
	'lines_per_hour_rolling_60min',
	'cycle_time_mean_min_shipped_this_minute',
	'cycle_time_max_min_shipped_this_minute',
	'robot_working_share_this_minute',
	'robot_charging_share_this_minute',
	'robot_faulted_share_this_minute',
	'station_idle_share_this_minute',
	'faults_active',
	'faults_resolved'
] as const;

/**
 * One row per sample. Rates are over the 60 minutes before the sample (or the run so far), and
 * shares and cycle times over the minute that ended at it. A cycle time is empty for a minute
 * that shipped nothing.
 */
export function metricsCsv(series: readonly MetricSample[], tickMs: number): string {
	const minutes = (ticks: number) => (ticks * tickMs) / 60_000;
	const body = series.map((s, i) => {
		const prev = series[i - 1];
		const hourAgo = series[i - 60];
		// Rates are over the 60 samples before this one. A series that starts at minute 1 starts from
		// zero at minute 0; one capped mid-run starts from its oldest sample.
		const base = (key: Exclude<keyof MetricSample, 'planning'>, at: MetricSample | undefined) => (at ? at[key] : 0);
		const from = i >= 60 ? hourAgo : series[0]?.minute === 1 ? undefined : series[0];
		const spanHours = (s.minute - (from?.minute ?? 0)) / 60;
		const rate = (key: 'ordersShipped' | 'picks') => (spanHours > 0 ? (s[key] - base(key, from)) / spanHours : null);
		// The minute before is known unless the series was capped: the first sample kept then has
		// none, and its per-minute cells stay empty rather than counting from zero.
		const known = prev !== undefined || s.minute === 1;
		const shipped = known ? s.ordersShipped - base('ordersShipped', prev) : 0;
		const robots = (['robotWorking', 'robotCharging', 'robotFaulted', 'robotOther'] as const).map((k) =>
			known ? s[k] - base(k, prev) : 0
		);
		const robotTotal = robots.reduce((a, b) => a + b, 0);
		const share = (n: number, total: number) => (total > 0 ? n / total : null);
		return [
			s.minute,
			Math.floor(s.minute / 1440) + 1,
			elapsed(s.minute * 60_000),
			s.ordersCreated,
			s.ordersShipped,
			s.ordersLate,
			s.ordersException,
			s.openOrders,
			s.picks,
			s.unitsPicked,
			rate('ordersShipped'),
			rate('picks'),
			shipped > 0 ? minutes((s.cycleSum - base('cycleSum', prev)) / shipped) : null,
			shipped > 0 ? minutes(s.cycleMaxThisMinute) : null,
			share(robots[0] as number, robotTotal),
			share(robots[1] as number, robotTotal),
			share(robots[2] as number, robotTotal),
			known ? share(s.stationIdle - base('stationIdle', prev), s.stationTicks - base('stationTicks', prev)) : null,
			s.faultsActive,
			s.faultsResolved
		];
	});
	return toCsv(METRICS_HEADER, body);
}

export const ORDERS_HEADER = [
	'order_id',
	'status',
	'priority',
	'lines',
	'units',
	'units_picked',
	'created',
	'released',
	'shipped',
	'cutoff',
	'late',
	'cycle_time_min',
	'station_id',
	'repicks'
] as const;

/** One row per order, by id. Times are elapsed sim time; a step not reached yet is empty. */
export function ordersCsv(state: SimState): string {
	const { tickMs } = state.clock;
	const time = (tick: number | null) => (tick === null ? null : elapsed(tick * tickMs));
	const body = rows(state.world.order).map((o: Order) => {
		const units = o.lines.reduce((n, l) => n + l.qty, 0);
		const picked = o.lines.reduce((n, l) => n + l.picked, 0);
		return [
			o.id,
			o.status,
			o.priority,
			o.lines.length,
			units,
			picked,
			time(o.createdTick),
			time(o.releasedTick),
			time(o.shippedTick),
			time(o.cutoffTick),
			o.shippedTick !== null && o.cutoffTick !== null ? o.shippedTick > o.cutoffTick : null,
			o.shippedTick === null ? null : ((o.shippedTick - o.createdTick) * tickMs) / 60_000,
			o.stationId,
			o.repicks
		];
	});
	return toCsv(ORDERS_HEADER, body);
}
