/**
 * Physical faults: a pod dropped on the floor, and a pick station out of service.
 *
 * Dropped pod: a pod falls off the robot driving it and lies on the cell the robot was crossing.
 * The cell is walled off for planning from the drop: robots whose plans were made before it and
 * already cross the cell finish them, and no plan made afterwards enters it. The
 * trip goes back to the pool but nobody is sent for the pod until a technician has carried it
 * home. A pod can only drop while it is being driven somewhere, never onto a cell a robot is
 * resting on or about to rest on. A pallet's home is where it is going from the moment it is
 * lifted, so a dropped pallet is put back there, and the technician's put-back finishes its move.
 *
 * Station down: the station's open orders and their totes move to the working pick stations with
 * the most free put-wall slots, as far as they have room, and the pod trips bound for it follow
 * them. A robot already being served there drives on to the new station; a pick in progress is
 * abandoned, not applied. Orders with nowhere to go, and their trips, wait for the repair.
 */
import type { Cell } from '@manufact/layouts';
import type { SimState } from '../index';
import type { Fault, Pod, Station, World } from '../model';
import { orderRef } from '../orders/lifecycle';
import { get, remove, rows } from '../store';
import { at, emit, releaseTask, type SystemContext, taskOf, taskRef } from '../systems/context';
import type { FaultHandler } from './handlers';

const isDropped = (world: World, pod: Pod): boolean => {
	const f = pod.faultId === null ? undefined : get(world.fault, pod.faultId);
	return f?.type === 'droppedPod' && f.phase !== 'scheduled' && f.phase !== 'resolved';
};

/** True if `podId` is lying on the floor waiting for a technician. */
export function podDown(world: World, podId: number): boolean {
	const pod = get(world.pod, podId);
	return pod !== undefined && isDropped(world, pod);
}

/** Cells blocked by dropped pods, in pod id order. */
export function blockedCells(state: SimState): Cell[] {
	return rows(state.world.pod)
		.filter((p) => isDropped(state.world, p))
		.map((p) => p.cell);
}

/**
 * True if `station` is out of service: it is down, or its arm failed to grasp and awaits
 * recalibration. An arm whose grasp fault hasn't shown yet still works, so the fault can show.
 */
export function stationDown(world: World, station: Station): boolean {
	const f = station.faultId === null ? undefined : get(world.fault, station.faultId);
	if (!f || f.phase === 'scheduled' || f.phase === 'resolved') return false;
	return f.type === 'stationDown' || f.phase !== 'active';
}

const droppedPod: FaultHandler = {
	problem(state, target) {
		const pod = target as Pod;
		const carrier = pod.carriedBy === null ? undefined : get(state.world.robot, pod.carriedBy);
		if (!carrier) return `pod ${pod.id} is not on a robot`;
		if (carrier.plan === null || at(carrier.plan.goal, carrier.cell)) return `pod ${pod.id} is not being driven anywhere`;
		const resting = rows(state.world.robot).some((r) => r.id !== carrier.id && at(r.plan ? r.plan.goal : r.cell, carrier.cell));
		if (resting) return `a robot is resting where pod ${pod.id} would fall`;
		return null;
	},
	apply(ctx, f) {
		const pod = get(ctx.state.world.pod, f.target.id) as Pod;
		const carrier = get(ctx.state.world.robot, pod.carriedBy as number);
		if (!carrier) return;
		pod.carriedBy = null;
		pod.cell = { ...carrier.cell };
		carrier.podId = null;
		f.cell = { ...carrier.cell };
		// The robot drives on, empty, to where it was going; its trip waits for the pod to be put back.
		const task = taskOf(ctx, carrier);
		if (task) releaseTask(ctx, carrier, task, 'pod dropped');
	},
	detect: () => true,
	recover(ctx, f) {
		const { world } = ctx.state;
		const pod = get(world.pod, f.target.id);
		if (!pod || pod.carriedBy !== null) return;
		pod.cell = { ...pod.home };
		// A pallet is now where its move was taking it; nobody was sent for it while it lay on the floor.
		const move = rows(world.task).find((t) => t.kind === 'movePallet' && t.podId === pod.id && t.robotId === null);
		if (move) {
			remove(world.task, move.id);
			emit(ctx, 'TaskCompleted', [taskRef(move), { kind: 'pod', id: pod.id }], { kind: move.kind, picks: 0 });
		}
	}
};

/**
 * Moves `station`'s open orders, oldest first, to the working pick stations with the most free
 * put-wall slots, as far as they have room; the rest wait for the repair. A pod trip bound for it
 * follows its first moved order. Picks on it for orders going elsewhere, or staying, come off it
 * and are scheduled again, so a pod never visits a station for another station's order.
 */
export function reroute(ctx: SystemContext, station: Station): void {
	const { world, settings } = ctx.state;
	const others = rows(world.station).filter((s) => s.kind === 'pick' && s.id !== station.id && !stationDown(world, s));
	if (others.length === 0) return;
	const isOpen = (status: string) => status === 'allocated' || status === 'picking';
	const open = new Map(others.map((s) => [s.id, 0]));
	for (const o of rows(world.order))
		if (o.stationId !== null && open.has(o.stationId) && isOpen(o.status)) open.set(o.stationId, (open.get(o.stationId) as number) + 1);
	const free = (s: Station) => settings.slotsPerStation - (open.get(s.id) as number);
	const moved = new Map<number, number>();
	for (const order of rows(world.order)) {
		if (order.stationId !== station.id || !isOpen(order.status)) continue;
		const to = others.reduce((best, s) => (free(s) > free(best) ? s : best));
		if (free(to) <= 0) continue;
		open.set(to.id, (open.get(to.id) as number) + 1);
		moved.set(order.id, to.id);
		order.stationId = to.id;
		const tote = order.toteId === null ? undefined : get(world.tote, order.toteId);
		if (tote) tote.stationId = to.id;
		const refs = [
			{ kind: 'station' as const, id: station.id },
			{ kind: 'station' as const, id: to.id }
		];
		emit(ctx, 'OrderRerouted', [orderRef(order), ...refs], { from: station.id, to: to.id });
	}
	for (const task of rows(world.task)) {
		if (task.kind !== 'fetchPod' || task.stationId !== station.id) continue;
		const waiting = task.picks.filter((p) => !p.done);
		const lead = waiting.find((p) => moved.has(p.orderId));
		// None of its orders could move: it waits with them for the repair.
		if (!lead) continue;
		const to = moved.get(lead.orderId) as number;
		for (const pick of waiting) {
			if (moved.get(pick.orderId) === to) continue;
			// Not for the trip's new station: off the trip, to be scheduled again.
			task.picks.splice(task.picks.indexOf(pick), 1);
			const line = get(world.order, pick.orderId)?.lines[pick.line];
			const alloc = line?.allocs.find((a) => a.scheduled && a.inventoryId === pick.inventoryId && a.qty === pick.qty);
			if (alloc) alloc.scheduled = false;
		}
		task.stationId = to;
		if (task.phase === 'atStation') {
			// Being served at the down station: drop the pick in hand and drive on.
			task.phase = 'toStation';
			task.pickDue = null;
			const robot = task.robotId === null ? undefined : get(world.robot, task.robotId);
			if (robot && robot.state !== 'faulted') robot.state = 'idle';
		}
		const robot = task.robotId === null ? [] : [{ kind: 'robot' as const, id: task.robotId }];
		const refs = [
			{ kind: 'station' as const, id: station.id },
			{ kind: 'station' as const, id: to }
		];
		emit(ctx, 'TaskRerouted', [taskRef(task), ...robot, ...refs], { from: station.id, to });
	}
}

const downStation: FaultHandler = {
	apply(ctx, f: Fault) {
		const station = get(ctx.state.world.station, f.target.id);
		if (station) reroute(ctx, station);
	},
	detect: () => true
};

export const PHYSICAL_HANDLERS = {
	droppedPod,
	stationDown: downStation,
	// A jam stops every case at once, so it is noticed at once.
	conveyorJam: { detect: () => true },
	// Found when a palletizer scans the case it spoils (facilities/pallet.ts), not before.
	damagedCase: { detect: () => false }
} as const satisfies Record<string, FaultHandler>;
