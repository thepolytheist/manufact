import { presetLayout } from '@manufact/layouts';
import { describe, expect, it } from 'vitest';
import { createSim, insert, type Order, rows, type Sim, type SimSettings } from '../index';
import type { FaultType } from '../model';
import { get } from '../store';
import { stationDown } from './physical';

const layout = presetLayout('small');

function addOrder(sim: Sim, lines: { skuId: number; qty: number }[]): Order {
	return insert(sim.state.world.order, {
		status: 'pending',
		priority: 0,
		createdTick: sim.state.clock.tick,
		cutoffTick: null,
		lines: lines.map((l) => ({ ...l, picked: 0, allocs: [] })),
		stationId: null,
		toteId: null,
		releasedTick: null,
		shippedTick: null,
		repicks: 0
	});
}

function quiet(settings: Partial<SimSettings> = {}): Sim {
	return createSim({
		seed: 3,
		layout,
		settings: { ordersPerHour: 0, humanErrorRate: 0, graspFailRate: 0, shipIntervalMs: 120_000, ...settings }
	});
}

function until(s: Sim, done: () => boolean, limit = 60_000): void {
	for (let i = 0; i < limit; i++) {
		if (done()) return;
		s.step();
	}
	throw new Error('condition not reached');
}

/** Every unit on the floor: in bins and totes, shipped, written off or lost. */
function unitsAccounted(s: Sim): number {
	const { world, metrics } = s.state;
	let n = metrics.unitsShipped + metrics.unitsWrittenOff + metrics.unitsLost;
	for (const pod of rows(world.pod)) for (const face of pod.faces) for (const bin of face.bins) n += bin.qty;
	for (const tote of rows(world.tote)) for (const item of tote.items) n += item.qty;
	return n;
}

describe('pick faults and the problem-solve desk', () => {
	it.each<FaultType>(['mislabeledItem', 'mispick', 'wrongQuantity'])('%s: exception, re-pick of what is missing, then ships', (type) => {
		const s = quiet();
		const order = addOrder(s, [
			{ skuId: 1, qty: 2 },
			{ skuId: 2, qty: 1 }
		]);
		until(s, () => order.stationId !== null);
		s.enqueue({ type: 'injectFault', fault: type, target: { kind: 'station', id: order.stationId as number } });
		until(s, () => order.status === 'exception');
		const fault = get(s.state.world.fault, 1);
		expect(fault).toMatchObject({ orderId: order.id, phase: 'detected' });
		expect(s.events.ofType('PackVerified').at(-1)?.ok).toBe(false);

		until(s, () => order.status !== 'exception');
		expect(fault?.phase).toBe('recovering');
		const solved = s.events.ofType('ToteSolved')[0];
		// wrongQuantity one short leaves nothing to write off; every other case has something wrong in the tote.
		if (type !== 'wrongQuantity') expect(solved?.writtenOff).toBeGreaterThan(0);
		if ((solved?.missing ?? 0) > 0) {
			expect(order.status).toBe('pending');
			expect(order).toMatchObject({ repicks: 1, priority: 1 });
			const held = rows(s.state.world.tote).find((t) => t.orderId === order.id && t.status === 'held');
			expect(held).toBeDefined();
		}

		until(s, () => order.status === 'shipped');
		expect(fault?.phase).toBe('resolved');
		expect(fault?.cancelled).toBe(false);
		const scans = s.events.ofType('PackVerified').filter((e) => e.refs.some((r) => r.kind === 'order' && r.id === order.id));
		expect(scans.map((e) => e.ok)).toEqual([false, true]);
		// The re-pick booked only what was missing.
		expect(order.lines.every((l) => l.picked === l.qty)).toBe(true);
	});

	it('a re-pick books only the units each line is missing', () => {
		const s = quiet();
		const order = addOrder(s, [
			{ skuId: 1, qty: 2 },
			{ skuId: 2, qty: 1 },
			{ skuId: 3, qty: 1 }
		]);
		until(s, () => order.stationId !== null);
		s.enqueue({ type: 'injectFault', fault: 'mislabeledItem', target: { kind: 'station', id: order.stationId as number } });
		until(s, () => order.repicks === 1);
		// At the desk: the spoiled line was set back, the others kept.
		const kept = order.lines.map((l) => l.picked);
		const before = order.lines.map((l) => l.allocs.length);
		expect(kept.filter((p, i) => p < (order.lines[i]?.qty as number))).toHaveLength(1);
		until(s, () => order.status === 'allocated');
		order.lines.forEach((line, i) => {
			const fresh = line.allocs.slice(before[i]).reduce((n, a) => n + a.qty, 0);
			expect(fresh).toBe(line.qty - (kept[i] as number));
		});
		until(s, () => order.status === 'shipped');
	});
});

describe('arm grasp failure', () => {
	it('fails every grasp of the next pick, takes the station down, and recovers after recalibration', () => {
		const s = quiet({ pickers: ['arm', 'human'], ordersPerHour: 400 });
		until(s, () => rows(s.state.world.order).some((o) => o.stationId === 1 && o.status === 'allocated'));
		s.enqueue({ type: 'injectFault', fault: 'graspFailure', target: { kind: 'station', id: 1 } });
		until(s, () => get(s.state.world.fault, 1)?.phase === 'detected');
		const fails = s.events.ofType('GraspFailed').filter((e) => e.refs.some((r) => r.kind === 'station' && r.id === 1));
		expect(fails).toHaveLength(s.state.settings.maxGraspRetries + 1);
		const station = get(s.state.world.station, 1);
		expect(station && stationDown(s.state.world, station)).toBe(true);
		const picked = s.events.ofType('ItemPicked').filter((e) => e.refs.some((r) => r.kind === 'station' && r.id === 1)).length;
		until(s, () => get(s.state.world.fault, 1)?.phase === 'resolved');
		expect(s.events.ofType('ItemPicked').filter((e) => e.refs.some((r) => r.kind === 'station' && r.id === 1))).toHaveLength(picked);
		expect(station && stationDown(s.state.world, station)).toBe(false);
		until(s, () => s.events.ofType('ItemPicked').filter((e) => e.refs.some((r) => r.kind === 'station' && r.id === 1)).length > picked);
	});

	it('is refused at a human station', () => {
		const s = quiet({ pickers: ['arm', 'human'] });
		s.enqueue({ type: 'injectFault', fault: 'graspFailure', target: { kind: 'station', id: 2 } });
		expect(() => s.step()).toThrow(/no arm/);
	});
});

describe('inventory discrepancy', () => {
	it('is found by a short pick, and a cycle count sets the records to the bins', () => {
		const s = quiet();
		const pod = get(s.state.world.pod, 4);
		if (!pod) throw new Error('no pod 4');
		const records = rows(s.state.world.inventory)
			.filter((r) => r.podId === pod.id)
			.sort((a, b) => a.face - b.face || a.bin - b.bin);
		const first = records.find((r) => (pod.faces[r.face]?.bins[r.bin]?.qty ?? 0) > 0);
		if (!first) throw new Error('pod 4 is empty');
		// Only this bin stocks the SKU, so the order must be picked from it.
		for (const r of rows(s.state.world.inventory)) if (r.skuId === first.skuId && r.id !== first.id) r.qty = 0;
		s.enqueue({ type: 'injectFault', fault: 'inventoryDiscrepancy', target: { kind: 'pod', id: pod.id } });
		s.step();
		expect(pod.faces[first.face]?.bins[first.bin]?.qty).toBe(0);
		expect(first.qty).toBeGreaterThan(0);
		expect(get(s.state.world.fault, 1)?.phase).toBe('active');

		addOrder(s, [{ skuId: first.skuId, qty: 1 }]);
		until(s, () => get(s.state.world.fault, 1)?.phase === 'detected' || get(s.state.world.fault, 1)?.phase === 'recovering');
		until(s, () => get(s.state.world.fault, 1)?.phase === 'resolved');
		expect(s.events.ofType('BinCounted').some((e) => e.inventoryId === first.id && e.after === 0)).toBe(true);
		for (const r of records) expect(r.qty).toBe(pod.faces[r.face]?.bins[r.bin]?.qty);
	});

	it('is refused on a pod with nothing on it', () => {
		const s = quiet();
		const pod = get(s.state.world.pod, 1);
		for (const face of pod?.faces ?? []) for (const bin of face.bins) bin.qty = 0;
		s.enqueue({ type: 'injectFault', fault: 'inventoryDiscrepancy', target: { kind: 'pod', id: 1 } });
		expect(() => s.step()).toThrow(/no stocked bin/);
	});
});

describe('unit conservation', () => {
	it('keeps every unit accounted for with faults and errors on', { timeout: 120_000 }, () => {
		const s = createSim({
			seed: 21,
			layout,
			settings: { mislabelRate: 0.02, humanErrorRate: 0.02, pickers: ['arm', 'human'], ordersPerHour: 300 }
		});
		const initial = unitsAccounted(s);
		const restocked = () => s.events.ofType('BinRestocked').reduce((n, e) => n + e.qty, 0);
		s.step(600);
		s.enqueue({ type: 'injectFault', fault: 'mispick', target: { kind: 'station', id: 1 } });
		s.enqueue({ type: 'injectFault', fault: 'wrongQuantity', target: { kind: 'station', id: 2 } });
		s.enqueue({ type: 'injectFault', fault: 'inventoryDiscrepancy', target: { kind: 'pod', id: 7 } });
		s.enqueue({ type: 'injectFault', fault: 'graspFailure', target: { kind: 'station', id: 1 } });
		for (let i = 0; i < 72; i++) {
			s.step(500);
			expect(unitsAccounted(s)).toBe(initial + restocked());
		}
		expect(s.state.metrics.ordersException).toBeGreaterThan(0);
		expect(s.events.ofType('ToteSolved').length).toBeGreaterThan(0);
		expect(s.state.metrics.unitsShipped).toBeGreaterThan(0);
	});
});
