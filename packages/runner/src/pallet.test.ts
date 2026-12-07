import { isWorkerMessage, palletPresetScenario, simOptions } from '@manufact/protocol';
import { createSim, rows } from '@manufact/sim-core';
import { describe, expect, it } from 'vitest';
import { facilityViews } from './facility';
import { bufferView, palletEntityView, palletWorld, standingPallets, trailerViews } from './pallet';

const SIM = createSim(simOptions(palletPresetScenario('small')));
SIM.step(6000);
const views = facilityViews('palletShip');

describe('pallet views', () => {
	it('list the fixtures that never move', () => {
		const w = palletWorld(SIM.state);
		const kinds = new Set(w.stations.map((s) => s.kind));
		expect([...kinds].sort()).toEqual(['conveyor', 'depal', 'inbound', 'outbound', 'pal']);
		expect(w.chargers.length).toBe(rows(SIM.state.world.charger).length);
		expect(views.staticWorld(SIM.state).facility).toBe('palletShip');
	});

	it('send diffs the page accepts, with trailers, pallets and the buffer', () => {
		const diff = views.differ(SIM.state).next(SIM.state, [], true);
		const message = { type: 'diff', tick: 0, samples: [], metrics: {}, faults: [], technicians: [], ...diff };
		expect(isWorkerMessage(message)).toBe(true);
		expect(diff.facility).toBe('palletShip');
		if (diff.facility !== 'palletShip') return;
		expect(diff.trailers.some((t) => t.kind === 'outbound')).toBe(true);
		expect(diff.orders.length).toBeGreaterThan(0);
		expect(diff.buffer.cases).toBeGreaterThan(0);
		expect(diff.buffer.cases).toBeLessThanOrEqual(diff.buffer.capacity);
	});

	it('count the cases on the floor the way the sim holds them', () => {
		const pallets = standingPallets(SIM.state);
		for (const p of pallets) expect(rows(SIM.state.world.pod).find((pod) => pod.id === p.id)?.carriedBy).toBeNull();
		const buffer = bufferView(SIM.state);
		expect(buffer.booked).toBeLessThanOrEqual(buffer.cases + buffer.conveyor + 1000);
		expect(buffer.jammed).toBe(false);
	});

	it('show stations, pallets and trailers in the inspector', () => {
		const pal = rows(SIM.state.world.station).find((s) => s.kind === 'pal');
		const station = pal && palletEntityView(SIM.state, { kind: 'station', id: pal.id });
		expect(station?.entity).toBe('station');
		expect(station?.entity === 'station' && station.inject.map((i) => i.fault)).toContain('stationDown');
		const trailer = trailerViews(SIM.state)[0];
		const view = trailer && palletEntityView(SIM.state, { kind: 'trailer', id: trailer.id });
		expect(view?.entity === 'trailer' && view.trailer).toEqual(trailer);
		const pod = rows(SIM.state.world.pod)[0];
		const pallet = pod && palletEntityView(SIM.state, { kind: 'pod', id: pod.id });
		expect(pallet?.entity === 'pod' && pallet.bins.every((b) => b.recordQty === null)).toBe(true);
		const robot = palletEntityView(SIM.state, { kind: 'robot', id: 1 });
		expect(robot?.entity).toBe('robot');
		expect(palletEntityView(SIM.state, { kind: 'trailer', id: 99_999 })).toBeNull();
	});

	it('show an order with its pallet and the forklift carrying it', () => {
		const sim = createSim(simOptions(palletPresetScenario('small')));
		const carried = () =>
			rows(sim.state.world.order).find((o) => {
				const pod = o.palletId == null ? undefined : rows(sim.state.world.pod).find((p) => p.id === o.palletId);
				return o.status === 'staged' && pod !== undefined && pod.carriedBy !== null;
			});
		for (let i = 0; i < 36_000 && !carried(); i++) sim.step();
		const order = carried();
		expect(order).toBeDefined();
		const pallet = rows(sim.state.world.pod).find((p) => p.id === order?.palletId);
		const view = palletEntityView(sim.state, { kind: 'order', id: order?.id as number });
		expect(view?.entity).toBe('order');
		if (view?.entity !== 'order') return;
		expect(view.pods).toContain(pallet?.id);
		expect(view.robots).toContain(pallet?.carriedBy);
	}, 30_000);

	it('export the orders and metrics', () => {
		expect(views.rowsCsv(SIM.state).csv.split('\r\n').length).toBeGreaterThan(2);
		expect(views.metricsCsv(SIM.state).split('\r\n').length).toBeGreaterThan(2);
	});
});
