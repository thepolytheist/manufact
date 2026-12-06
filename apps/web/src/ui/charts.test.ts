import type { MetricSample } from '@manufact/sim-core';
import { describe, expect, it } from 'vitest';
import {
	bandPath,
	cycleTimes,
	downsample,
	downsampleIndexes,
	linear,
	linePath,
	nearest,
	niceTicks,
	type Point,
	robotShares,
	rollingRate,
	windowed,
	yDomain
} from './charts';

const sample = (minute: number, over: Partial<MetricSample> = {}): MetricSample => ({
	minute,
	ordersCreated: 0,
	ordersShipped: minute * 2,
	ordersLate: 0,
	ordersException: 0,
	openOrders: 0,
	picks: minute * 5,
	unitsPicked: 0,
	cycleSum: minute * 2 * 6000,
	cycleMaxThisMinute: 9000,
	robotWorking: minute * 300,
	robotCharging: minute * 100,
	robotFaulted: 0,
	robotOther: minute * 600,
	stationIdle: 0,
	stationTicks: 0,
	faultsActive: 0,
	faultsResolved: 0,
	...over
});
const series = Array.from({ length: 180 }, (_, i) => sample(i + 1));

describe('scales and ticks', () => {
	it('maps linearly, and a flat domain to the middle', () => {
		expect(linear(0, 10, 100, 0)(2.5)).toBe(75);
		expect(linear(5, 5, 0, 10)(5)).toBe(5);
	});

	it('picks round ticks', () => {
		expect(niceTicks(0, 100)).toEqual([0, 20, 40, 60, 80, 100]);
		expect(niceTicks(0, 100, 2)).toEqual([0, 50, 100]);
		expect(niceTicks(0, 0.35)).toEqual([0, 0.1, 0.2, 0.3]);
		expect(niceTicks(0, 7, 3)).toEqual([0, 2, 4, 6]);
		expect(yDomain([3, 7.2, null])).toEqual([0, 8]);
		expect(yDomain([])).toEqual([0, 1]);
	});
});

describe('paths', () => {
	it('draws lines with gaps, and closed bands', () => {
		const id = (v: number) => v;
		expect(
			linePath(
				[
					[0, 1],
					[1, null],
					[2, 3],
					[3, 4]
				],
				id,
				id
			)
		).toBe('M0.0,1.0M2.0,3.0L3.0,4.0');
		expect(
			bandPath(
				[
					[0, 1],
					[1, 2]
				],
				[
					[0, 3],
					[1, 5]
				],
				id,
				id
			)
		).toBe('M0.0,3.0L1.0,5.0L1.0,2.0L0.0,1.0Z');
	});

	it('thins related series by the same indexes, so they keep the same x values', () => {
		const mean: Point[] = Array.from({ length: 1000 }, (_, i) => [i, i % 7]);
		const max: Point[] = Array.from({ length: 1000 }, (_, i) => [i, (i * 3) % 11]);
		const keep = downsampleIndexes(max);
		const xs = (points: Point[]) => keep.map((i) => (points[i] as Point)[0]);
		expect(xs(mean)).toEqual(xs(max));
		expect(keep.length).toBeLessThanOrEqual(300);
		expect(keep[0]).toBe(0);
		expect(keep.at(-1)).toBe(999);
	});

	it('keeps every series its own peaks when thinning several together', () => {
		// A flat first line, and a second whose only spike is at index 2: one line's choice would drop it.
		const flat: Point[] = Array.from({ length: 301 }, (_, i) => [i, 5]);
		const spike: Point[] = Array.from({ length: 301 }, (_, i) => [i, i === 2 ? 9 : 0]);
		expect(downsampleIndexes(flat)).not.toContain(2);
		const keep = downsampleIndexes([flat, spike]);
		expect(keep).toContain(2);
		expect([...keep].sort((a, b) => a - b)).toEqual(keep);
		expect(new Set(keep).size).toBe(keep.length);
		// Three series of 1,000 points, each with peaks elsewhere: all their peaks survive, within k × max.
		const peaks = [137, 512, 888];
		const three = peaks.map((at) => Array.from({ length: 1000 }, (_, i): Point => [i, i === at ? 50 : i % 3]));
		const kept = downsampleIndexes(three, 100);
		for (const at of peaks) expect(kept).toContain(at);
		expect(kept.length).toBeLessThanOrEqual(3 * 100);
		expect(kept[0]).toBe(0);
		expect(kept.at(-1)).toBe(999);
	});

	it('downsamples to the limit, keeping the ends and the peaks', () => {
		const points: Point[] = Array.from({ length: 1000 }, (_, i) => [i, i === 500 ? 99 : 1]);
		const out = downsample(points, 100);
		expect(out.length).toBeLessThanOrEqual(100);
		expect(out[0]).toEqual([0, 1]);
		expect(out.at(-1)).toEqual([999, 1]);
		expect(out).toContainEqual([500, 99]);
		expect(downsample(points.slice(0, 5), 100)).toHaveLength(5);
		// A first stride whose second point is higher still keeps the first point.
		const rising: Point[] = Array.from({ length: 1000 }, (_, i) => [i, i === 1 ? 50 : 1]);
		const thinned = downsample(rising, 100);
		expect(thinned[0]).toEqual([0, 1]);
		expect(thinned).toContainEqual([1, 50]);
		expect(thinned.at(-1)).toEqual([999, 1]);
		expect(thinned.length).toBeLessThanOrEqual(100);
	});

	it('finds the nearest point', () => {
		const points: Point[] = [
			[1, 0],
			[5, 0],
			[9, 0]
		];
		expect([nearest(points, 0), nearest(points, 3.1), nearest(points, 8), nearest([], 1)]).toEqual([0, 1, 2, -1]);
	});
});

describe('series from samples', () => {
	it('windows to the last minutes', () => {
		expect(windowed(series, 60).map((s) => s.minute)).toEqual(Array.from({ length: 61 }, (_, i) => 120 + i));
		expect(windowed(series, null)).toBe(series);
	});

	it('takes hourly rates over the hour before each sample, even at the window edge', () => {
		const shown = windowed(series, 60);
		const rates = rollingRate(series, shown, 'ordersShipped');
		expect(rates.every(([, r]) => r === 120)).toBe(true);
		expect(rollingRate(series, series, 'picks')[0]).toEqual([1, 300]);
	});

	it('takes mean and max cycle time per 10 minutes, and robot shares', () => {
		const { mean, max } = cycleTimes(series, series.slice(0, 19), 100);
		expect(mean).toEqual([
			[9, 10],
			[19, 10]
		]);
		expect(max).toEqual([
			[9, 15],
			[19, 15]
		]);
		const shares = robotShares(series, series.slice(0, 19));
		expect(shares.working.map(([, v]) => v)).toEqual([30, 30]);
		expect(shares.charging.map(([, v]) => v)).toEqual([10, 10]);
		const idle = series.map((s) => ({ ...s, ordersShipped: 0, cycleSum: 0 }));
		expect(cycleTimes(idle, idle.slice(0, 5), 100)).toEqual({ mean: [], max: [] });
		// A capped series has no sample before its first: that bucket is left out, not counted from zero.
		const capped = series.slice(14);
		expect(cycleTimes(capped, capped.slice(0, 15), 100).mean.map(([m]) => m)).toEqual([29]);
		expect(robotShares(capped, capped.slice(0, 15)).working.map(([m]) => m)).toEqual([29]);
	});
});
