import { parseLayout } from '@manufact/layouts';
import { describe, expect, it } from 'vitest';
import type { Robot } from '../model';
import { MinHeap } from './heap';
import { occupancy, type Plan } from './plan';
import { Reservations } from './reservations';

const layout = parseLayout('H>H>H>H.');
const cell = { x: 1, z: 0 };

describe('Reservations', () => {
	it('finds the free stretch around a tick, ignoring the asking robot', () => {
		const res = new Reservations(layout);
		res.add(cell, { from: 10, to: 20, robotId: 1 });
		res.add(cell, { from: 40, to: null, robotId: 2 });
		expect(res.safeInterval(cell, 5, 3)).toEqual({ start: 0, end: 9 });
		expect(res.safeInterval(cell, 25, 3)).toEqual({ start: 21, end: 39 });
		expect(res.safeInterval(cell, 15, 3)).toBeNull();
		expect(res.safeInterval(cell, 15, 1)).toEqual({ start: 0, end: 39 });
		expect(res.safeInterval(cell, 50, 3)).toBeNull();
		expect(res.conflict(cell, 21, 39, 3)).toBeNull();
		expect(res.conflict(cell, 21, 40, 3)?.robotId).toBe(2);
	});

	it('holds consecutive cells with overlap while driving, and the goal forever', () => {
		const plan: Plan = {
			from: { x: 0, z: 0 },
			heading: 1,
			start: 0,
			segments: [
				{
					kind: 'run',
					heading: 1,
					cells: [
						{ x: 1, z: 0 },
						{ x: 2, z: 0 }
					],
					times: [5, 15, 22]
				}
			],
			goal: { x: 2, z: 0 },
			end: 22
		};
		expect(occupancy(plan)).toEqual([
			{ cell: { x: 0, z: 0 }, from: 0, to: 15 },
			{ cell: { x: 1, z: 0 }, from: 5, to: 22 },
			{ cell: { x: 2, z: 0 }, from: 15, to: null }
		]);
		const res = new Reservations(layout);
		res.addRobot({ id: 1, cell: plan.from } as Robot, plan, 16);
		expect(res.at({ x: 0, z: 0 })).toEqual([]);
		expect(res.at({ x: 1, z: 0 })).toEqual([{ from: 16, to: 22, robotId: 1 }]);
		res.removeRobot(1);
		expect(res.at({ x: 2, z: 0 })).toEqual([]);
	});
});

describe('MinHeap', () => {
	it('pops smallest first and keeps insertion order on ties', () => {
		const heap = new MinHeap<string>();
		for (const [k, v] of [
			[3, 'c'],
			[1, 'a1'],
			[2, 'b'],
			[1, 'a2']
		] as const)
			heap.push(k, v);
		expect([heap.pop(), heap.pop(), heap.pop(), heap.pop(), heap.pop()]).toEqual(['a1', 'a2', 'b', 'c', undefined]);
	});
});
