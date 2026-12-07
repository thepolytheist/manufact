/** The orders table's pure parts: filtering by status and the virtual scroll window. */
import type { OrderView } from '@manufact/protocol';
import type { OrderStatus } from '@manufact/sim-core';

/** Orders whose status is in `statuses` (all of them when it is empty), newest first. */
export function filterOrders(orders: ReadonlyMap<number, OrderView>, statuses: ReadonlySet<OrderStatus>): OrderView[] {
	const out: OrderView[] = [];
	for (const order of orders.values()) if (statuses.size === 0 || statuses.has(order.status)) out.push(order);
	return out.sort((a, b) => b.id - a.id);
}

/**
 * The chosen statuses this floor's orders can have. A chip chosen on another kind of floor (picking,
 * after loading a pallet floor) has no button here to clear it, so it must not filter.
 */
export function activeStatuses(chosen: ReadonlySet<OrderStatus>, offered: readonly OrderStatus[]): ReadonlySet<OrderStatus> {
	return new Set(offered.filter((s) => chosen.has(s)));
}

export interface RowWindow {
	/** First and one-past-last row to render. */
	start: number;
	end: number;
	/** Height of everything, and the offset of the first rendered row, in px. */
	totalHeight: number;
	offsetTop: number;
}

/** Which rows of a fixed-height list to render for a scroll position, with `overscan` rows either side. */
export function rowWindow(scrollTop: number, viewport: number, rowHeight: number, total: number, overscan = 8): RowWindow {
	const first = Math.floor(Math.max(0, scrollTop) / rowHeight);
	const start = Math.max(0, Math.min(first, total) - overscan);
	const end = Math.min(total, first + Math.ceil(Math.max(0, viewport) / rowHeight) + 1 + overscan);
	return { start, end: Math.max(start, end), totalHeight: total * rowHeight, offsetTop: start * rowHeight };
}
