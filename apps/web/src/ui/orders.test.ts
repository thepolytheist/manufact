import type { OrderView } from '@manufact/protocol';
import type { OrderStatus } from '@manufact/sim-core';
import { describe, expect, it } from 'vitest';
import { activeStatuses, filterOrders, rowWindow } from './orders';

const STATUSES: OrderStatus[] = ['pending', 'allocated', 'picking', 'packing', 'shipped', 'exception'];

function orders(n: number): Map<number, OrderView> {
	const map = new Map<number, OrderView>();
	for (let id = 1; id <= n; id++) {
		map.set(id, {
			id,
			status: STATUSES[id % STATUSES.length] as OrderStatus,
			priority: id % 10 === 0 ? 1 : 0,
			lines: 1,
			units: 1,
			picked: 0,
			createdTick: id,
			cutoffTick: null,
			releasedTick: null,
			shippedTick: null,
			stationId: null
		});
	}
	return map;
}

describe('filterOrders', () => {
	const many = orders(10_000);

	it('returns every order, newest first, with no filter', () => {
		const all = filterOrders(many, new Set());
		expect(all).toHaveLength(10_000);
		expect(all[0]?.id).toBe(10_000);
		expect(all.at(-1)?.id).toBe(1);
	});

	it('keeps only the chosen statuses across thousands of orders', () => {
		const shipped = filterOrders(many, new Set(['shipped']));
		// Statuses cycle through ids, so shipped (index 4) is every sixth order from id 4.
		expect(shipped.length).toBe(Math.floor((10_000 - 4) / 6) + 1);
		expect(shipped.every((o) => o.status === 'shipped')).toBe(true);
		const two = filterOrders(many, new Set<OrderStatus>(['pending', 'exception']));
		expect(two.length).toBe([...many.values()].filter((o) => o.status === 'pending' || o.status === 'exception').length);
	});

	it('is quick enough to run on every diff', () => {
		const start = performance.now();
		for (let i = 0; i < 10; i++) filterOrders(many, new Set(['picking']));
		expect((performance.now() - start) / 10).toBeLessThan(25);
	});
});

describe('rowWindow', () => {
	it('renders the visible rows plus overscan', () => {
		expect(rowWindow(0, 300, 30, 10_000, 5)).toEqual({ start: 0, end: 16, totalHeight: 300_000, offsetTop: 0 });
		const mid = rowWindow(150_000, 300, 30, 10_000, 5);
		expect(mid.start).toBe(4995);
		expect(mid.end).toBe(5016);
		expect(mid.offsetTop).toBe(4995 * 30);
	});

	it('stops at the ends', () => {
		const end = rowWindow(299_700, 300, 30, 10_000, 5);
		expect(end.end).toBe(10_000);
		expect(rowWindow(0, 300, 30, 3, 5)).toMatchObject({ start: 0, end: 3 });
		expect(rowWindow(900, 300, 30, 0, 5)).toMatchObject({ start: 0, end: 0, totalHeight: 0 });
		expect(rowWindow(1e9, 300, 30, 10, 5)).toMatchObject({ end: 10 });
		expect(rowWindow(-50, 300, 30, 10, 0)).toMatchObject({ start: 0 });
	});
});

describe('activeStatuses', () => {
	it('drops a chosen status the floor has no chip for, so it filters nothing', () => {
		const pallet: OrderStatus[] = ['pending', 'allocated', 'building', 'staged', 'loaded', 'shipped', 'exception'];
		const active = activeStatuses(new Set<OrderStatus>(['picking']), pallet);
		expect(active.size).toBe(0);
		expect(filterOrders(orders(12), active)).toHaveLength(12);
		expect([...activeStatuses(new Set<OrderStatus>(['picking', 'shipped']), pallet)]).toEqual(['shipped']);
	});
});
