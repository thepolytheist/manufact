import { generatePalletShip, palletPresetOptions, presetLayout } from '@manufact/layouts';
import { describe, expect, it } from 'vitest';
import { createSim, type Sim } from '../index';
import type { Pod, Station } from '../model';
import { DEFAULT_PALLET_SETTINGS, PALLET_SETTING_KEYS } from '../settings';
import { get, remove, rows } from '../store';
import { at } from '../systems/context';
import { inboundLoad, jammed, palletAt, palletCases } from './pallet';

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

/**
 * Steps a pallet run one tick at a time, recording each outbound trailer's capacity and every
 * outbound departure with the capacity that trailer had. `each` runs before every tick, so a test
 * can change settings at a chosen moment. A trailer that docks and leaves in one tick took the
 * setting in force that tick.
 */
function departures(sim: Sim, ticks: number, each: (sim: Sim) => void = () => {}) {
	const capacity = new Map<number, number>();
	const out: { trailerId: number; orders: number; capacity: number }[] = [];
	for (let i = 0; i < ticks; i++) {
		each(sim);
		const seq = sim.events.toJSON().length;
		sim.step(1);
		const setting = sim.state.settings.trailerPallets as number;
		for (const t of rows(sim.state.world.trailer)) if (t.capacity !== undefined) capacity.set(t.id, t.capacity);
		for (const e of sim.events.since(seq)) {
			if (e.type !== 'TrailerDeparted' || e.kind !== 'outbound') continue;
			const id = e.refs.find((r) => r.kind === 'trailer')?.id as number;
			out.push({ trailerId: id, orders: e.orders, capacity: capacity.get(id) ?? setting });
		}
	}
	return { capacity, out };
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

	it('writes off a damaged case and still ships the order', () => {
		const sim = pallet();
		const pals = stationsOf(sim, 'pal');
		for (const pal of pals) sim.enqueue({ type: 'injectFault', fault: 'damagedCase', target: { kind: 'station', id: pal.id } });
		sim.step(18_000);
		const damaged = rows(sim.state.world.fault).filter((f) => f.type === 'damagedCase');
		expect(damaged).toHaveLength(pals.length);
		expect(damaged.every((f) => f.phase === 'resolved' && f.orderId !== null)).toBe(true);
		expect(sim.state.metrics.pallet?.casesWrittenOff).toBe(pals.length);
		const orders = damaged.map((f) => sim.state.world.order.rows[f.orderId as number]);
		for (const order of orders) expect(order).toBeDefined();
		// Each hit order is re-booked, built and shipped on a later trailer; step on until it has.
		for (let i = 0; i < 20 && !orders.every((o) => o?.status === 'shipped'); i++) sim.step(1800);
		for (const order of orders) expect(order?.status).toBe('shipped');
	}, 60_000);

	it('counts trailers in when inbound ones arrive and out when outbound ones leave', () => {
		const sim = pallet();
		sim.step(54_000);
		const arrived = sim.events.ofType('TrailerArrived');
		const departed = sim.events.ofType('TrailerDeparted');
		// Both kinds come and go, so counting every event would give other totals.
		expect(arrived.some((e) => e.kind === 'outbound')).toBe(true);
		expect(departed.some((e) => e.kind === 'inbound')).toBe(true);
		const m = sim.state.metrics.pallet;
		expect(m?.trailersIn).toBe(arrived.filter((e) => e.kind === 'inbound').length);
		expect(m?.trailersOut).toBe(departed.filter((e) => e.kind === 'outbound').length);
		expect(m?.trailersIn).toBeGreaterThan(0);
		expect(m?.trailersOut).toBeGreaterThan(0);
	}, 60_000);

	it('reports the cases a pallet came with when it is emptied, whatever the setting is by then', () => {
		const sim = pallet();
		const depals = stationsOf(sim, 'depal');
		const onDepal = () => depals.map((d) => palletAt(sim.state.world, d.cell)).find((p) => p !== undefined);
		for (let i = 0; i < 54_000 && !onDepal(); i++) sim.step();
		const first = onDepal();
		expect(first).toBeDefined();
		expect(first?.received).toBe(DEFAULT_PALLET_SETTINGS.casesPerPallet);
		sim.enqueue({ type: 'updateSettings', settings: { casesPerPallet: DEFAULT_PALLET_SETTINGS.casesPerPallet * 2 } });
		const emptied = () => sim.events.ofType('PalletEmptied').find((e) => e.refs.some((r) => r.kind === 'pod' && r.id === first?.id));
		for (let i = 0; i < 18_000 && !emptied(); i++) sim.step();
		expect(sim.state.settings.casesPerPallet).toBe(DEFAULT_PALLET_SETTINGS.casesPerPallet * 2);
		expect(emptied()?.cases).toBe(DEFAULT_PALLET_SETTINGS.casesPerPallet);
	}, 30_000);

	it('puts a dropped pallet where it was going, never back on a door that holds the next one', () => {
		const sim = pallet();
		const { world } = sim.state;
		const docks = stationsOf(sim, 'inbound');
		const onDock = (pod: Pod) => docks.find((d) => at(pod.cell, d.cell));
		const homes = new Map<number, Station>();
		// A pallet lifted off a door, carried clear of it, with the next pallet already unloaded there.
		let carried: Pod | undefined;
		let door: Station | undefined;
		for (let i = 0; i < 36_000 && !carried; i++) {
			sim.step();
			for (const pod of rows(world.pod)) {
				const dock = pod.carriedBy === null ? onDock(pod) : undefined;
				if (dock && !homes.has(pod.id)) homes.set(pod.id, dock);
				const from = homes.get(pod.id);
				const next = from && palletAt(world, from.cell);
				if (pod.carriedBy !== null && from && next && next.id !== pod.id) {
					carried = pod;
					door = from;
				}
			}
		}
		expect(carried && door).toBeTruthy();
		const pod = carried as Pod;
		const move = rows(world.task).find((t) => t.kind === 'movePallet' && t.podId === pod.id);
		const dest = get(world.station, move?.stationId as number) as Station;
		expect(dest.kind).toBe('depal');
		expect(pod.home).toEqual(dest.cell);
		sim.enqueue({ type: 'injectFault', fault: 'droppedPod', target: { kind: 'pod', id: pod.id } });
		const shared = () => {
			const standing = rows(world.pod).filter((p) => p.carriedBy === null);
			return standing.some((p, i) => standing.some((q, j) => j > i && at(p.cell, q.cell)));
		};
		const emptied = () => sim.events.ofType('PalletEmptied').some((e) => e.refs.some((r) => r.kind === 'pod' && r.id === pod.id));
		for (let i = 0; i < 18_000 && !emptied(); i++) {
			sim.step();
			expect(shared()).toBe(false);
		}
		const drop = rows(world.fault).find((f) => f.type === 'droppedPod' && f.target.id === pod.id);
		expect(drop?.phase).toBe('resolved');
		expect(emptied()).toBe(true);
		expect(sim.events.ofType('PalletEmptied').find((e) => e.refs.some((r) => r.kind === 'pod' && r.id === pod.id))?.refs).toContainEqual({
			kind: 'station',
			id: dest.id
		});
	}, 60_000);

	it('loads a dropped pallet bound for a trailer once, where it is set back down', () => {
		const sim = pallet();
		const { world } = sim.state;
		const outbound = stationsOf(sim, 'outbound');
		const toTrailer = () =>
			rows(world.task).find(
				(t) =>
					t.kind === 'movePallet' &&
					t.robotId !== null &&
					outbound.some((d) => d.id === t.stationId) &&
					get(world.pod, t.podId as number)?.carriedBy !== null
			);
		for (let i = 0; i < 72_000 && !toTrailer(); i++) sim.step();
		const move = toTrailer();
		expect(move).toBeTruthy();
		const podId = move?.podId as number;
		const order = rows(world.order).find((o) => o.palletId === podId);
		expect(order?.status).toBe('staged');
		sim.enqueue({ type: 'injectFault', fault: 'droppedPod', target: { kind: 'pod', id: podId } });
		const loaded = () => sim.events.ofType('PalletLoaded').filter((e) => e.refs.some((r) => r.kind === 'pod' && r.id === podId));
		for (let i = 0; i < 18_000 && loaded().length === 0; i++) {
			sim.step();
			// No task is left pointing at a pallet that is gone.
			for (const t of rows(world.task)) if (t.kind === 'movePallet') expect(get(world.pod, t.podId as number)).toBeTruthy();
		}
		expect(loaded()).toHaveLength(1);
		expect(get(world.pod, podId)).toBeUndefined();
		expect(rows(world.task).some((t) => t.podId === podId)).toBe(false);
		expect(loaded()[0]?.refs).toContainEqual({ kind: 'station', id: move?.stationId });
		sim.step(1200);
		expect(loaded()).toHaveLength(1);
	}, 60_000);

	it('loads every pallet standing at an outbound door in the same tick', () => {
		const sim = pallet();
		const { world } = sim.state;
		const standing = () =>
			rows(world.order).filter((o) => {
				const pod = o.status === 'staged' && o.palletId != null ? get(world.pod, o.palletId) : undefined;
				return pod && pod.carriedBy === null;
			});
		for (let i = 0; i < 72_000 && standing().length < 2; i++) sim.step();
		const [a, b] = standing();
		expect(a && b).toBeTruthy();
		const dock = stationsOf(sim, 'outbound').find((d) =>
			rows(world.trailer).some((t) => t.dockId === d.id && t.arriveTick <= sim.state.clock.tick)
		);
		expect(dock).toBeTruthy();
		for (const o of [a, b]) {
			const pod = get(world.pod, o?.palletId as number) as Pod;
			const task = rows(world.task).find((t) => t.podId === pod.id);
			if (task) remove(world.task, task.id);
			pod.cell = { ...(dock as Station).cell };
		}
		const tasks = rows(world.task).length;
		sim.step();
		expect([get(world.order, a?.id as number)?.status, get(world.order, b?.id as number)?.status]).toEqual(['loaded', 'loaded']);
		expect(get(world.pod, a?.palletId as number)).toBeUndefined();
		expect(get(world.pod, b?.palletId as number)).toBeUndefined();
		expect(rows(world.task).length).toBeLessThanOrEqual(tasks);
	}, 60_000);

	it('counts a pallet standing at an outbound door against its trailer', () => {
		const sim = pallet({ trailerPallets: 1 });
		const { world } = sim.state;
		const standing = () =>
			rows(world.order).filter((o) => {
				const pod = o.status === 'staged' && o.palletId != null ? get(world.pod, o.palletId) : undefined;
				return pod && pod.carriedBy === null;
			});
		for (let i = 0; i < 72_000 && standing().length < 2; i++) sim.step();
		const [a, b] = standing();
		expect(a && b).toBeTruthy();
		const now = sim.state.clock.tick;
		const [dock, ...others] = stationsOf(sim, 'outbound').filter((d) =>
			rows(world.trailer).some((t) => t.dockId === d.id && t.arriveTick <= now && t.orders.length === 0)
		);
		expect(dock).toBeTruthy();
		// Only this dock's empty trailer has room, and A stands at its door with no move, as after a drop.
		for (const t of rows(world.trailer)) if (t.kind === 'outbound' && t.dockId !== dock?.id) remove(world.trailer, t.id);
		expect(others.every((d) => !rows(world.trailer).some((t) => t.dockId === d.id))).toBe(true);
		for (const o of [a, b]) {
			const task = rows(world.task).find((t) => t.podId === o?.palletId);
			if (task) remove(world.task, task.id);
		}
		(get(world.pod, a?.palletId as number) as Pod).cell = { ...(dock as Station).cell };
		sim.step();
		// A is loaded (and the full trailer leaves with it), and B isn't sent to the trailer A filled.
		expect(['loaded', 'shipped']).toContain(get(world.order, a?.id as number)?.status);
		expect(rows(world.task).some((t) => t.podId === b?.palletId && t.stationId === dock?.id)).toBe(false);
	}, 60_000);

	it('refuses a setting the floor does not use, and records nothing', () => {
		const tote = createSim({ seed: 42, layout: presetLayout('small') });
		tote.enqueue({ type: 'updateSettings', settings: { casesPerPallet: 40 } });
		expect(() => tote.step()).toThrow(/casesPerPallet is not a setting for Tote goods-to-person/);
		expect('casesPerPallet' in tote.state.settings).toBe(false);
		expect(tote.state.commands).toHaveLength(0);
		const sim = pallet();
		sim.enqueue({ type: 'updateSettings', settings: { casesPerPallet: 40 } });
		sim.step();
		expect(sim.state.settings.casesPerPallet).toBe(40);
		sim.enqueue({ type: 'updateSettings', settings: { slotsPerStation: 4 } });
		expect(() => sim.step()).toThrow(/slotsPerStation is not a setting for Pallet shipping/);
	});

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
	it('keeps a docked trailer at the size it docked with when the limit is raised', () => {
		const sim = pallet({ trailerPallets: 2 });
		let raisedAt = -1;
		const docked = new Set<number>();
		const { out } = departures(sim, 30_000, (s) => {
			if (raisedAt >= 0) return;
			// Raise the limit once a docked trailer has a pallet aboard or on its way.
			for (const t of rows(s.state.world.trailer)) {
				if (t.kind !== 'outbound' || t.capacity !== 2) continue;
				const bound = rows(s.state.world.task).some((k) => k.stationId === t.dockId);
				if (t.orders.length > 0 || bound) {
					for (const u of rows(s.state.world.trailer)) if (u.capacity !== undefined) docked.add(u.id);
					s.enqueue({ type: 'updateSettings', settings: { trailerPallets: 12 } });
					raisedAt = s.state.clock.tick;
					return;
				}
			}
		});
		expect(raisedAt).toBeGreaterThanOrEqual(0);
		const before = out.filter((d) => docked.has(d.trailerId));
		expect(before.length).toBeGreaterThan(0);
		for (const d of before) {
			expect(d.capacity).toBe(2);
			expect(d.orders).toBeLessThanOrEqual(2);
		}
		// Trailers that dock after the change take the new size.
		expect(out.some((d) => !docked.has(d.trailerId) && d.capacity === 12)).toBe(true);
	}, 60_000);

	it("applies a lowered limit to the next trailer, and never ships past a trailer's size", () => {
		const sim = pallet();
		let changes = 0;
		const { out } = departures(sim, 48_000, (s) => {
			const tick = s.state.clock.tick;
			if (changes === 0 && tick === 9000) {
				s.enqueue({ type: 'updateSettings', settings: { trailerPallets: 1 } });
				changes++;
			} else if (changes === 1 && tick === 21_000) {
				s.enqueue({ type: 'updateSettings', settings: { trailerPallets: 4 } });
				changes++;
			}
		});
		expect(changes).toBe(2);
		for (const d of out) expect(d.orders).toBeLessThanOrEqual(d.capacity);
		// A trailer docked before the drop kept its size; later ones took 1, then 4.
		expect(out.some((d) => d.capacity === 12)).toBe(true);
		expect(out.some((d) => d.capacity === 1)).toBe(true);
		expect(out.some((d) => d.capacity === 4)).toBe(true);
	}, 60_000);
	it('sizes the trailers docked at the start from the setting they were placed with', () => {
		const sim = pallet({ trailerPallets: 3 });
		const seeded = rows(sim.state.world.trailer).filter((t) => t.kind === 'outbound');
		expect(seeded.length).toBeGreaterThan(0);
		for (const t of seeded) expect(t.capacity).toBe(3);
		// A change before the first tick waits for the next trailer, as it would at any other time.
		sim.enqueue({ type: 'updateSettings', settings: { trailerPallets: 8 } });
		sim.step(1);
		for (const t of seeded) expect(get(sim.state.world.trailer, t.id)?.capacity).toBe(3);
	});
});
