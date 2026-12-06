import { presetLayout } from '@manufact/layouts';
import { beforeAll, describe, expect, it } from 'vitest';
import { createSim, insert, metricsSummary, rows } from './index';

const layout = presetLayout('small');

describe('metrics', () => {
	const sim = createSim({ seed: 42, layout });
	let summary: ReturnType<typeof metricsSummary>;
	// Two sim-hours: several seconds on a slow CI runner.
	beforeAll(() => {
		sim.step(2 * 36_000);
		summary = metricsSummary(sim.state);
	}, 60_000);

	it('agrees with the event log', () => {
		const m = sim.state.metrics;
		expect(m.ordersCreated).toBe(sim.events.ofType('OrderCreated').length);
		expect(m.ordersShipped).toBe(sim.events.ofType('OrderShipped').length);
		expect(m.picks).toBe(sim.events.ofType('ItemPicked').length);
		expect(m.podVisits).toBe(sim.events.ofType('TaskCompleted').filter((e) => e.kind === 'fetchPod').length);
		expect(m.cycleBuckets.reduce((a, b) => a + b, 0)).toBe(m.ordersShipped);
	});

	it('reports shares between 0 and 1, and pods serving more than one pick per visit', () => {
		for (const share of [summary.robotUtilization, summary.chargingShare, summary.stationIdleShare]) {
			expect(share).toBeGreaterThanOrEqual(0);
			expect(share).toBeLessThanOrEqual(1);
		}
		expect(summary.robotUtilization).toBeGreaterThan(0.2);
		expect(summary.picksPerVisit).toBeGreaterThan(1);
	});

	it('reports throughput over the last hour near the arrival rate', () => {
		// 240 orders an hour at 1.8 lines each; a line split over two bins is two picks.
		expect(summary.linesPerHour).toBeGreaterThan(350);
		expect(summary.linesPerHour).toBeLessThan(600);
		// Orders ship in carrier batches every half hour, so the hour holds one or two departures.
		expect(summary.ordersPerHour).toBeGreaterThan(80);
	});

	it('orders cycle-time figures', () => {
		const c = summary.cycleMinutes;
		expect(c).not.toBeNull();
		expect(c!.p50).toBeLessThanOrEqual(c!.p95);
		expect(c!.p95).toBeLessThanOrEqual(Math.ceil(c!.max) + 1);
		expect(c!.mean).toBeGreaterThan(0);
	});

	it('drops minutes older than an hour from the rolling window', { timeout: 60_000 }, () => {
		const idle = createSim({ seed: 42, layout });
		idle.step(36_000);
		const busy = metricsSummary(idle.state).linesPerHour;
		expect(busy).toBeGreaterThan(0);
		idle.enqueue({ type: 'updateSettings', settings: { ordersPerHour: 0 } });
		idle.step(2 * 36_000);
		expect(metricsSummary(idle.state).linesPerHour).toBe(0);
		expect(metricsSummary(idle.state).ordersCreated).toBe(idle.state.metrics.ordersCreated);
	});

	it('takes cycle-time percentiles from the minute buckets', () => {
		const s = createSim({ seed: 1 });
		const m = s.state.metrics;
		// 10 orders: eight in minute 2, one in minute 9, one in minute 30.
		m.cycleBuckets[2] = 8;
		m.cycleBuckets[9] = 1;
		m.cycleBuckets[30] = 1;
		m.ordersShipped = 10;
		m.cycleSum = 1;
		m.cycleMax = 18_300;
		const c = metricsSummary(s.state).cycleMinutes!;
		expect(c.p50).toBe(3);
		expect(c.p95).toBe(31);
	});

	it('reports mean time to repair from cleared faults', () => {
		const s = createSim({ seed: 1 });
		insert(s.state.world.fault, { type: 'robotStall', target: null, startTick: 0, clearedTick: 600 });
		insert(s.state.world.fault, { type: 'robotStall', target: null, startTick: 0, clearedTick: 1800 });
		insert(s.state.world.fault, { type: 'robotStall', target: null, startTick: 0, clearedTick: null });
		expect(metricsSummary(s.state).faultMttrMinutes).toBe(2);
		expect(rows(s.state.world.fault)).toHaveLength(3);
	});
});
