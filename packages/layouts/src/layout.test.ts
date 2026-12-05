import { describe, expect, it } from 'vitest';
import { LAYOUT_PRESETS, presetLayout, presetOptions } from './index';
import { cellIndex, generateToteG2P, type Layout, validateLayout, type Zone, zoneAt } from './layout';

const render = (l: Layout) =>
	Array.from({ length: l.depth }, (_, z) =>
		Array.from({ length: l.width }, (_, x) => {
			const zone = zoneAt(l, { x, z });
			const pod = l.pods.some((p) => p.x === x && p.z === z);
			return pod ? 'P' : { storage: '.', highway: ' ', queue: 'q', station: 'S', charger: 'C', packShip: '#', blocked: 'x' }[zone!];
		}).join('')
	);

describe('generateToteG2P', () => {
	it.each(LAYOUT_PRESETS)('generates a valid %s preset', (preset) => {
		const layout = presetLayout(preset);
		const opts = presetOptions(preset);
		expect(validateLayout(layout)).toEqual([]);
		expect(layout.zones).toHaveLength(opts.width * opts.depth);
		expect(layout.stations).toHaveLength(opts.stations);
		expect(layout.chargers).toHaveLength(opts.chargers);
		expect(layout.pods.length).toBeGreaterThan(0);
	});

	it('is deterministic', () => {
		expect(presetLayout('medium')).toEqual(presetLayout('medium'));
	});

	it('draws the small preset as expected', () => {
		expect(render(presetLayout('small'))).toMatchInlineSnapshot(`
			[
			  "xxxxxCxxxCxxxxCxxxCxxxxx",
			  "                        ",
			  " .P PP P. PP PP .P PP P ",
			  " .P PP P. PP PP .P PP P ",
			  " .P PP P. PP PP .P PP P ",
			  " .P PP P. PP PP .P PP P ",
			  "                        ",
			  " .P PP P. PP PP .P PP P ",
			  " .P PP P. PP PP .P PP P ",
			  " .P PP P. PP PP .P PP P ",
			  " .P PP P. PP PP .P PP P ",
			  "                        ",
			  "                        ",
			  "xxxxxxqxxxxxxqxxxxxxx###",
			  "xxxxxxqxxxxxxqxxxxxxx###",
			  "xxxxxxSxxxxxxSxxxxxxx###",
			]
		`);
	});

	it('honours pod density', () => {
		const opts = presetOptions('small');
		const full = generateToteG2P({ ...opts, podDensity: 1 });
		const half = generateToteG2P({ ...opts, podDensity: 0.5 });
		const storageCells = full.zones.filter((z) => z === 'storage').length;
		expect(full.pods).toHaveLength(storageCells);
		expect(half.pods).toHaveLength(storageCells / 2);
	});

	it('lists pods in row-major order', () => {
		const idx = presetLayout('small').pods.map((p) => cellIndex({ width: 24 }, p));
		expect(idx).toEqual([...idx].sort((a, b) => a - b));
	});

	it('rejects impossible options', () => {
		const opts = presetOptions('small');
		expect(() => generateToteG2P({ ...opts, width: 8 })).toThrow(RangeError);
		expect(() => generateToteG2P({ ...opts, podDensity: 0 })).toThrow(RangeError);
		expect(() => generateToteG2P({ ...opts, stations: 50 })).toThrow(RangeError);
		expect(() => generateToteG2P({ ...opts, chargers: 0 })).toThrow(RangeError);
	});
});

describe('validateLayout', () => {
	it('reports a pod walled in by blocked cells', () => {
		const layout = presetLayout('small');
		const pod = layout.pods[0]!;
		const zones = [...layout.zones];
		for (const [dx, dz] of [
			[1, 0],
			[-1, 0],
			[0, 1],
			[0, -1]
		] as const) {
			const n = { x: pod.x + dx, z: pod.z + dz };
			if (zoneAt(layout, n) !== undefined) zones[cellIndex(layout, n)] = 'blocked';
		}
		expect(validateLayout({ ...layout, zones })).toContain(`pod (${pod.x}, ${pod.z}) has no reachable neighbour`);
	});

	it('does not let an off-grid neighbour alias a reachable cell on another row', () => {
		// 12 x 12, all blocked except a station at (11, 1) and a pod at (0, 2). Index (-1, 2) == index (11, 1).
		const zones: Zone[] = new Array(144).fill('blocked');
		zones[1 * 12 + 11] = 'station';
		zones[2 * 12 + 0] = 'storage';
		const layout: Layout = {
			width: 12,
			depth: 12,
			cellSize: 1,
			zones,
			pods: [{ x: 0, z: 2 }],
			stations: [{ cell: { x: 11, z: 1 }, queue: [] }],
			chargers: []
		};
		expect(validateLayout(layout)).toEqual(['pod (0, 2) has no reachable neighbour']);
	});

	it('reports a station cut off from the others', () => {
		const layout = presetLayout('small');
		const second = layout.stations[1]!;
		const zones = [...layout.zones];
		zones[cellIndex(layout, second.queue[0]!)] = 'blocked';
		expect(validateLayout({ ...layout, zones })).toContain(
			`station (${second.cell.x}, ${second.cell.z}) is not connected to the first station`
		);
	});

	it('reports a layout without stations', () => {
		expect(validateLayout({ ...presetLayout('small'), stations: [] })).toEqual(['layout has no stations']);
	});
});
