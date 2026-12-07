import { describe, expect, it } from 'vitest';
import { cellIndex, validateLayout, zoneAt } from './layout';
import { generatePalletShip, MIN_PALLET_DEPTH, maxPockets, PALLET_PRESETS, palletPresetOptions, palletShipProblem } from './pallet';

describe('generatePalletShip', () => {
	it.each(PALLET_PRESETS)('generates a valid %s preset', (preset) => {
		const opts = palletPresetOptions(preset);
		const layout = generatePalletShip(opts);
		expect(validateLayout(layout)).toEqual([]);
		const { pallet } = layout;
		expect(pallet).toBeDefined();
		const docks = opts.inboundDocks + opts.outboundDocks;
		expect(layout.stations).toHaveLength(docks + opts.depalletizers + opts.palletizers);
		// Docks first, along the south wall; then the cell stations along the north wall.
		layout.stations.forEach((s, i) => {
			expect(zoneAt(layout, s.cell)).toBe(i < docks ? 'dock' : 'station');
			expect(s.cell.z).toBe(i < docks ? layout.depth - 1 : 0);
		});
		expect(layout.pods).toEqual([]);
		expect(layout.chargers).toHaveLength(opts.chargers);
		const b = pallet!.buffer;
		for (let z = b.z; z < b.z + b.depth; z++)
			for (let x = b.x; x < b.x + b.width; x++) expect(layout.zones[cellIndex(layout, { x, z })]).toBe('buffer');
	});

	it('is deterministic', () => {
		const opts = palletPresetOptions('small');
		expect(generatePalletShip(opts)).toEqual(generatePalletShip(opts));
	});

	it('refuses floors it has no room for', () => {
		const opts = palletPresetOptions('small');
		expect(palletShipProblem({ ...opts, depth: MIN_PALLET_DEPTH - 1 })?.key).toBe('depth');
		expect(palletShipProblem({ ...opts, inboundDocks: maxPockets(opts.width) })?.key).toBe('outboundDocks');
		expect(palletShipProblem({ ...opts, palletizers: maxPockets(opts.width) })?.key).toBe('palletizers');
		expect(palletShipProblem({ ...opts, chargers: 0 })?.key).toBe('chargers');
		expect(palletShipProblem({ ...opts, cellSize: 0 })?.key).toBe('cellSize');
		expect(() => generatePalletShip({ ...opts, depalletizers: 1.5 })).toThrow(/depalletizers/);
	});

	it('builds the smallest floor allowed', () => {
		const layout = generatePalletShip({
			...palletPresetOptions('small'),
			width: 12,
			depth: 12,
			inboundDocks: 2,
			outboundDocks: 2,
			depalletizers: 2,
			palletizers: 2,
			chargers: 2
		});
		expect(validateLayout(layout)).toEqual([]);
	});
});
