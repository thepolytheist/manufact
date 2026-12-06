// Property tests for movement: over many seeds and generated floors, robots never share a cell or
// swap cells, and work keeps flowing (trips finish, nobody stays stuck for long). The cases and
// their length are sized to keep this file around ten seconds in CI.
import { generateToteG2P, type Layout, presetLayout } from '@manufact/layouts';
import { type Cell, createSim, occupancy, parkingSpots, Rng, rows, type Sim, type SimSettings } from '@manufact/sim-core';
import { describe, expect, it } from 'vitest';

const CASES = 12;
const FAULT_CASES = 4;
const TICKS = 4_000;
/** Longest a robot with work to do may sit still without progress, in ticks (5 sim-minutes). */
const MAX_STUCK = 3_000;
/** Fault runs go past the waiting bound below (MAX_STUCK + 3,500), so a robot blocked for good would fail them. */
const FAULT_TICKS = 8_000;

interface Case {
	seed: number;
	layout: Layout;
	robots: number;
}

/** A random but valid floor and fleet for `seed`. */
function makeCase(seed: number): Case {
	const rng = Rng.stream(seed, 'property-case');
	if (seed === 1) return { seed, layout: presetLayout('small'), robots: 10 };
	const width = rng.int(14, 36);
	const depth = rng.int(12, 26);
	const maxStations = Math.floor((width - 5) / 2) - 1;
	const layout = generateToteG2P({
		width,
		depth,
		cellSize: 1.2,
		podDensity: rng.int(5, 9) / 10,
		stations: rng.int(1, Math.min(4, maxStations)),
		chargers: rng.int(2, Math.min(8, width - 2))
	});
	const room = parkingSpots(layout).length;
	return { seed, layout, robots: Math.min(room, rng.int(3, 24)) };
}

const key = (c: Cell) => `${c.x},${c.z}`;

/** Cells each robot holds at the current tick: along its plan, or where it rests. */
function holds(sim: Sim): Map<number, string[]> {
	const now = sim.state.clock.tick;
	const out = new Map<number, string[]>();
	for (const robot of rows(sim.state.world.robot)) {
		const cells = robot.plan
			? occupancy(robot.plan)
					.filter((o) => o.from <= now && (o.to === null || now <= o.to))
					.map((o) => key(o.cell))
			: [key(robot.cell)];
		out.set(robot.id, cells);
	}
	return out;
}

/**
 * Runs `c` for `ticks` ticks (TICKS by default), checking every tick that no two robots hold the same cell or swap cells,
 * and returns the longest any working robot went without progress. A robot stopped by a fault is
 * not waiting: it is out of service until it is repaired.
 */
function runCase(c: Case, extra: Partial<SimSettings> = {}, ticks = TICKS): { sim: Sim; longestStuck: number } {
	const sim = createSim({
		seed: c.seed,
		layout: c.layout,
		settings: { robots: c.robots, skus: 100, ordersPerHour: 100 * c.layout.stations.length, ...extra }
	});
	let prev = new Map(rows(sim.state.world.robot).map((r) => [r.id, key(r.cell)]));
	// Progress, measured from the outside: a robot's cell, task, phase or state changing.
	const signature = (r: (typeof sim.state.world.robot.rows)[number]) =>
		`${key(r.cell)}|${r.taskId}|${r.taskId === null ? '' : sim.state.world.task.rows[r.taskId]?.phase}|${r.state}`;
	const lastSeen = new Map(rows(sim.state.world.robot).map((r) => [r.id, signature(r)]));
	const lastProgress = new Map(rows(sim.state.world.robot).map((r) => [r.id, 0]));
	const docked = () => new Set(rows(sim.state.world.charger).map((c) => c.robotId));
	let longestStuck = 0;
	for (let t = 0; t < ticks; t++) {
		sim.step();
		// No shared cells: every cell is held by at most one robot.
		const owner = new Map<string, number>();
		for (const [id, cells] of holds(sim)) {
			for (const cell of cells) {
				const other = owner.get(cell);
				expect(other, `tick ${sim.state.clock.tick}: robots ${other} and ${id} both hold ${cell}`).toBeUndefined();
				owner.set(cell, id);
			}
		}
		// No swaps across an edge.
		const now = new Map(rows(sim.state.world.robot).map((r) => [r.id, key(r.cell)]));
		for (const [a, cell] of now) {
			for (const [b, other] of now) {
				if (a < b && cell === prev.get(b) && other === prev.get(a) && cell !== other) {
					expect.fail(`tick ${sim.state.clock.tick}: robots ${a} and ${b} swapped ${cell} and ${other}`);
				}
			}
		}
		prev = now;
		const tick = sim.state.clock.tick;
		const onCharger = docked();
		for (const r of rows(sim.state.world.robot)) {
			const sig = signature(r);
			const phase = r.taskId === null ? null : sim.state.world.task.rows[r.taskId]?.phase;
			// Timed work (lifting, dwelling), charging, queueing for a charger and being out of service are not waiting.
			const waiting =
				r.taskId !== null &&
				r.plan === null &&
				r.busyUntil === null &&
				r.state !== 'faulted' &&
				!onCharger.has(r.id) &&
				phase !== 'awaitCharger';
			if (sig !== lastSeen.get(r.id) || !waiting) {
				lastSeen.set(r.id, sig);
				lastProgress.set(r.id, tick);
			}
			longestStuck = Math.max(longestStuck, tick - (lastProgress.get(r.id) as number));
		}
	}
	return { sim, longestStuck };
}

describe('movement properties', () => {
	const cases = Array.from({ length: CASES }, (_, i) => makeCase(i + 1));

	it.each(cases.map((c) => [c.seed, c.layout.width, c.layout.depth, c.layout.stations.length, c.robots, c] as const))(
		'seed %i: %ix%i floor, %i station(s), %i robots',
		{ timeout: 60_000 },
		(_seed, _w, _d, _s, _r, c) => {
			const { sim, longestStuck } = runCase(c);
			expect(longestStuck).toBeLessThan(MAX_STUCK);
			expect(sim.events.ofType('TaskCompleted').filter((e) => e.kind === 'fetchPod').length).toBeGreaterThan(0);
			expect(sim.events.ofType('BatteryDepleted')).toEqual([]);
		}
	);
});

describe('movement properties with robot faults', () => {
	// Robots stop where they rest and wait for a technician; traffic must still never collide, and
	// a robot blocked behind a stopped one waits at most for its repair (up to 5 minutes) on top.
	const cases = Array.from({ length: FAULT_CASES }, (_, i) => makeCase(i + 1));

	it.each(cases.map((c) => [c.seed, c.robots, c] as const))(
		'seed %i: %i robots, robot, pod and station faults drawn at random',
		{ timeout: 60_000 },
		(_seed, _r, c) => {
			const { sim, longestStuck } = runCase(c, { robotFaultsPerHour: 60, podDropsPerHour: 30, stationFaultsPerHour: 10 }, FAULT_TICKS);
			expect(rows(sim.state.world.fault).length).toBeGreaterThan(0);
			expect(sim.events.ofType('RobotStopped').length).toBeGreaterThan(0);
			// Faults this frequent can take most of a small fleet out of service at once (two technicians
			// work through them in turn), so trips need not finish; nobody may collide or wait unboundedly.
			expect(longestStuck).toBeLessThan(MAX_STUCK + 3_500);
		}
	);
});
