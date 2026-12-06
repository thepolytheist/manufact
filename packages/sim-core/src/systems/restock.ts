/**
 * Placeholder restocking, until inbound arrives in M9. When the system's record of a bin reaches
 * zero, the bin is refilled to full `restockMs` later, as soon as its pod is standing at home.
 *
 * The refill adds what a full bin is missing to both the bin and its record, so a bin whose
 * physical count had drifted from the record keeps the same drift.
 */
import { ticksFor } from '../robots/kinematics';
import { FULL_BIN_QTY } from '../seed';
import { must, rows } from '../store';
import { emit, type SystemContext } from './context';

/** Restocking is checked once a simulated second; scanning every record every tick costs too much on big floors. */
const CHECK_MS = 1000;

export function restock(ctx: SystemContext): void {
	const { world, settings, clock } = ctx.state;
	if (ctx.now % Math.max(1, ticksFor(CHECK_MS, clock.tickMs)) !== 0) return;
	const delay = ticksFor(settings.restockMs, clock.tickMs);
	for (const record of rows(world.inventory)) {
		if (record.qty > 0) {
			record.emptySince = null;
			continue;
		}
		if (record.emptySince === null) record.emptySince = ctx.now;
		if (ctx.now - record.emptySince < delay) continue;
		const pod = must(world.pod, record.podId);
		if (pod.carriedBy !== null) continue;
		const bin = pod.faces[record.face]?.bins[record.bin];
		if (!bin) continue;
		const added = Math.max(0, FULL_BIN_QTY - bin.qty);
		bin.qty += added;
		record.qty += added;
		record.emptySince = null;
		const refs = [
			{ kind: 'pod' as const, id: pod.id },
			{ kind: 'sku' as const, id: record.skuId }
		];
		emit(ctx, 'BinRestocked', refs, { inventoryId: record.id, qty: added });
	}
}
