/**
 * Order lifecycle helpers shared by the WMS, the pick stations and packing:
 *
 *   pending → allocated → picking → packing → shipped
 *                                      ↓            ↑
 *                                  exception → pending (re-pick), or → packing
 *
 * Every status change is evented. An order turns `picking` when a station starts its first pick,
 * and `packing` once its last pick is made. A pick moves units out of a bin and into the tote. A
 * failed pack scan sends the order to `exception` and its tote to the problem-solve desk, which
 * either sends the tote back to packing or holds it and sends the order back for a re-pick of
 * what is missing (see systems/packing.ts).
 */
import type { EntityRef, Order, OrderStatus, Pick, Task, Tote } from '../model';
import { ticksFor } from '../robots/kinematics';
import { must, rows } from '../store';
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

/** A pick gone wrong: units from the wrong bin, or an item whose label doesn't match its SKU. */
export type SpoiledPick = 'mispick' | 'mislabeledItem' | 'wrongQuantity';

/**
 * Makes one pick of a pod trip at its station. `taken` is what physically went into the tote,
 * which a miscount or failed grasp can make differ from the booked `pick.qty`; the system records
 * the booked units, as a real WMS records what the picker confirms. A `spoiled` pick takes the
 * units from another stocked bin on the pod (a mispick), or labels them wrongly.
 *
 * Returns `short` when the booked bin held fewer units than the pick booked: the records are
 * wrong, and a cycle count should follow.
 */
export function applyPick(
	ctx: SystemContext,
	task: Task,
	pick: Pick,
	taken: number,
	spoiled: SpoiledPick | null = null
): { short: boolean } {
	const { world, settings, clock } = ctx.state;
	const record = must(world.inventory, pick.inventoryId);
	const pod = must(world.pod, record.podId);
	const bin = pod.faces[record.face]?.bins[record.bin];
	if (!bin) throw new Error(`inventory ${record.id} points at a missing bin`);
	const order = must(world.order, pick.orderId);
	const tote = must(world.tote, order.toteId as number);
	let sku = must(world.sku, record.skuId);
	const short = bin.qty < pick.qty;

	// Where the units physically come from: the booked bin, or for a mispick the first other stocked bin.
	let from = bin;
	if (spoiled === 'mispick') {
		const other = rows(world.inventory).find((r) => {
			const b = pod.faces[r.face]?.bins[r.bin];
			return r.podId === pod.id && r.skuId !== record.skuId && b !== undefined && b.qty > 0;
		});
		const otherBin = other && pod.faces[other.face]?.bins[other.bin];
		if (other && otherBin) {
			from = otherBin;
			sku = must(world.sku, other.skuId);
		} else {
			// Nothing else on the pod to grab: one unit too many instead.
			taken += 1;
		}
	}
	const label = spoiled === 'mislabeledItem' ? `${sku.code}-MISLABEL` : sku.label;
	let units = Math.min(taken, from.qty);
	// One too many with no spare unit to take: one too few instead, so the spoiled pick still shows.
	if ((spoiled === 'wrongQuantity' || (spoiled === 'mispick' && from === bin)) && units === pick.qty && pick.qty > 0) units -= 1;
	from.qty -= units;
	record.qty = Math.max(0, record.qty - pick.qty);
	record.reserved -= pick.qty;
	(order.lines[pick.line] as Order['lines'][number]).picked += pick.qty;
	if (units > 0) {
		const same = tote.items.find((i) => i.skuId === sku.id && i.label === label);
		if (same) same.qty += units;
		else tote.items.push({ skuId: sku.id, qty: units, label });
	}
	pick.done = true;
	const station: EntityRef = { kind: 'station', id: task.stationId as number };
	emit(ctx, 'ItemPicked', [orderRef(order), toteRef(tote), { kind: 'pod', id: pod.id }, station], { skuId: sku.id, qty: units });

	if (fullyPicked(order)) {
		// A re-pick goes to the problem-solve desk, where the order's held tote waits for it.
		const held = rows(world.tote).some((t) => t.orderId === order.id && t.status === 'held');
		tote.status = held ? 'toDesk' : 'conveyor';
		if (held) tote.stationId = rows(world.station).find((s) => s.kind === 'exception')?.id ?? null;
		tote.dueTick = ctx.now + ticksFor(settings.conveyorMs, clock.tickMs);
		setStatus(ctx, order, 'packing', [toteRef(tote)]);
	}
	return { short };
}
