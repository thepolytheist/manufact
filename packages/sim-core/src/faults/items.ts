/**
 * Item faults: what goes wrong with the units themselves.
 *
 * - Mispick, wrong quantity and mislabeled item wait on a pick station and spoil its next pick
 *   (stations.ts does the spoiling). Nobody notices until the order's pack scan fails; the fault
 *   then recovers at the problem-solve desk and is resolved when the order ships.
 * - Arm grasp failure makes every grasp of the arm's next pick fail, leaving the tote short. That
 *   is noticed at once, and the station goes down (its work moves elsewhere, as for a station
 *   that is down) until a technician has recalibrated the arm.
 * - Inventory discrepancy: units vanish from a pod's first stocked bin while the system still
 *   counts them. A pick that finds a bin holding fewer units than it booked notices it (or any
 *   other drift, such as a miscount) and starts a cycle count of the pod: after `cycleCountMs`,
 *   every record on the pod is set to what its bin really holds.
 */
import type { SimState } from '../index';
import type { Pod, Station } from '../model';
import { get, rows } from '../store';
import { emit, type SystemContext } from '../systems/context';
import type { FaultHandler } from './handlers';
import { reroute } from './physical';

/** Spoils the next pick at its station; noticed by the pack scan, fixed at the desk. */
const spoilsPick: FaultHandler = {
	detect: () => false,
	recoveryMs: () => null
};

const graspFailure: FaultHandler = {
	problem(_state, target) {
		const station = target as Station;
		return station.picker === 'arm' ? null : `station ${station.id} has no arm`;
	},
	// The station notices when the pick fails (stations.ts).
	detect: () => false,
	onDetected(ctx, f) {
		const station = get(ctx.state.world.station, f.target.id);
		if (station) reroute(ctx, station);
	}
};

/** The bins of `pod` in face and bin order, with their records. */
function podRecords(state: SimState, pod: Pod) {
	return rows(state.world.inventory)
		.filter((r) => r.podId === pod.id)
		.sort((a, b) => a.face - b.face || a.bin - b.bin);
}

const binOf = (pod: Pod, face: number, bin: number) => pod.faces[face]?.bins[bin];

/** Counts every bin on `podId` and sets its record to match. */
export function cycleCount(ctx: SystemContext, podId: number): void {
	const pod = get(ctx.state.world.pod, podId);
	if (!pod) return;
	for (const record of podRecords(ctx.state, pod)) {
		const bin = binOf(pod, record.face, record.bin);
		if (!bin || bin.qty === record.qty) continue;
		const before = record.qty;
		record.qty = bin.qty;
		emit(
			ctx,
			'BinCounted',
			[
				{ kind: 'pod', id: pod.id },
				{ kind: 'sku', id: record.skuId }
			],
			{
				inventoryId: record.id,
				before,
				after: bin.qty
			}
		);
	}
}

const inventoryDiscrepancy: FaultHandler = {
	problem(state, target) {
		const pod = target as Pod;
		// A pallet floor keeps no inventory records, so there is nothing for its count to drift from.
		if (!state.world.inventory) return 'this floor keeps no inventory records';
		const stocked = podRecords(state, pod).some((r) => (binOf(pod, r.face, r.bin)?.qty ?? 0) > 0);
		return stocked ? null : `pod ${pod.id} has no stocked bin`;
	},
	apply(ctx, f) {
		// One raised by the system records drift it has found; it takes nothing away itself.
		if (f.source === 'system') return;
		const pod = get(ctx.state.world.pod, f.target.id) as Pod;
		for (const record of podRecords(ctx.state, pod)) {
			const bin = binOf(pod, record.face, record.bin);
			if (!bin || bin.qty === 0) continue;
			ctx.state.metrics.unitsLost += bin.qty;
			bin.qty = 0;
			return;
		}
	},
	// A short pick notices it (stations.ts).
	detect: () => false,
	recoveryMs: (state) => state.settings.cycleCountMs,
	recover(ctx, f) {
		cycleCount(ctx, f.target.id);
	}
};

export const ITEM_HANDLERS = {
	mispick: spoilsPick,
	wrongQuantity: spoilsPick,
	mislabeledItem: spoilsPick,
	graspFailure,
	inventoryDiscrepancy
} as const satisfies Record<string, FaultHandler>;
