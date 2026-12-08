/**
 * Pure helpers for the dashboard's SVG charts: scales, axis ticks, paths, downsampling, and the
 * chart series derived from the sim's per-minute metric samples.
 */
import type { MetricSample } from '@manufact/sim-core';

/** A point: x in sim minutes, y in the chart's unit (null for a gap). */
export type Point = readonly [number, number | null];

/** Maps [d0, d1] onto [r0, r1] linearly. A zero-width domain maps to the middle of the range. */
export function linear(d0: number, d1: number, r0: number, r1: number): (v: number) => number {
	if (d1 === d0) return () => (r0 + r1) / 2;
	const k = (r1 - r0) / (d1 - d0);
	return (v) => r0 + (v - d0) * k;
}

/** Round tick values covering [min, max], about `count` of them, at 1, 2 or 5 × a power of ten. */
export function niceTicks(min: number, max: number, count = 4): number[] {
	if (!(max > min)) return [min];
	const raw = (max - min) / count;
	const power = 10 ** Math.floor(Math.log10(raw));
	// Round the step to the nearest of 1, 2, 5 and 10 on a log scale, so the count stays near `count`.
	const err = raw / power;
	const step = (err >= Math.sqrt(50) ? 10 : err >= Math.sqrt(10) ? 5 : err >= Math.sqrt(2) ? 2 : 1) * power;
	const ticks: number[] = [];
	for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-9; v += step) ticks.push(Number(v.toPrecision(12)));
	return ticks;
}

/** A y-domain from 0 up to a round number at or above the data's maximum. */
export function yDomain(values: readonly (number | null)[], floor = 1): [number, number] {
	let max = floor;
	for (const v of values) if (v !== null && v > max) max = v;
	const ticks = niceTicks(0, max);
	const last = ticks.at(-1) ?? max;
	return [0, last >= max ? last : last + (ticks[1] ?? max) - (ticks[0] ?? 0)];
}

/**
 * The indexes of the points to draw from one or more series sharing the same x values, always the
 * first and the last. The points between are split into strides of `max − 2` per series, and each
 * stride keeps every series' own highest point, so no line loses its peaks. With k series the result
 * has at most k × `max` indexes, sorted, one set for all of them so the lines stay paired.
 */
export function downsampleIndexes(series: readonly Point[] | readonly (readonly Point[])[], max = 300): number[] {
	const all = (isSeries(series) ? [series] : series) as readonly (readonly Point[])[];
	const n = all.reduce((m, s) => Math.max(m, s.length), 0);
	if (n <= max) return Array.from({ length: n }, (_, i) => i);
	const stride = Math.ceil((n - 2) / (max - 2));
	const keep = new Set<number>([0, n - 1]);
	for (let i = 1; i < n - 1; i += stride) {
		const end = Math.min(i + stride, n - 1);
		for (const points of all) {
			let best = i;
			for (let j = i + 1; j < end; j++) {
				const p = points[j]?.[1] ?? null;
				const b = points[best]?.[1] ?? null;
				if (p !== null && (b === null || p > b)) best = j;
			}
			keep.add(best);
		}
	}
	return [...keep].sort((a, b) => a - b);
}

/** True for one series (a list of points), false for a list of series. */
function isSeries(value: readonly Point[] | readonly (readonly Point[])[]): value is readonly Point[] {
	const first = value[0];
	return first === undefined || typeof first[0] === 'number';
}

/** At most `max` of the points: see `downsampleIndexes`. */
export function downsample(points: readonly Point[], max = 300): Point[] {
	return downsampleIndexes(points, max).map((i) => points[i] as Point);
}

/** An SVG path through the points; a null y breaks the line. */
export function linePath(points: readonly Point[], x: (v: number) => number, y: (v: number) => number): string {
	let d = '';
	let pen = false;
	for (const [px, py] of points) {
		if (py === null) {
			pen = false;
			continue;
		}
		d += `${pen ? 'L' : 'M'}${x(px).toFixed(1)},${y(py).toFixed(1)}`;
		pen = true;
	}
	return d;
}

/** A closed SVG path between two lines over the same x values (a band), skipping gaps. */
export function bandPath(lower: readonly Point[], upper: readonly Point[], x: (v: number) => number, y: (v: number) => number): string {
	const pairs = lower.flatMap((p, i) => {
		const u = upper[i];
		return p[1] === null || !u || u[1] === null ? [] : [[p[0], p[1], u[1]] as const];
	});
	if (pairs.length < 2) return '';
	const top = pairs.map(([px, , hi]) => `${x(px).toFixed(1)},${y(hi).toFixed(1)}`);
	const bottom = pairs.map(([px, lo]) => `${x(px).toFixed(1)},${y(lo).toFixed(1)}`).reverse();
	return `M${top.join('L')}L${bottom.join('L')}Z`;
}

/** The index of the point whose x is nearest `v`, in points sorted by x; -1 if there are none. */
export function nearest(points: readonly Point[], v: number): number {
	if (points.length === 0) return -1;
	let lo = 0;
	let hi = points.length - 1;
	while (hi - lo > 1) {
		const mid = (lo + hi) >> 1;
		if ((points[mid] as Point)[0] < v) lo = mid;
		else hi = mid;
	}
	return Math.abs((points[lo] as Point)[0] - v) <= Math.abs((points[hi] as Point)[0] - v) ? lo : hi;
}

// ---------------------------------------------------------------------------------------------
// Series from metric samples

/** The samples within the last `minutes` of the run (all of them for null). */
export function windowed(series: readonly MetricSample[], minutes: number | null): readonly MetricSample[] {
	if (minutes === null || series.length === 0) return series;
	const from = (series.at(-1) as MetricSample).minute - minutes;
	let i = series.length;
	while (i > 0 && (series[i - 1] as MetricSample).minute >= from) i--;
	return series.slice(i);
}

/**
 * Hourly rates of `key` over the 60 minutes before each sample (or the run so far). `all` is the
 * whole series, so a rate near the window's start still looks back a full hour.
 */
export function rollingRate(all: readonly MetricSample[], shown: readonly MetricSample[], key: 'ordersShipped' | 'picks'): Point[] {
	const index = new Map(all.map((s, i) => [s.minute, i]));
	const first = all[0];
	return shown.map((s) => {
		const i = index.get(s.minute) ?? 0;
		const from = i >= 60 ? all[i - 60] : first?.minute === 1 ? undefined : first;
		const span = (s.minute - (from?.minute ?? 0)) / 60;
		return [s.minute, span > 0 ? (s[key] - (from?.[key] ?? 0)) / span : null];
	});
}

/** Groups samples into `size`-minute buckets ending at each bucket's last sample; `fn` sees the bucket's first-before and last sample. */
function buckets<T>(
	all: readonly MetricSample[],
	shown: readonly MetricSample[],
	size: number,
	fn: (prev: MetricSample | undefined, last: MetricSample, members: readonly MetricSample[]) => T
): [number, T][] {
	if (shown.length === 0) return [];
	const index = new Map(all.map((s, i) => [s.minute, i]));
	const out: [number, T][] = [];
	let start = 0;
	for (let i = 0; i < shown.length; i++) {
		const s = shown[i] as MetricSample;
		const end = i === shown.length - 1 || Math.floor(s.minute / size) !== Math.floor((shown[i + 1] as MetricSample).minute / size);
		if (!end) continue;
		const members = shown.slice(start, i + 1);
		const firstIndex = index.get((members[0] as MetricSample).minute) ?? 0;
		const prev = all[firstIndex - 1];
		// With no sample before it (the series was capped), a bucket can't be told from the whole run so far.
		if (prev === undefined && (members[0] as MetricSample).minute !== 1) {
			start = i + 1;
			continue;
		}
		out.push([s.minute, fn(prev, s, members)]);
		start = i + 1;
	}
	return out;
}

/**
 * Mean cycle time of orders shipped in each 10-minute bucket, and the longest, in minutes. Buckets
 * that shipped nothing are left out rather than breaking the line: carriers leave only every so
 * often, so most buckets ship nothing.
 */
export function cycleTimes(all: readonly MetricSample[], shown: readonly MetricSample[], tickMs: number): { mean: Point[]; max: Point[] } {
	const toMin = (ticks: number) => (ticks * tickMs) / 60_000;
	const rows = buckets(all, shown, 10, (prev, last, members) => {
		const shipped = last.ordersShipped - (prev?.ordersShipped ?? 0);
		if (shipped <= 0) return [null, null] as const;
		const mean = toMin((last.cycleSum - (prev?.cycleSum ?? 0)) / shipped);
		return [mean, toMin(Math.max(...members.map((m) => m.cycleMaxThisMinute)))] as const;
	});
	const shipped = rows.filter(([, [mean]]) => mean !== null);
	return { mean: shipped.map(([m, [mean]]) => [m, mean]), max: shipped.map(([m, [, max]]) => [m, max]) };
}

/** Shares of robot time, in %, per 10-minute bucket. */
export function robotShares(
	all: readonly MetricSample[],
	shown: readonly MetricSample[]
): Record<'working' | 'charging' | 'faulted', Point[]> {
	const keys = { working: 'robotWorking', charging: 'robotCharging', faulted: 'robotFaulted' } as const;
	const rows = buckets(all, shown, 10, (prev, last) => {
		const d = (k: 'robotWorking' | 'robotCharging' | 'robotFaulted' | 'robotOther') => last[k] - (prev?.[k] ?? 0);
		const total = d('robotWorking') + d('robotCharging') + d('robotFaulted') + d('robotOther');
		return (k: keyof typeof keys) => (total > 0 ? (100 * d(keys[k])) / total : null);
	});
	return {
		working: rows.map(([m, f]) => [m, f('working')]),
		charging: rows.map(([m, f]) => [m, f('charging')]),
		faulted: rows.map(([m, f]) => [m, f('faulted')])
	};
}

/** A level read straight off each sample. */
export function level(shown: readonly MetricSample[], key: 'faultsActive' | 'openOrders'): Point[] {
	return shown.map((s) => [s.minute, s[key]]);
}

/**
 * A congestion floor's planning charts, one point per minute shown, each over that minute alone:
 * plan calls, the share of them that found a plan, the share of robot time spent waiting, and trips
 * finished. Minutes with no planning sample (or no earlier one to subtract) are gaps.
 */
export function planningCharts(
	all: readonly MetricSample[],
	shown: readonly MetricSample[]
): { calls: Point[]; success: Point[]; waiting: Point[]; trips: Point[] } {
	const at = new Map(all.map((s, i) => [s.minute, i]));
	const out = { calls: [] as Point[], success: [] as Point[], waiting: [] as Point[], trips: [] as Point[] };
	for (const s of shown) {
		const p = s.planning;
		const i = at.get(s.minute) ?? -1;
		const prev = i > 0 ? all[i - 1]?.planning : s.minute === 1 ? undefined : null;
		if (!p || prev === null) {
			for (const k of ['calls', 'success', 'waiting', 'trips'] as const) out[k].push([s.minute, null]);
			continue;
		}
		const d = (key: keyof typeof p) => p[key] - (prev?.[key] ?? 0);
		out.calls.push([s.minute, d('planCalls')]);
		out.success.push([s.minute, d('planCalls') > 0 ? (100 * d('plansFound')) / d('planCalls') : null]);
		out.waiting.push([s.minute, d('robotTicks') > 0 ? (100 * d('waitingTicks')) / d('robotTicks') : null]);
		out.trips.push([s.minute, d('trips')]);
	}
	return out;
}
