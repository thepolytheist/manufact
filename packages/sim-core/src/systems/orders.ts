/**
 * Order generator: customer orders arrive as a Poisson process at `ordersPerHour`, approximated
 * by one Bernoulli trial per tick on the 'orders' stream. Each order gets 1 + geometric lines of
 * distinct SKUs drawn by popularity (while any SKU is left), 1 + geometric units per line, and a
 * priority and cutoff: an `expressShare` of orders are express (priority 1, `expressCutoffMs`).
 */
import { stream } from '../index';
import type { OrderLine } from '../model';
import { drawSku, drawSkuExcept, popularity } from '../orders/popularity';
import { oneOrMore } from '../orders/sample';
import type { Rng } from '../rng';
import { ticksFor } from '../robots/kinematics';
import type { SimSettings } from '../settings';
import { insert } from '../store';
import { emit, type SystemContext } from './context';

export function generateOrders(ctx: SystemContext): void {
	const { state } = ctx;
	const { settings, clock } = state;
	const p = Math.min(1, (settings.ordersPerHour * clock.tickMs) / 3_600_000);
	if (p <= 0) return;
	const rng = stream(state, 'orders');
	if (!rng.chance(p)) return;
	const order = drawOrder(rng, settings);
	const cutoffMs = order.express ? settings.expressCutoffMs : settings.cutoffMs;
	const created = insert(state.world.order, {
		status: 'pending',
		priority: order.express ? 1 : 0,
		createdTick: ctx.now,
		cutoffTick: ctx.now + ticksFor(cutoffMs, clock.tickMs),
		lines: order.lines,
		stationId: null,
		toteId: null,
		releasedTick: null,
		shippedTick: null,
		repicks: 0
	});
	emit(ctx, 'OrderCreated', [{ kind: 'order', id: created.id }], { lines: created.lines.length, priority: created.priority });
}

/** Draws one order's lines and whether it is express. Pure over `rng`, so tests can sample it directly. */
export function drawOrder(rng: Rng, settings: SimSettings): { express: boolean; lines: OrderLine[] } {
	const table = popularity(settings.skus, settings.skuSkew);
	const express = rng.chance(settings.expressShare);
	const count = oneOrMore(rng, settings.meanLinesPerOrder, settings.maxLinesPerOrder);
	const lines: OrderLine[] = [];
	const used = new Set<number>();
	for (let i = 0; i < count; i++) {
		// Lines have distinct SKUs: on a repeat, draw again among the SKUs not yet on the order.
		let sku: number | null = drawSku(table, rng);
		if (used.has(sku)) sku = drawSkuExcept(table, rng, used);
		const qty = oneOrMore(rng, settings.meanUnitsPerLine);
		if (sku === null) continue; // every SKU is already on the order
		used.add(sku);
		lines.push({ skuId: sku, qty, picked: 0, allocs: [] });
	}
	return { express, lines };
}
