import { describe, expect, it } from 'vitest';
import { floorExtent, gridSize, LAYOUT_PRESETS } from './index';

describe('layout presets', () => {
	it('grow with size', () => {
		const areas = LAYOUT_PRESETS.map((p) => {
			const g = gridSize(p);
			return g.width * g.depth;
		});
		expect(areas).toEqual([...areas].sort((a, b) => a - b));
	});

	it('returns copies', () => {
		gridSize('small').width = 1;
		expect(gridSize('small').width).not.toBe(1);
	});

	it('computes the floor footprint', () => {
		expect(floorExtent({ width: 10, depth: 5, cellSize: 2 })).toEqual({ x: 20, z: 10 });
	});
});
