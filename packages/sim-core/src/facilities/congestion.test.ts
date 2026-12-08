import { type Cell, congestionInterior, generateCongestion, type Layout, presetLayout } from '@manufact/layouts';
import { describe, expect, it } from 'vitest';
import { createSim, metricsSummary, type Sim } from '../index';
import { get, rows } from '../store';
import { primaryRobot } from './congestion';

const at = (a: Cell, b: Cell) => a.x === b.x && a.z === b.z;
const sim = (layout: Layout, seed = 7, settings = {}) => createSim({ facility: 'congestion', seed, layout, settings });

/** The robot's trip goal charger cell, if it has a trip. */
function goalOf(s: Sim, robotId: number): Cell | null {
	const robot = get(s.state.world.robot, robotId);
	const task = robot?.taskId == null ? undefined : get(s.state.world.task, robot.taskId);
	const charger = task?.chargerId == null ? undefined : get(s.state.world.charger, task.chargerId);
	return charger?.cell ?? null;
}

describe('congestion floor', () => {
	it('packs the open floor with robots, leaving only the free cells, the primary on the west end of its row', () => {
		const layout = generateCongestion({ width: 9, depth: 9, cellSize: 1, freeCells: 2 });
		const s = sim(layout);
		const robots = rows(s.state.world.robot);
		expect(robots).toHaveLength(congestionInterior(9, 9) - 2 + 1);
		const primary = primaryRobot(s.state.world);
		const floor = layout.congestion!;
		expect(primary?.cell).toEqual(layout.chargers[floor.west]);
		// Every other robot is on an open cell, one per cell.
		const cells = new Set(robots.map((r) => `${r.cell.x}:${r.cell.z}`));
		expect(cells.size).toBe(robots.length);
		for (const r of robots.slice(1)) expect(layout.zones[r.cell.z * layout.width + r.cell.x]).toBe('storage');
		expect(rows(s.state.world.charger)).toHaveLength(layout.chargers.length);
	});

	it('gives every robot a trip: the primary to the east end, the rest to a north or south charger', () => {
		const layout = generateCongestion({ width: 9, depth: 9, cellSize: 1, freeCells: 2 });
		const s = sim(layout);
		s.step(1);
		const floor = layout.congestion!;
		const primary = primaryRobot(s.state.world)!;
		expect(goalOf(s, primary.id)).toEqual(layout.chargers[floor.east]);
		for (const r of rows(s.state.world.robot).slice(1)) {
			const goal = goalOf(s, r.id);
			expect(goal?.z === 0 || goal?.z === layout.depth - 1).toBe(true);
		}
	});

	it('shuttles robots back and forth on a roomy floor: the primary alternates ends, the rest cross to the far side', () => {
		// Few robots, so they get about: 7 × 7 open cells, 39 of them free, 10 robots besides the primary.
		const layout = generateCongestion({ width: 9, depth: 9, cellSize: 1, freeCells: 39 });
		const s = sim(layout, 3, { dwellMs: 2000 });
		const floor = layout.congestion!;
		const primary = primaryRobot(s.state.world)!;
		const east = layout.chargers[floor.east] as Cell;
		const west = layout.chargers[floor.west] as Cell;
		const goals: Cell[] = [];
		const crossings: { from: number; to: number }[] = [];
		const last = new Map<number, Cell | null>();
		for (let t = 0; t < 6000; t++) {
			s.step(1);
			const g = goalOf(s, primary.id);
			if (g && !at(g, goals.at(-1) ?? { x: -1, z: -1 })) goals.push(g);
			for (const r of rows(s.state.world.robot).slice(1)) {
				const next = goalOf(s, r.id);
				const prev = last.get(r.id);
				if (prev && next && !at(prev, next)) crossings.push({ from: prev.z, to: next.z });
				last.set(r.id, next);
			}
		}
		expect(goals.length).toBeGreaterThanOrEqual(3);
		for (const [i, g] of goals.entries()) expect(g).toEqual(i % 2 === 0 ? east : west);
		// After reaching one side, a robot's next charger is on the other.
		expect(crossings.length).toBeGreaterThan(10);
		for (const c of crossings) expect(c.from).not.toBe(c.to);
		const p = metricsSummary(s.state).planning!;
		expect(p.totals.trips).toBeGreaterThan(10);
		expect(p.primary.trips).toBeGreaterThanOrEqual(2);
		// A trip can't beat its own time alone on an empty floor.
		expect(p.trip!.congestionFactor).toBeGreaterThanOrEqual(1);
		expect(p.totals.planner.found).toBeGreaterThan(0);
	});

	it('pauses for dwellMs on arrival before setting off again', () => {
		const layout = generateCongestion({ width: 9, depth: 9, cellSize: 1, freeCells: 39 });
		const s = sim(layout, 3, { dwellMs: 3000 });
		const primary = primaryRobot(s.state.world)!;
		const east = layout.chargers[layout.congestion!.east] as Cell;
		let arrived = -1;
		for (let t = 0; t < 3000 && arrived < 0; t++) {
			s.step(1);
			const r = get(s.state.world.robot, primary.id)!;
			if (r.busyUntil !== null && at(r.cell, east)) arrived = s.state.clock.tick;
		}
		expect(arrived).toBeGreaterThan(0);
		// 3 s at 100 ms a tick: still on the charger, aimed east, until the pause ends.
		s.step(25);
		expect(get(s.state.world.robot, primary.id)?.cell).toEqual(east);
		expect(goalOf(s, primary.id)).toEqual(east);
		s.step(10);
		expect(goalOf(s, primary.id)).toEqual(layout.chargers[layout.congestion!.west]);
	});

	it('keeps planning metrics that add up, and none on other floors', () => {
		const layout = generateCongestion({ width: 9, depth: 9, cellSize: 1, freeCells: 2 });
		const s = sim(layout);
		s.step(600);
		const p = s.state.metrics.planning!;
		const st = p.planner;
		expect(st.calls).toBeGreaterThan(0);
		expect(st.found + st.failed).toBe(st.calls);
		expect(st.failNoStart + st.failGoalHeld + st.failWalledOff + st.failLimit + st.failExhausted).toBe(st.searches - st.found);
		expect(p.robotTicks).toBe(600 * rows(s.state.world.robot).length);
		expect(s.state.metrics.series.at(-1)?.planning?.planCalls).toBeLessThanOrEqual(st.calls);
		const tote = createSim({ seed: 1, layout: presetLayout('small') });
		tote.step(10);
		expect(tote.state.metrics.planning).toBeUndefined();
		expect(metricsSummary(tote.state).planning).toBeUndefined();
	});

	it('is deterministic: the same seed gives the same state, another seed another', () => {
		const layout = generateCongestion({ width: 9, depth: 9, cellSize: 1, freeCells: 3 });
		const a = sim(layout, 42);
		const b = sim(layout, 42);
		a.step(400);
		b.step(400);
		expect(b.hash()).toBe(a.hash());
		const c = sim(layout, 43);
		c.step(400);
		expect(c.hash()).not.toBe(a.hash());
	});

	it('refuses fault commands, recording nothing: the floor runs no faults system', () => {
		const s = sim(generateCongestion({ width: 9, depth: 9, cellSize: 1, freeCells: 2 }));
		s.step(1);
		s.enqueue({ type: 'injectFault', fault: 'robotStall', target: { kind: 'robot', id: 2 } });
		expect(() => s.step(1)).toThrow(/has no faults/);
		s.enqueue({ type: 'resolveFault', faultId: 1 });
		expect(() => s.step(1)).toThrow(/has no faults/);
		expect(rows(s.state.world.fault)).toEqual([]);
		expect(s.state.commands).toEqual([]);
	});

	it('refuses a floor that is not a congestion floor', () => {
		expect(() => createSim({ facility: 'congestion', layout: presetLayout('small') })).toThrow(/not a congestion floor/);
	});
});
