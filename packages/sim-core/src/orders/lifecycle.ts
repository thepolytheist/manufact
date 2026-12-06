/**
 * Order lifecycle helpers shared by the WMS, the pick stations and packing:
 *
 *   pending → allocated → picking → packing → shipped, or → exception from packing.
 *
 * Every status change is evented. An order turns `picking` when a station starts its first pick,
 * and `packing` once its last pick is made. A pick moves units out of a bin and into the tote.
 */
import type { EntityRef, Order, OrderStatus, Pick, Task, Tote } from '../model';
import { ticksFor } from '../robots/kinematics';
import { must } from '../store';
import { emit, type SystemContext } from '../systems/context';

export const orderRef = (o: Order): EntityRef => ({ kind: 'order', id: o.id });
export const toteRef = (t: Tote): EntityRef => ({ kind: 'tote', id: t.id });

/** Moves an order to `to` and emits `OrderStatusChanged`. `refs` follow the order in the event. */
export function setStatus(ctx: SystemContext, order: Order, to: OrderStatus, refs: EntityRef[] = []): void {
	const from = order.status;
	if (from === to) return;
	order.status = to;
	emit(ctx, 'OrderStatusChanged', [orderRef(order), ...refs], { from, to });
}

/** True once the system has recorded every unit of every line as picked. */
export const fullyPicked = (order: Order): boolean => order.lines.every((l) => l.picked >= l.qty);

/**
 * Makes one pick of a pod trip at its station. `taken` is what physically went into the tote,
 * which a miscount or failed grasp can make differ from the booked `pick.qty`; the system records
 * the booked units, as a real WMS records what the picker confirms.
 */
export function applyPick(ctx: SystemContext, task: Task, pick: Pick, taken: number): void {
	const { world, settings, clock } = ctx.state;
	const record = must(world.inventory, pick.inventoryId);
	const pod = must(world.pod, record.podId);
	const bin = pod.faces[record.face]?.bins[record.bin];
	if (!bin) throw new Error(`inventory ${record.id} points at a missing bin`);
	const order = must(world.order, pick.orderId);
	const tote = must(world.tote, order.toteId as number);
	const sku = must(world.sku, record.skuId);

	const units = Math.min(taken, bin.qty);
	bin.qty -= units;
	record.qty -= pick.qty;
	record.reserved -= pick.qty;
	(order.lines[pick.line] as Order['lines'][number]).picked += pick.qty;
	if (units > 0) {
		const same = tote.items.find((i) => i.skuId === sku.id && i.label === sku.label);
		if (same) same.qty += units;
		else tote.items.push({ skuId: sku.id, qty: units, label: sku.label });
	}
	pick.done = true;
	const station: EntityRef = { kind: 'station', id: task.stationId as number };
	emit(ctx, 'ItemPicked', [orderRef(order), toteRef(tote), { kind: 'pod', id: pod.id }, station], { skuId: sku.id, qty: units });

	if (fullyPicked(order)) {
		tote.status = 'conveyor';
		tote.dueTick = ctx.now + ticksFor(settings.conveyorMs, clock.tickMs);
		setStatus(ctx, order, 'packing', [toteRef(tote)]);
	}
}
