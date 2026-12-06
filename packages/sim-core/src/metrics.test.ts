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
		const visits = sim.events.ofType('TaskCompleted').filter((e) => e.kind === 'fetchPod');
		expect(m.podVisits).toBe(visits.length);
		expect(m.visitPicks).toBe(visits.reduce((n, e) => n + e.picks, 0));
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

	it('rates the window over the span it holds, dropping a minute once it is an hour old', () => {
		const s = createSim({ seed: 1, settings: { ordersPerHour: 0 } });
		const m = s.state.metrics;
		// 5 picks and 2 shipped orders in minute 0; 59 picks and 59 orders in minute 1.
		m.windowMinute[0] = 0;
		m.windowPicks[0] = 5;
		m.windowOrders[0] = 2;
		m.windowMinute[1] = 1;
		m.windowPicks[1] = 59;
		m.windowOrders[1] = 59;
		s.state.clock.tick = 35_999; // 59:59.9: both minutes, over the run so far
		expect(metricsSummary(s.state).linesPerHour).toBe(64);
		expect(metricsSummary(s.state).ordersPerHour).toBe(61);
		s.state.clock.tick = 36_000; // 60:00: minute 0 has left; minute 1 to now is 59 minutes
		expect(metricsSummary(s.state).linesPerHour).toBe(60);
		expect(metricsSummary(s.state).ordersPerHour).toBe(60);
	});

	it('counts pod reuse only over trips that are done', () => {
		const s = createSim({ seed: 1, settings: { ordersPerHour: 0 } });
		const m = s.state.metrics;
		// One finished single-pick trip, and a second trip that has picked but not yet returned.
		m.podVisits = 1;
		m.visitPicks = 1;
		m.picks = 2;
		expect(metricsSummary(s.state).picksPerVisit).toBe(1);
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

	it('reports mean time to repair from resolved faults, leaving out cancelled ones', () => {
		const s = createSim({ seed: 1 });
		const fault = (startTick: number, resolvedTick: number | null, cancelled = false) =>
			insert(s.state.world.fault, {
				type: 'robotStall',
				target: { kind: 'robot', id: 1 },
				source: 'manual',
				phase: resolvedTick === null ? 'detected' : 'resolved',
				startTick,
				detectedTick: startTick,
				recoveringTick: null,
				resolvedTick,
				cancelled,
				technicianId: null,
				repairDue: null,
				orderId: null,
				cell: null
			});
		fault(0, 600);
		fault(0, 1800);
		fault(0, null);
		fault(0, 99_000, true);
		const summary = metricsSummary(s.state);
		expect(summary.faultMttrMinutes).toBe(2);
		expect(summary.faults).toEqual({ active: 1, resolved: 2 });
		expect(rows(s.state.world.fault)).toHaveLength(4);
	});
});
