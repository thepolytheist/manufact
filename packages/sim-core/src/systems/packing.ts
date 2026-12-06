/**
 * After picking: the conveyor, pack verification and shipping.
 *
 * A fully picked order's tote rides the conveyor for `conveyorMs`, then queues for packing. Each
 * pack station packs one tote at a time, first come first served, taking about `packScanMs`.
 * The scan compares what is in the tote, by SKU, quantity and label, with the order's lines:
 * a match is packed and waits for the next carrier; a mismatch sends the order to `exception`, and
 * the faults that spoiled its picks are noticed. Every `shipIntervalMs` a carrier leaves with every
 * packed order; the item faults of an order that ships are resolved. Draws come from the
 * 'packing' stream.
 *
 * The problem-solve desk takes failed totes off the conveyor one at a time, for `problemSolveMs`
 * each. It writes off what doesn't belong (a wrong label, a SKU the order doesn't have, surplus
 * units) and records each line as picked up to the good units left. A tote with nothing missing
 * goes back to packing. Otherwise the tote is held at the desk and the order goes back to
 * `pending` with priority, for a re-pick of what is missing only; the re-pick's tote rides to the
 * desk, which merges it into the held tote and sends that to packing to be scanned again.
 */
import { detectFault, orderFaults, resolveFault, startRecovery } from '../faults';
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
	// At the desk, dueTick records when the tote arrived, so it is worked first come first served.
	for (const tote of totes) if (tote.status === 'toDesk' && (tote.dueTick as number) <= ctx.now) tote.status = 'atDesk';
	for (const tote of totes) if (tote.status === 'solving' && (tote.dueTick as number) <= ctx.now) finishDesk(ctx, tote);
	startScans(ctx);
	startDesk(ctx);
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
	for (const f of orderFaults(ctx.state, order.id)) detectFault(ctx, f);
	// To the problem-solve desk.
	const { settings, clock } = ctx.state;
	tote.status = 'toDesk';
	tote.stationId = rows(world.station).find((s) => s.kind === 'exception')?.id ?? null;
	tote.dueTick = ctx.now + ticksFor(settings.conveyorMs, clock.tickMs);
}

function startDesk(ctx: SystemContext): void {
	const { world, settings, clock } = ctx.state;
	const totes = rows(world.tote);
	if (totes.some((t) => t.status === 'solving')) return;
	const next = totes.filter((t) => t.status === 'atDesk').sort((a, b) => (a.dueTick as number) - (b.dueTick as number) || a.id - b.id)[0];
	if (!next) return;
	next.status = 'solving';
	next.dueTick = ctx.now + Math.max(1, ticksFor(settings.problemSolveMs, clock.tickMs));
	// The desk's work is the recovery of whatever spoiled the order; it ends when the order ships.
	for (const f of orderFaults(ctx.state, next.orderId as number)) if (f.phase === 'detected') startRecovery(ctx, f, null);
}

function finishDesk(ctx: SystemContext, tote: Tote): void {
	const { world } = ctx.state;
	const order = must(world.order, tote.orderId as number);
	const desk = tote.stationId === null ? [] : [{ kind: 'station' as const, id: tote.stationId }];
	const held = rows(world.tote).find((t) => t.orderId === order.id && t.status === 'held' && t.id !== tote.id);
	if (held) {
		// A re-pick: its units join the held tote, which goes back to packing.
		let units = 0;
		for (const item of tote.items) {
			units += item.qty;
			const same = held.items.find((i) => i.skuId === item.skuId && i.label === item.label);
			if (same) same.qty += item.qty;
			else held.items.push({ ...item });
		}
		remove(world.tote, tote.id);
		toPacking(ctx, held);
		order.toteId = held.id;
		emit(ctx, 'ToteMerged', [orderRef(order), toteRef(held), ...desk], { units });
		return;
	}

	// Keep the correctly labelled units of the order's SKUs, up to each line's quantity; write off the rest.
	const good = new Map<number, number>();
	let writtenOff = 0;
	for (const item of tote.items) {
		const wanted = order.lines.some((l) => l.skuId === item.skuId);
		if (wanted && item.label === must(world.sku, item.skuId).code) good.set(item.skuId, (good.get(item.skuId) ?? 0) + item.qty);
		else writtenOff += item.qty;
	}
	tote.items = [];
	let missing = 0;
	for (const line of order.lines) {
		const have = good.get(line.skuId) ?? 0;
		const keep = Math.min(have, line.qty);
		writtenOff += have - keep;
		line.picked = keep;
		missing += line.qty - keep;
		if (keep > 0) tote.items.push({ skuId: line.skuId, qty: keep, label: must(world.sku, line.skuId).code });
	}
	ctx.state.metrics.unitsWrittenOff += writtenOff;
	emit(ctx, 'ToteSolved', [orderRef(order), toteRef(tote), ...desk], { writtenOff, missing });
	if (missing === 0) {
		toPacking(ctx, tote);
		setStatus(ctx, order, 'packing', [toteRef(tote)]);
		return;
	}
	// Hold the tote here and send the order back, ahead of the queue, for what is missing.
	tote.status = 'held';
	tote.dueTick = null;
	order.toteId = null;
	order.stationId = null;
	order.priority = Math.max(order.priority, 1);
	order.repicks++;
	setStatus(ctx, order, 'pending', [toteRef(tote)]);
}

/** Back into the pack queue, behind the totes already waiting. */
function toPacking(ctx: SystemContext, tote: Tote): void {
	tote.status = 'queued';
	tote.stationId = null;
	tote.dueTick = ctx.now;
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
		ctx.state.metrics.unitsShipped += tote.items.reduce((n, i) => n + i.qty, 0);
		for (const f of orderFaults(ctx.state, order.id)) resolveFault(ctx, f);
		order.toteId = null;
		remove(world.tote, tote.id);
	}
}
