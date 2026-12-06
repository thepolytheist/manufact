// Property tests for movement: over many seeds and generated floors, robots never share a cell or
// swap cells, and work keeps flowing (trips finish, nobody stays stuck for long). The cases and
// their length are sized to keep this file around ten seconds in CI.
import { generateToteG2P, type Layout, presetLayout } from '@manufact/layouts';
import { type Cell, createSim, occupancy, parkingSpots, Rng, rows, type Sim } from '@manufact/sim-core';
import { describe, expect, it } from 'vitest';

const CASES = 12;
const TICKS = 4_000;
/** Longest a robot may go without finding a path, in ticks (5 sim-minutes). */
const MAX_STUCK = 3_000;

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
	const room = parkingSpots(layout).length + layout.chargers.length;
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

describe('movement properties', () => {
	const cases = Array.from({ length: CASES }, (_, i) => makeCase(i + 1));

	it.each(cases.map((c) => [c.seed, c.layout.width, c.layout.depth, c.layout.stations.length, c.robots, c] as const))(
		'seed %i: %ix%i floor, %i station(s), %i robots',
		{ timeout: 60_000 },
		(_seed, _w, _d, _s, _r, c) => {
			const sim = createSim({
				seed: c.seed,
				layout: c.layout,
				settings: { robots: c.robots, podVisitsPerHour: 150 * c.layout.stations.length }
			});
			let prev = new Map(rows(sim.state.world.robot).map((r) => [r.id, key(r.cell)]));
			let longestStuck = 0;
			for (let t = 0; t < TICKS; t++) {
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
				for (const r of rows(sim.state.world.robot)) {
					if (r.stuckSince !== null) longestStuck = Math.max(longestStuck, sim.state.clock.tick - r.stuckSince);
				}
			}
			expect(longestStuck).toBeLessThan(MAX_STUCK);
			expect(sim.events.ofType('TaskCompleted').filter((e) => e.kind === 'fetchPod').length).toBeGreaterThan(0);
			expect(sim.events.ofType('BatteryDepleted')).toEqual([]);
		}
	);
});
