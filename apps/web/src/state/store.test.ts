import { type OrderView, presetScenario, type ReadyMessage } from '@manufact/protocol';
import { describe, expect, it } from 'vitest';
import { type AppState, initialState, reduce } from './store';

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

const diff = (...orders: OrderView[]) => ({
	type: 'diff' as const,
	tick: 1,
	orders,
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
	it('merges changed orders and keeps the status counts in step', () => {
		let s = apply(initialState(), diff(order(1, 'pending'), order(2, 'pending')));
		expect(s.counts.pending).toBe(2);
		s = apply(s, diff(order(1, 'allocated')), diff(order(1, 'picking'), order(3, 'pending')));
		expect(s.orders.size).toBe(3);
		expect(s.orders.get(1)?.status).toBe('picking');
		expect(s.counts).toMatchObject({ pending: 2, allocated: 0, picking: 1 });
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
