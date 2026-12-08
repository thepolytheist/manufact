import { congestionPresetScenario, simOptions } from '@manufact/protocol';
import { CooperativeAStar, createSim } from '@manufact/sim-core';
import { describe, expect, it } from 'vitest';
import { congestionWorld, PLANNING_HEADER, planningCsv, timedPlanner } from './congestion';
import { facilityViews } from './facility';

const scenario = congestionPresetScenario('small');

describe('congestion views', () => {
	it('names the primary robot in the static world, with no stations', () => {
		const sim = createSim(simOptions(scenario));
		const world = congestionWorld(sim.state);
		expect(world.facility).toBe('congestion');
		expect(world.primaryRobotId).toBe(1);
		expect(world.stations).toEqual([]);
		expect(world.chargers).toHaveLength(sim.state.layout?.chargers.length ?? -1);
	});

	it('sends diffs with empty order, station and pod rows, and planning in the metrics CSV', () => {
		const sim = createSim(simOptions(scenario));
		sim.step(1300);
		const views = facilityViews('congestion');
		expect(views.differ(sim.state).next(sim.state, [], false)).toMatchObject({ facility: 'congestion', orders: [], stations: [] });
		const lines = views.metricsCsv(sim.state).trim().split(/\r?\n/);
		expect(lines[0]).toBe(PLANNING_HEADER.join(','));
		// Two minutes of samples.
		expect(lines).toHaveLength(3);
		expect(views.rowsCsv(sim.state).csv).toBe('');
		expect(planningCsv([], 100).trim()).toBe(PLANNING_HEADER.join(','));
	});

	it('leaves the per-minute cells empty for a first sample whose minute before was dropped', () => {
		const sim = createSim(simOptions(scenario));
		sim.step(1800);
		const series = sim.state.metrics.series;
		const cells = (csv: string) => (csv.trim().split(/\r?\n/)[1] as string).split(',');
		const first = cells(planningCsv(series, 100));
		// Minute 1 counts from zero, so its rates are there.
		expect(first[PLANNING_HEADER.indexOf('success_rate')]).not.toBe('');
		const cut = cells(planningCsv(series.slice(1), 100));
		for (const col of ['success_rate', 'waiting_share', 'mean_trip_s', 'congestion_factor'] as const) {
			expect(cut[PLANNING_HEADER.indexOf(col)]).toBe('');
		}
		// The running totals are still there.
		expect(cut[PLANNING_HEADER.indexOf('plan_calls')]).toBe(String(series[1]?.planning?.planCalls));
	});
});

describe('timedPlanner', () => {
	it('times every call on the clock it is given, and plans as the planner it wraps', () => {
		let clock = 0;
		const timed = timedPlanner(new CooperativeAStar(), () => (clock += 2));
		const a = createSim({ ...simOptions(scenario), planner: timed });
		const b = createSim(simOptions(scenario));
		a.step(200);
		b.step(200);
		expect(a.hash()).toBe(b.hash());
		expect(timed.timing.calls).toBe(a.state.metrics.planning?.planner.calls);
		expect(timed.timing.ms).toBe(2 * timed.timing.calls);
		expect(timed.timing.maxMs).toBe(2);
		expect(timed.name).toBe('cooperative-astar');
	});
});
