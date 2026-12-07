import { generatePalletShip, palletPresetOptions, presetLayout } from '@manufact/layouts';
import { describe, expect, it } from 'vitest';
import { createSim, type Sim } from '../index';
import { DEFAULT_PALLET_SETTINGS, PALLET_SETTING_KEYS } from '../settings';
import { rows } from '../store';
import { inboundLoad, jammed, palletCases } from './pallet';

const layout = generatePalletShip(palletPresetOptions('small'));
const pallet = (settings = {}, seed = 42): Sim => createSim({ facility: 'palletShip', seed, layout, settings });
const stationsOf = (sim: Sim, kind: string) => rows(sim.state.world.station).filter((s) => s.kind === kind);

/** Every case the floor has ever had, wherever it is now: nothing appears or vanishes. */
function caseLedger(sim: Sim, initialBuffer: number) {
	const { world, metrics } = sim.state;
	const outbound = new Set(rows(world.order).flatMap((o) => (o.palletId == null ? [] : [o.palletId])));
	const inboundPods = rows(world.pod).filter((p) => !outbound.has(p.id));
	const held =
		rows(world.buffer).reduce((n, s) => n + s.qty, 0) +
		rows(world.case).length +
		inboundPods.reduce((n, p) => n + palletCases(p), 0) +
		rows(world.order).reduce((n, o) => n + o.lines.reduce((m, l) => m + l.picked, 0), 0) +
		(metrics.pallet?.casesWrittenOff ?? 0);
	const received = initialBuffer + (metrics.pallet?.palletsReceived ?? 0) * DEFAULT_PALLET_SETTINGS.casesPerPallet;
	return { held, received };
}

describe('pallet shipping floor', () => {
	it('names its facility and starts from its own defaults', () => {
		const sim = pallet();
		expect(sim.state.facility).toBe('palletShip');
		expect(sim.state.settings.skus).toBe(60);
		for (const k of PALLET_SETTING_KEYS) expect(sim.state.settings[k]).toBe(DEFAULT_PALLET_SETTINGS[k]);
		expect(stationsOf(sim, 'conveyor')).toHaveLength(1);
		expect(rows(sim.state.world.trailer).filter((t) => t.kind === 'outbound')).toHaveLength(3);
		expect(sim.state.metrics.pallet?.trailersIn).toBe(0);
	});

	it('leaves pallet settings out of a tote run', () => {
		const tote = createSim({ seed: 42, layout: presetLayout('small') });
		for (const k of PALLET_SETTING_KEYS) expect(k in tote.state.settings).toBe(false);
		expect(tote.state.metrics.pallet).toBeUndefined();
	});

	it('refuses a floor that is not a pallet floor', () => {
		expect(() => createSim({ facility: 'palletShip', layout: presetLayout('small') })).toThrow(/not a pallet floor/);
	});

	it('ships orders end to end and conserves cases', () => {
		const sim = pallet();
		const initial = rows(sim.state.world.buffer).reduce((n, s) => n + s.qty, 0);
		for (let i = 0; i < 8; i++) {
			sim.step(9000);
			const { held, received } = caseLedger(sim, initial);
			expect(held).toBe(received);
			for (const s of rows(sim.state.world.buffer)) expect(s.reserved).toBeLessThanOrEqual(s.qty);
		}
		const m = sim.state.metrics;
		expect(m.ordersShipped).toBeGreaterThan(20);
		expect(m.pallet?.trailersIn).toBeGreaterThan(5);
		expect(m.pallet?.trailersOut).toBeGreaterThan(5);
		// Every built pallet is loaded, but for those still waiting at a palletizer for a forklift.
		const built = m.pallet?.palletsBuilt ?? 0;
		const loaded = m.pallet?.palletsLoaded ?? 0;
		expect(loaded).toBeLessThanOrEqual(built);
		expect(built - loaded).toBeLessThanOrEqual(stationsOf(sim, 'pal').length);
		// Nothing waits for long: every open order is under two hours old.
		const now = sim.state.clock.tick;
		for (const o of rows(sim.state.world.order)) if (o.status !== 'shipped') expect(now - o.createdTick).toBeLessThan(72_000);
		expect(Math.min(...rows(sim.state.world.robot).map((r) => r.battery))).toBeGreaterThan(0);
	}, 60_000);

	it('is deterministic', () => {
		const a = pallet();
		const b = pallet();
		a.step(6000);
		b.step(6000);
		expect(a.hash()).toBe(b.hash());
		const c = pallet({}, 43);
		c.step(6000);
		expect(c.hash()).not.toBe(a.hash());
	}, 30_000);

	it('brings inbound stock for what is short, a pallet at a time', () => {
		const sim = pallet();
		for (const s of rows(sim.state.world.buffer)) s.qty = 0;
		const load = inboundLoad(sim.state.world, sim.state.settings);
		expect(load).toHaveLength(DEFAULT_PALLET_SETTINGS.palletsPerTruck);
		// The most popular SKU is furthest short, so it comes first.
		expect(load[0]?.skuId).toBe(1);
		for (const s of rows(sim.state.world.buffer)) s.qty = DEFAULT_PALLET_SETTINGS.bufferCapacity;
		expect(inboundLoad(sim.state.world, sim.state.settings)).toEqual([]);
	});

	it('holds every case while the conveyor is jammed, until a technician clears it', () => {
		const sim = pallet();
		sim.step(3000);
		const conveyor = stationsOf(sim, 'conveyor')[0]!;
		sim.enqueue({ type: 'injectFault', fault: 'conveyorJam', target: { kind: 'station', id: conveyor.id } });
		sim.step(2);
		expect(jammed(sim.state.world)).toBe(true);
		const belt = () => rows(sim.state.world.case).map((c) => `${c.id}@${c.dueTick}`);
		const before = rows(sim.state.world.case).map((c) => c.id);
		sim.step(500);
		// No case left the belt, and none arrived anywhere.
		for (const id of before) expect(sim.state.world.case.rows[id]).toBeDefined();
		expect(belt().length).toBe(before.length);
		sim.step(3000);
		expect(jammed(sim.state.world)).toBe(false);
		const fault = rows(sim.state.world.fault).find((f) => f.type === 'conveyorJam')!;
		expect(fault.phase).toBe('resolved');
		expect(sim.state.metrics.pallet?.jammedTicks).toBeGreaterThan(1000);
	}, 30_000);

	it('writes off a damaged case and still completes the order', () => {
		const sim = pallet();
		const pals = stationsOf(sim, 'pal');
		for (const pal of pals) sim.enqueue({ type: 'injectFault', fault: 'damagedCase', target: { kind: 'station', id: pal.id } });
		sim.step(18_000);
		const damaged = rows(sim.state.world.fault).filter((f) => f.type === 'damagedCase');
		expect(damaged.every((f) => f.phase === 'resolved' && f.orderId !== null)).toBe(true);
		expect(sim.state.metrics.pallet?.casesWrittenOff).toBe(pals.length);
		for (const f of damaged) {
			const order = sim.state.world.order.rows[f.orderId as number];
			if (order) expect(['loaded', 'shipped', 'staged', 'building']).toContain(order.status);
		}
	}, 30_000);

	it('pauses a depalletizer that is down, and refuses faults that do not fit', () => {
		const sim = pallet();
		const [depal] = stationsOf(sim, 'depal');
		sim.enqueue({ type: 'injectFault', fault: 'stationDown', target: { kind: 'station', id: depal!.id } });
		sim.step(1);
		expect(depal!.dueTick).toBeNull();
		const [dock] = stationsOf(sim, 'inbound');
		expect(() => {
			sim.enqueue({ type: 'injectFault', fault: 'stationDown', target: { kind: 'station', id: dock!.id } });
			sim.step();
		}).toThrow(/depalletizer or palletizer station, not an inbound station/);
		expect(() => {
			sim.enqueue({ type: 'injectFault', fault: 'mispick', target: { kind: 'station', id: stationsOf(sim, 'pal')[0]!.id } });
			sim.step();
		}).toThrow(/hits a pick station, not a palletizer station/);
		// A pallet floor keeps no inventory records, so it has no count to drift.
		while (rows(sim.state.world.pod).length === 0) sim.step(100);
		expect(() => {
			sim.enqueue({ type: 'injectFault', fault: 'inventoryDiscrepancy', target: { kind: 'pod', id: rows(sim.state.world.pod)[0]!.id } });
			sim.step();
		}).toThrow(/keeps no inventory records/);
	});

	it('keeps shipping with background faults on', () => {
		const sim = pallet({ robotFaultsPerHour: 6, podDropsPerHour: 2, stationFaultsPerHour: 1 }, 7);
		sim.step(72_000);
		expect(sim.state.metrics.ordersShipped).toBeGreaterThan(30);
		const open = rows(sim.state.world.fault).filter((f) => f.phase !== 'resolved' && sim.state.clock.tick - f.startTick > 9000);
		expect(open).toEqual([]);
	}, 60_000);
});
