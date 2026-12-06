/**
 * After picking: the conveyor, pack verification and shipping.
 *
 * A fully picked order's tote rides the conveyor for `conveyorMs`, then queues for packing. Each
 * pack station packs one tote at a time, first come first served, taking about `packScanMs`.
 * The scan compares what is in the tote, by SKU, quantity and label, with the order's lines:
 * a match is packed and waits for the next carrier; a mismatch sends the order to `exception`
 * (M5 adds recovery). Every `shipIntervalMs` a carrier leaves with every packed order. Draws
 * come from the 'packing' stream.
 */
import { stream } from '../index';
import type { Order, Tote } from '../model';
import { orderRef, setStatus, toteRef } from '../orders/lifecycle';
import { serviceMs } from '../orders/sample';
import { ticksFor } from '../robots/kinematics';
import { must, remove, rows } from '../store';
import { emit, type SystemContext } from './context';

export function packAndShip(ctx: SystemContext): void {
	const { world } = ctx.state;
	const totes = rows(world.tote);
	// Off the conveyor: dueTick now records when the tote joined the pack queue.
	for (const tote of totes) if (tote.status === 'conveyor' && (tote.dueTick as number) <= ctx.now) tote.status = 'queued';
	for (const tote of totes) if (tote.status === 'packing' && (tote.dueTick as number) <= ctx.now) finishScan(ctx, tote);
	startScans(ctx);
	ship(ctx);
}

function startScans(ctx: SystemContext): void {
	const { world, settings, clock } = ctx.state;
	const busy = new Set(rows(world.tote).flatMap((t) => (t.status === 'packing' ? [t.stationId] : [])));
	const queue = rows(world.tote)
		.filter((t) => t.status === 'queued')
		.sort((a, b) => (a.dueTick as number) - (b.dueTick as number) || a.id - b.id);
	for (const station of rows(world.station)) {
		if (station.kind !== 'pack' || busy.has(station.id)) continue;
		const tote = queue.shift();
		if (!tote) return;
		const ms = serviceMs(stream(ctx.state, 'packing'), settings.packScanMs, settings.serviceSpread);
		tote.status = 'packing';
		tote.stationId = station.id;
		tote.dueTick = ctx.now + Math.max(1, ticksFor(ms, clock.tickMs));
	}
}

function finishScan(ctx: SystemContext, tote: Tote): void {
	const { world } = ctx.state;
	const order = must(world.order, tote.orderId as number);
	const reason = mismatch(ctx, order, tote);
	const station = { kind: 'station' as const, id: tote.stationId as number };
	emit(ctx, 'PackVerified', [orderRef(order), toteRef(tote), station], { ok: reason === null, reason });
	if (reason === null) {
		tote.status = 'packed';
		tote.dueTick = null;
		return;
	}
	setStatus(ctx, order, 'exception', [toteRef(tote)]);
	order.toteId = null;
	remove(world.tote, tote.id);
}

/** Why the tote doesn't match the order, or null if it does. */
function mismatch(ctx: SystemContext, order: Order, tote: Tote): string | null {
	const { world } = ctx.state;
	for (const item of tote.items) {
		if (item.label !== must(world.sku, item.skuId).code) return 'wrong label';
	}
	const inTote = new Map<number, number>();
	for (const item of tote.items) inTote.set(item.skuId, (inTote.get(item.skuId) ?? 0) + item.qty);
	for (const line of order.lines) {
		const got = inTote.get(line.skuId) ?? 0;
		if (got < line.qty) return 'short';
		if (got > line.qty) return 'over';
		inTote.delete(line.skuId);
	}
	return inTote.size > 0 ? 'unexpected item' : null;
}

function ship(ctx: SystemContext): void {
	const { world, settings, clock } = ctx.state;
	const interval = Math.max(1, ticksFor(settings.shipIntervalMs, clock.tickMs));
	if (ctx.now === 0 || ctx.now % interval !== 0) return;
	const dock = rows(world.station).find((s) => s.kind === 'ship');
	for (const tote of rows(world.tote)) {
		if (tote.status !== 'packed') continue;
		const order = must(world.order, tote.orderId as number);
		order.shippedTick = ctx.now;
		const late = order.cutoffTick !== null && ctx.now > order.cutoffTick;
		setStatus(ctx, order, 'shipped', dock ? [{ kind: 'station', id: dock.id }] : []);
		emit(ctx, 'OrderShipped', [orderRef(order), toteRef(tote)], { late });
		order.toteId = null;
		remove(world.tote, tote.id);
	}
}
