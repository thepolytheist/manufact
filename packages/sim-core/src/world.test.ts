import { presetLayout, presetOptions } from '@manufact/layouts';
import { describe, expect, it } from 'vitest';
import { createSim, type SimState } from './index';
import { count, rows } from './store';

const layout = presetLayout('small');

describe('world seeding', () => {
	const sim = createSim({ seed: 42, layout });
	const { world } = sim.state;

	it('creates stations, chargers, pods and robots from the layout', () => {
		const opts = presetOptions('small');
		const kinds = rows(world.station).map((s) => s.kind);
		expect(kinds).toEqual([...Array(opts.stations).fill('pick'), ...Array(sim.state.settings.packers).fill('pack'), 'ship', 'exception']);
		const packArea = rows(world.station).filter((s) => s.kind !== 'pick');
		for (const s of packArea) expect(layout.zones[s.cell.z * layout.width + s.cell.x]).toBe('packShip');
		expect(count(world.charger)).toBe(opts.chargers);
		expect(count(world.pod)).toBe(layout.pods.length);
		expect(count(world.robot)).toBe(sim.state.settings.robots);
		expect(count(world.sku)).toBe(sim.state.settings.skus);
	});

	it('docks the first robots on chargers', () => {
		for (const charger of rows(world.charger)) {
			const robot = world.robot.rows[charger.robotId!]!;
			expect(robot.cell).toEqual(charger.cell);
			expect(robot.state).toBe('charging');
		}
	});

	it('keeps inventory records in step with bin contents', () => {
		const records = rows(world.inventory);
		expect(records.length).toBeGreaterThan(0);
		for (const r of records) {
			const bin = world.pod.rows[r.podId]!.faces[r.face]!.bins[r.bin]!;
			expect(bin).toEqual({ skuId: r.skuId, qty: r.qty });
		}
	});

	it('uses the per-station picker setting', () => {
		const s = createSim({ layout, settings: { pickers: ['arm'] } });
		expect(rows(s.state.world.station).map((st) => st.picker)).toEqual(['arm', 'human', null, null, null, null]);
	});

	it('rejects bad settings', () => {
		expect(() => createSim({ layout, settings: { robots: 0 } })).toThrow(RangeError);
		expect(() => createSim({ layout, settings: { robots: 10_000 } })).toThrow(RangeError);
		expect(() => createSim({ layout, settings: { binFill: 2 } })).toThrow(RangeError);
		expect(() => createSim({ seed: 1.5 })).toThrow(RangeError);
	});
});

describe('state', () => {
	it('is the same for the same seed and different for another', () => {
		expect(createSim({ seed: 42, layout }).hash()).toBe(createSim({ seed: 42, layout }).hash());
		expect(createSim({ seed: 42, layout }).hash()).not.toBe(createSim({ seed: 43, layout }).hash());
	});

	it('survives a JSON round trip unchanged', () => {
		const sim = createSim({ seed: 7, layout });
		sim.step(10);
		const copy = JSON.parse(JSON.stringify(sim.state)) as SimState;
		expect(copy).toEqual(sim.state);
		expect(createSim().hash()).not.toBe(sim.hash());
		// Iteration order survives the trip too.
		expect(rows(copy.world.pod).map((p) => p.id)).toEqual(rows(sim.state.world.pod).map((p) => p.id));
	});
});
