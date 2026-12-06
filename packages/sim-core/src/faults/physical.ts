/**
 * Physical faults: a pod dropped on the floor, and a pick station out of service.
 *
 * Dropped pod: a pod falls off the robot driving it and lies on the cell the robot was crossing.
 * The cell is walled off for planning from the moment every plan already crossing it has ended,
 * so robots already on their way through finish safely and nobody plans into it afterwards. The
 * trip goes back to the pool but nobody is sent for the pod until a technician has carried it
 * home. A pod can only drop while it is being driven somewhere, never onto a cell a robot is
 * resting on or about to rest on.
 *
 * Station down: the station's open orders, their totes and every pod trip bound for it move to
 * the working pick station with the fewest open orders. A robot already being served there drives
 * on to the new station; a pick in progress is abandoned, not applied. With no other station
 * working, orders and trips wait until the repair.
 */
import type { Cell } from '@manufact/layouts';
import type { SimState } from '../index';
import type { Fault, Pod, Station, World } from '../model';
import { orderRef } from '../orders/lifecycle';
import { get, rows } from '../store';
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
		const pod = get(ctx.state.world.pod, f.target.id);
		if (pod && pod.carriedBy === null) pod.cell = { ...pod.home };
	}
};

/** Moves `station`'s orders and pod trips to the working pick station with the fewest open orders. */
export function reroute(ctx: SystemContext, station: Station): void {
	const { world } = ctx.state;
	const others = rows(world.station).filter((s) => s.kind === 'pick' && s.id !== station.id && !stationDown(world, s));
	if (others.length === 0) return;
	const isOpen = (status: string) => status === 'allocated' || status === 'picking';
	const load = (s: Station) => rows(world.order).filter((o) => o.stationId === s.id && isOpen(o.status)).length;
	const to = others.reduce((best, s) => (load(s) < load(best) ? s : best));
	const refs = [
		{ kind: 'station' as const, id: station.id },
		{ kind: 'station' as const, id: to.id }
	];
	for (const order of rows(world.order)) {
		if (order.stationId !== station.id || !isOpen(order.status)) continue;
		order.stationId = to.id;
		const tote = order.toteId === null ? undefined : get(world.tote, order.toteId);
		if (tote) tote.stationId = to.id;
		emit(ctx, 'OrderRerouted', [orderRef(order), ...refs], { from: station.id, to: to.id });
	}
	for (const task of rows(world.task)) {
		if (task.kind !== 'fetchPod' || task.stationId !== station.id) continue;
		task.stationId = to.id;
		if (task.phase === 'atStation') {
			// Being served at the down station: drop the pick in hand and drive on.
			task.phase = 'toStation';
			task.pickDue = null;
			const robot = task.robotId === null ? undefined : get(world.robot, task.robotId);
			if (robot && robot.state !== 'faulted') robot.state = 'idle';
		}
		const robot = task.robotId === null ? [] : [{ kind: 'robot' as const, id: task.robotId }];
		emit(ctx, 'TaskRerouted', [taskRef(task), ...robot, ...refs], { from: station.id, to: to.id });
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
	stationDown: downStation
} as const satisfies Record<string, FaultHandler>;
