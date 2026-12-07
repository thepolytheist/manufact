import { type OrderView, presetScenario, type ReadyMessage } from '@manufact/protocol';
import { MAX_SERIES, type MetricSample } from '@manufact/sim-core';
import { describe, expect, it } from 'vitest';
import { type AppState, capOrders, initialState, reduce } from './store';

const order = (id: number, status: OrderView['status']): OrderView => ({
	id,
	status,
	priority: 0,
	lines: 1,
	units: 1,
	picked: 0,
	createdTick: id,
	cutoffTick: null,
	releasedTick: null,
	shippedTick: null,
	stationId: null
});

const COUNTS = { pending: 0, allocated: 0, picking: 0, packing: 0, building: 0, staged: 0, loaded: 0, shipped: 0, exception: 0 };

const diff = (...orders: OrderView[]) => ({
	type: 'diff' as const,
	facility: 'toteG2P' as const,
	tick: 1,
	orders,
	orderCounts: { ...COUNTS, pending: 7 },
	samples: [] as MetricSample[],
	stations: [],
	metrics: {} as never,
	faults: [],
	technicians: [],
	droppedPods: []
});

function apply(state: AppState, ...messages: Parameters<typeof reduce>[1][]): AppState {
	let s = state;
	for (const m of messages) s = { ...s, ...reduce(s, m) };
	return s;
}

describe('reduce', () => {
	it('merges changed orders, and takes the status counts from the worker', () => {
		let s = apply(initialState(), diff(order(1, 'pending'), order(2, 'pending')));
		expect(s.counts.pending).toBe(7);
		s = apply(s, diff(order(1, 'allocated')), diff(order(1, 'picking'), order(3, 'pending')));
		expect(s.orders.size).toBe(3);
		expect(s.orders.get(1)?.status).toBe('picking');
	});

	it('keeps every open order and drops the oldest shipped ones past the cap', () => {
		const orders = new Map<number, OrderView>();
		for (let id = 1; id <= 10; id++) orders.set(id, order(id, id % 2 === 0 ? 'shipped' : 'pending'));
		capOrders(orders, 7);
		expect([...orders.keys()].sort((a, b) => a - b)).toEqual([1, 3, 5, 7, 8, 9, 10]);
		capOrders(orders, 3);
		expect([...orders.keys()].sort((a, b) => a - b)).toEqual([1, 3, 5, 7, 9]);
	});

	it('appends metric samples, keeping at most MAX_SERIES', () => {
		const sample = (minute: number) => ({ minute }) as MetricSample;
		let s = apply(initialState(), { ...diff(), samples: [sample(1), sample(2)] }, { ...diff(), samples: [sample(3)] });
		expect(s.series.map((x) => x.minute)).toEqual([1, 2, 3]);
		s = apply({ ...s, series: Array.from({ length: MAX_SERIES }, (_, i) => sample(i)) }, { ...diff(), samples: [sample(MAX_SERIES)] });
		expect(s.series).toHaveLength(MAX_SERIES);
		expect(s.series[0]?.minute).toBe(1);
	});

	it('keeps the same orders map when nothing changed, so tables do not re-render', () => {
		const s = apply(initialState(), diff(order(1, 'pending')));
		const next = apply(s, diff());
		expect(next.orders).toBe(s.orders);
	});

	it('starts over on ready', () => {
		const s = apply(initialState(), diff(order(1, 'pending')), { type: 'error', message: 'x' });
		const ready = { type: 'ready', scenario: { preset: 'small', seed: 1, settings: {}, speed: 4 } } as unknown as ReadyMessage;
		const next = apply({ ...s, selection: { kind: 'robot', id: 1 } }, ready);
		expect(next.orders.size).toBe(0);
		expect(next.counts.pending).toBe(0);
		expect(next.selection).toBeNull();
		expect(next.errors).toEqual([]);
		expect(next.clock.speed).toBe(4);
	});

	it('stops following a robot when a new floor clears the selection', () => {
		const ready = { type: 'ready', scenario: { preset: 'small', seed: 1, settings: {}, speed: 1 } } as unknown as ReadyMessage;
		expect(apply({ ...initialState(), camera: 'follow', selection: { kind: 'robot', id: 1 } }, ready).camera).toBe('orbit');
		expect(apply({ ...initialState(), camera: 'top' }, ready).camera).toBe('top');
	});

	it('ignores an inspection of something no longer selected', () => {
		const s = { ...initialState(), selection: { kind: 'robot' as const, id: 2 } };
		const stale = { type: 'inspect' as const, ref: { kind: 'robot' as const, id: 1 }, view: null, timeline: [] };
		expect(reduce(s, stale)).toEqual({});
		const fresh = { ...stale, ref: { kind: 'robot' as const, id: 2 } };
		expect(reduce(s, fresh)).toEqual({ inspect: fresh });
	});

	it('keeps the last few errors', () => {
		const ready = { type: 'ready', scenario: { preset: 'small', seed: 1, settings: {}, speed: 1 } } as unknown as ReadyMessage;
		let s = apply(initialState(), ready);
		for (let i = 0; i < 8; i++) s = apply(s, { type: 'error', message: `e${i}` });
		expect(s.errors).toEqual(['e3', 'e4', 'e5', 'e6', 'e7']);
		expect(s.stopped).toBe(false);
	});

	it('marks the run stopped on a fatal error, until the next load', () => {
		const s = apply(initialState(), { type: 'error', message: 'boom', fatal: true });
		expect(s.stopped).toBe(true);
		expect(s.clock.paused).toBe(true);
		const ready = { type: 'ready', scenario: { preset: 'small', seed: 1, settings: {}, speed: 1 } } as unknown as ReadyMessage;
		expect(apply(s, ready).stopped).toBe(false);
	});

	it('counts any error before the first ready as a failed start, but not one after it', () => {
		const refused = { type: 'error' as const, message: "can't load the scenario: broken floor" };
		expect(apply(initialState(), refused).stopped).toBe(true);
		const ready = { type: 'ready', scenario: { preset: 'small', seed: 1, settings: {}, speed: 1 } } as unknown as ReadyMessage;
		expect(apply(initialState(), ready, refused).stopped).toBe(false);
	});

	it('clears the overlay when both are off', () => {
		expect(reduce(initialState(), { type: 'overlay', paths: null, heat: null, horizonTicks: 300 })).toEqual({ overlay: null });
	});
});

describe('scenario messages', () => {
	it('keep the scenario the run is on now, starting from the one loaded', () => {
		const loaded = presetScenario('small');
		let s = { ...initialState(), ...reduce(initialState(), { type: 'ready', scenario: loaded } as unknown as ReadyMessage) };
		expect(s.scenario).toBe(loaded);
		const changed = { ...loaded, settings: { ordersPerHour: 90 } };
		s = { ...s, ...reduce(s, { type: 'scenario', scenario: changed }) };
		expect(s.scenario).toBe(changed);
	});
});
