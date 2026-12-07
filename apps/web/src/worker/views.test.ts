import { cellIndex, presetLayout } from '@manufact/layouts';
import { readRobot, robotCount } from '@manufact/protocol';
import { createSim, get, insert, type Order, rows, type Sim, type Tote } from '@manufact/sim-core';
import { describe, expect, it } from 'vitest';
import {
	droppedPods,
	entityView,
	faultFields,
	fullDiffOrders,
	orderView,
	pathSegments,
	recentTimeline,
	reservationHeat,
	robotFrames,
	staticWorld,
	stationViews,
	touchedOrders
} from './views';

/** The small floor, run until orders are flowing. */
function busy(): Sim {
	const sim = createSim({ seed: 3, layout: presetLayout('small'), settings: { robots: 8, ordersPerHour: 1200 } });
	sim.step(6000);
	return sim;
}

const SIM = busy();

describe('robotFrames', () => {
	it('puts a robot at rest on its cell centre', () => {
		const sim = createSim({ seed: 1, layout: presetLayout('small'), settings: { robots: 3, ordersPerHour: 0 } });
		const buf = robotFrames(sim.state, 0);
		expect(robotCount(buf)).toBe(3);
		rows(sim.state.world.robot).forEach((robot, i) => {
			expect(readRobot(buf, i)).toMatchObject({ id: robot.id, x: robot.cell.x, z: robot.cell.z, heading: robot.heading, pod: null });
		});
	});

	it('shows carried pods and moving robots between cells', () => {
		const state = SIM.state;
		const buf = robotFrames(state, state.clock.tick + 0.5);
		const frames = rows(state.world.robot).map((_, i) => readRobot(buf, i));
		for (const [i, robot] of rows(state.world.robot).entries()) {
			const f = frames[i];
			if (robot.podId !== null) expect(f?.pod).toBe(robot.podId);
			expect(f?.state).toBe(robot.state);
		}
		// Somebody is mid-run at a half tick.
		expect(frames.some((f) => !Number.isInteger(f.x) || !Number.isInteger(f.z))).toBe(true);
	});
});

describe('staticWorld', () => {
	it('lists what never moves', () => {
		const w = staticWorld(SIM.state);
		expect(w.stations.map((s) => s.kind)).toContain('pick');
		expect(w.stations.map((s) => s.kind)).toContain('pack');
		expect(w.pods.length).toBe(rows(SIM.state.world.pod).length);
		expect(w.chargers.length).toBe(rows(SIM.state.world.charger).length);
	});

	it('needs a floor', () => {
		expect(() => staticWorld(createSim().state)).toThrow(/no floor/);
	});
});

describe('orders', () => {
	it('summarises an order as a table row', () => {
		const order = rows(SIM.state.world.order).find((o) => o.status === 'shipped' || o.status === 'packing');
		if (!order) throw new Error('no order got that far');
		const view = orderView(order);
		expect(view.lines).toBe(order.lines.length);
		expect(view.units).toBe(order.lines.reduce((s, l) => s + l.qty, 0));
		expect(view.picked).toBe(view.units);
	});

	it('finds the orders events touch, once each, in id order', () => {
		const ids = touchedOrders(SIM.events.since(0));
		expect(ids).toEqual([...new Set(ids)].sort((a, b) => a - b));
		expect(ids.length).toBe(rows(SIM.state.world.order).length);
		expect(touchedOrders([])).toEqual([]);
	});
});

describe('fullDiffOrders', () => {
	/** A state holding `open` orders not yet shipped and `shipped` shipped ones, in the order given. */
	function withOrders(plan: ('open' | 'shipped')[]) {
		const state = structuredClone(createSim({ seed: 1 }).state);
		const template = rows(SIM.state.world.order)[0] as Order;
		for (const kind of plan) insert(state.world.order, { ...template, status: kind === 'open' ? 'picking' : 'shipped' });
		return state;
	}

	it('keeps every open order, and the newest shipped ones that fit', () => {
		const busy = withOrders([...Array<'open'>(60).fill('open'), ...Array<'shipped'>(10).fill('shipped')]);
		expect(fullDiffOrders(busy, 50)).toEqual(
			rows(busy.world.order)
				.filter((o) => o.status !== 'shipped')
				.map((o) => o.id)
		);
		const quiet = withOrders([...Array<'shipped'>(60).fill('shipped'), ...Array<'open'>(10).fill('open')]);
		const ids = fullDiffOrders(quiet, 50);
		expect(ids).toHaveLength(50);
		// The 40 newest shipped (ids 21–60), then the 10 open ones.
		expect(ids[0]).toBe(21);
		expect(ids.filter((id) => get(quiet.world.order, id)?.status !== 'shipped')).toHaveLength(10);
	});
});

describe('stationViews', () => {
	it('counts open orders per pick station', () => {
		const views = stationViews(SIM.state);
		const open = rows(SIM.state.world.order).filter((o) => o.status === 'allocated' || o.status === 'picking').length;
		expect(views.filter((v) => v.kind === 'pick').reduce((s, v) => s + v.openOrders, 0)).toBe(open);
		for (const v of views) expect(v.queued).toBeGreaterThanOrEqual(0);
	});
});

describe('pack stations', () => {
	it('count and link the totes they are packing or holding for the carrier', () => {
		const sim = createSim({ seed: 3, layout: presetLayout('small'), settings: { robots: 8, ordersPerHour: 1200 } });
		const packed = () => rows(sim.state.world.tote).find((t) => t.status === 'packed' && t.stationId !== null);
		for (let i = 0; i < 400 && !packed(); i++) sim.step(100);
		const tote = packed();
		if (!tote) throw new Error('no tote was packed');
		const totes = rows(sim.state.world.tote).filter(
			(t) => t.stationId === tote.stationId && (t.status === 'packing' || t.status === 'packed')
		);
		const station = stationViews(sim.state).find((s) => s.id === tote.stationId);
		expect(station?.kind).toBe('pack');
		expect(station?.openOrders).toBe(totes.length);
		const view = entityView(sim.state, { kind: 'station', id: tote.stationId as number });
		expect(view?.entity === 'station' && view.orders).toEqual(totes.map((t) => t.orderId).sort((a, b) => (a as number) - (b as number)));
	});

	it('count and link the totes at the problem-solve desk', () => {
		const sim = createSim({ seed: 3, layout: presetLayout('small'), settings: { robots: 8, ordersPerHour: 1200, mislabelRate: 0.2 } });
		const atDesk = () => rows(sim.state.world.tote).filter((t) => t.status === 'atDesk' || t.status === 'solving' || t.status === 'held');
		for (let i = 0; i < 400 && atDesk().length === 0; i++) sim.step(100);
		const totes = atDesk();
		if (totes.length === 0) throw new Error('no tote reached the desk');
		const desk = rows(sim.state.world.station).find((s) => s.kind === 'exception');
		expect(totes.every((t) => t.stationId === desk?.id)).toBe(true);
		expect(stationViews(sim.state).find((s) => s.id === desk?.id)?.openOrders).toBe(totes.length);
		const view = entityView(sim.state, { kind: 'station', id: desk?.id as number });
		expect(view?.entity === 'station' && view.orders).toEqual(
			[...new Set(totes.map((t) => t.orderId))].sort((a, b) => (a as number) - (b as number))
		);
	});

	it('count a re-pick tote at the desk, not at the pick station that filled it', () => {
		const sim = createSim({ seed: 3, layout: presetLayout('small'), settings: { robots: 8, ordersPerHour: 1200, mislabelRate: 0.2 } });
		const held = () => new Set(rows(sim.state.world.tote).flatMap((t) => (t.status === 'held' ? [t.orderId] : [])));
		const repick = () => rows(sim.state.world.tote).find((t) => t.status === 'atDesk' && held().has(t.orderId));
		for (let i = 0; i < 3000 && repick() === undefined; i++) sim.step(100);
		const tote = repick();
		if (tote === undefined) throw new Error('no re-pick tote reached the desk');
		const desk = rows(sim.state.world.station).find((s) => s.kind === 'exception');
		expect(tote.stationId).toBe(desk?.id);
		const atDesk = rows(sim.state.world.tote).filter((t) => t.stationId === desk?.id && ['atDesk', 'solving', 'held'].includes(t.status));
		expect(stationViews(sim.state).find((s) => s.id === desk?.id)?.openOrders).toBe(atDesk.length);
	}, 60_000);

	it('list their orders oldest first, whatever the tote order', () => {
		const sim = createSim({ seed: 3, layout: presetLayout('small'), settings: { robots: 8, ordersPerHour: 1200 } });
		const held = (s: number) =>
			rows(sim.state.world.tote).filter((t) => t.stationId === s && (t.status === 'packing' || t.status === 'packed'));
		const station = () => rows(sim.state.world.station).find((s) => s.kind === 'pack' && held(s.id).length >= 2);
		for (let i = 0; i < 600 && !station(); i++) sim.step(100);
		const pack = station();
		if (!pack) throw new Error('no pack station held two totes');
		// An older order released later gets the higher tote ID: make the first tote hold the newer order.
		const [a, b] = held(pack.id) as [Tote, Tote];
		[a.orderId, b.orderId] = [Math.max(a.orderId as number, b.orderId as number), Math.min(a.orderId as number, b.orderId as number)];
		const view = entityView(sim.state, { kind: 'station', id: pack.id });
		const orders = view?.entity === 'station' ? view.orders : [];
		expect(orders).toEqual([...orders].sort((x, y) => x - y));
	});
});

describe('entityView', () => {
	it('views a robot with its task and plan', () => {
		const robot = rows(SIM.state.world.robot).find((r) => r.plan !== null && r.taskId !== null);
		if (!robot) throw new Error('nobody is driving');
		const view = entityView(SIM.state, { kind: 'robot', id: robot.id });
		expect(view).toMatchObject({ entity: 'robot', id: robot.id, goal: robot.plan?.goal, task: { id: robot.taskId } });
		if (view?.entity === 'robot') expect(view.pathCells).toBeGreaterThan(0);
	});

	it('views a pod with its bins and their records', () => {
		const pod = rows(SIM.state.world.pod)[0];
		if (!pod) throw new Error('no pods');
		const view = entityView(SIM.state, { kind: 'pod', id: pod.id });
		if (view?.entity !== 'pod') throw new Error('expected a pod view');
		expect(view.bins.length).toBe(pod.faces.reduce((s, f) => s + f.bins.length, 0));
		const stocked = view.bins.find((b) => b.skuId !== null);
		expect(stocked?.sku).toMatch(/\S/);
		expect(stocked?.recordQty).not.toBeNull();
	});

	it('views an order with the robots and pods serving it', () => {
		const order = rows(SIM.state.world.order).find((o) => o.status === 'allocated' || o.status === 'picking');
		if (!order) throw new Error('no order in progress');
		const view = entityView(SIM.state, { kind: 'order', id: order.id });
		if (view?.entity !== 'order') throw new Error('expected an order view');
		expect(view.lines.map((l) => l.qty)).toEqual(order.lines.map((l) => l.qty));
		const serving = rows(SIM.state.world.task).filter((t) => t.picks.some((p) => p.orderId === order.id && !p.done));
		expect(view.pods).toEqual([...new Set(serving.map((t) => t.podId))].sort((a, b) => (a ?? 0) - (b ?? 0)));
		expect(view.lines.flatMap((l) => l.allocs).every((a) => a.podId > 0)).toBe(true);
	});

	it('views stations and chargers, and nothing for what is gone', () => {
		const station = rows(SIM.state.world.station).find((s) => s.kind === 'pick');
		expect(entityView(SIM.state, { kind: 'station', id: station?.id ?? -1 })).toMatchObject({ entity: 'station', kind: 'pick' });
		const charger = rows(SIM.state.world.charger)[0];
		expect(entityView(SIM.state, { kind: 'charger', id: charger?.id ?? -1 })).toMatchObject({ entity: 'charger' });
		expect(entityView(SIM.state, { kind: 'robot', id: 9999 })).toBeNull();
		expect(entityView(SIM.state, { kind: 'sku', id: 1 })).toBeNull();
	});
});

describe('recentTimeline', () => {
	it('returns the newest events first, up to the limit', () => {
		const ref = { kind: 'robot' as const, id: 1 };
		const all = SIM.events.timeline(ref);
		const recent = recentTimeline(SIM.events, ref, 5);
		expect(recent).toHaveLength(Math.min(5, all.length));
		expect(recent[0]).toBe(all.at(-1));
		expect(recent.map((e) => e.seq)).toEqual([...recent.map((e) => e.seq)].sort((a, b) => b - a));
	});
});

describe('overlays', () => {
	// One robot with a hand-made plan east from (0,0) to (3,0); the views are pure geometry.
	const LAYOUT = presetLayout('small');

	function driving(): Sim {
		const sim = createSim({ seed: 1, layout: LAYOUT, settings: { robots: 1, ordersPerHour: 0 } });
		const robot = rows(sim.state.world.robot)[0];
		if (!robot) throw new Error('no robot');
		robot.plan = {
			from: { x: 0, z: 0 },
			heading: 1,
			start: 0,
			segments: [
				{
					kind: 'run',
					heading: 1,
					cells: [
						{ x: 1, z: 0 },
						{ x: 2, z: 0 },
						{ x: 3, z: 0 }
					],
					times: [0, 10, 20, 30]
				}
			],
			goal: { x: 3, z: 0 },
			end: 30
		};
		return sim;
	}

	it('draws the path still ahead, from where the robot is', () => {
		const sim = driving();
		expect([...pathSegments(sim.state, 0)]).toEqual([0, 0, 1, 0, 1, 0, 2, 0, 2, 0, 3, 0]);
		expect([...pathSegments(sim.state, 15)]).toEqual([1.5, 0, 2, 0, 2, 0, 3, 0]);
		expect(pathSegments(sim.state, 30).length).toBe(0);
	});

	it('counts reservation holds per cell over the horizon', () => {
		const sim = driving();
		const heat = reservationHeat(sim.state, 300);
		const at = (x: number, z: number) => heat[cellIndex(LAYOUT, { x, z })];
		expect([at(0, 0), at(1, 0), at(2, 0), at(3, 0), at(4, 0)]).toEqual([1, 1, 1, 1, 0]);
		// Holds that end before now drop out.
		sim.state.clock.tick = 25;
		const later = reservationHeat(sim.state, 300);
		expect(later[cellIndex(LAYOUT, { x: 0, z: 0 })]).toBe(0);
		expect(later[cellIndex(LAYOUT, { x: 3, z: 0 })]).toBe(1);
	});
});

describe('faults', () => {
	it("lists an entity's open faults and what can be injected, with reasons", () => {
		const sim = createSim({ seed: 1, layout: presetLayout('small'), settings: { robots: 3, ordersPerHour: 0 } });
		sim.enqueue({ type: 'injectFault', fault: 'commsLoss', target: { kind: 'robot', id: 1 } });
		sim.step();
		const robot = faultFields(sim.state, { kind: 'robot', id: 1 });
		expect(robot.faults.map((f) => f.type)).toEqual(['commsLoss']);
		expect(robot.inject.map((o) => o.fault)).toEqual(['robotStall', 'localizationLoss', 'slowRobot', 'batteryFault', 'commsLoss']);
		expect(robot.inject.every((o) => o.problem !== null)).toBe(true);
		const pod = faultFields(sim.state, { kind: 'pod', id: 1 });
		expect(pod.inject.find((o) => o.fault === 'droppedPod')?.problem).toMatch(/not on a robot/);
		expect(pod.inject.find((o) => o.fault === 'inventoryDiscrepancy')?.problem).toBeNull();
		const view = entityView(sim.state, { kind: 'robot', id: 1 });
		expect(view?.entity === 'robot' && view.faults).toHaveLength(1);
	});

	it('views a fault, and a station that is down', () => {
		const sim = createSim({ seed: 1, layout: presetLayout('small'), settings: { robots: 3, ordersPerHour: 0 } });
		sim.enqueue({ type: 'injectFault', fault: 'stationDown', target: { kind: 'station', id: 1 } });
		sim.step();
		const fault = entityView(sim.state, { kind: 'fault', id: 1 });
		expect(fault).toMatchObject({ entity: 'fault', fault: { type: 'stationDown', phase: 'detected', target: { kind: 'station', id: 1 } } });
		expect(entityView(sim.state, { kind: 'station', id: 1 })).toMatchObject({ entity: 'station', down: true });
		expect(entityView(sim.state, { kind: 'station', id: 2 })).toMatchObject({ entity: 'station', down: false });
		expect(entityView(sim.state, { kind: 'fault', id: 9 })).toBeNull();
	});

	it('lists dropped pods where they lie', () => {
		const sim = busy();
		const carrier = rows(sim.state.world.robot).find((r) => r.podId !== null && r.plan !== null && r.plan.end > sim.state.clock.tick + 5);
		if (!carrier) throw new Error('nobody is carrying a pod');
		sim.enqueue({ type: 'injectFault', fault: 'droppedPod', target: { kind: 'pod', id: carrier.podId as number } });
		sim.step();
		const [lying] = droppedPods(sim.state);
		expect(lying?.cell).toEqual(carrier.cell);
	});
});
