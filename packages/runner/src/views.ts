/**
 * What the worker sends the UI, built from the sim state: pose frames, table rows, inspector
 * views and overlays. Pure functions of the state, so they are tested without a worker.
 */
import { cellIndex } from '@manufact/layouts';
import {
	type BinView,
	type EntityView,
	encodeRobots,
	type FaultFields,
	type FaultView,
	type LineView,
	ORDER_STATUSES,
	type OrderView,
	type RobotFrame,
	type StaticWorld,
	type StationView,
	type TaskView,
	type TechnicianView
} from '@manufact/protocol';
import {
	type EntityRef,
	type EventLog,
	type Fault,
	faultProblem,
	faultsFor,
	get,
	type Order,
	type OrderStatus,
	occupancy,
	type Robot,
	robotPose,
	rows,
	type SimEvent,
	type SimState,
	stationDown,
	type Task
} from '@manufact/sim-core';

/** The pod a robot is carrying, or lifting (it takes the pod at the end of the lift). */
function carriedPod(state: SimState, robot: Robot): number | null {
	if (robot.podId !== null) return robot.podId;
	if (robot.state !== 'lifting' || robot.taskId === null) return null;
	return get(state.world.task, robot.taskId)?.podId ?? null;
}

/** Every robot's pose at `tick` (fractional: between the state's tick and the next). */
export function robotFrames(state: SimState, tick: number): Float32Array {
	const frames: RobotFrame[] = rows(state.world.robot).map((robot) => {
		const pose = robotPose(robot, tick, state.clock.tickMs);
		return { id: robot.id, ...pose, state: robot.state, battery: robot.battery, pod: carriedPod(state, robot) };
	});
	return encodeRobots(frames);
}

export function staticWorld(state: SimState): StaticWorld {
	if (!state.layout) throw new Error('the sim has no floor');
	const { world } = state;
	return {
		facility: 'toteG2P',
		layout: state.layout,
		stations: rows(world.station).map(({ id, kind, picker, cell }) => ({ id, kind, picker, cell })),
		chargers: rows(world.charger).map(({ id, cell }) => ({ id, cell })),
		pods: rows(world.pod).map(({ id, home }) => ({ id, home }))
	};
}

export function orderView(order: Order): OrderView {
	let units = 0;
	let picked = 0;
	for (const line of order.lines) {
		units += line.qty;
		picked += line.picked;
	}
	return {
		id: order.id,
		status: order.status,
		priority: order.priority,
		lines: order.lines.length,
		units,
		picked,
		createdTick: order.createdTick,
		cutoffTick: order.cutoffTick,
		releasedTick: order.releasedTick,
		shippedTick: order.shippedTick,
		stationId: order.stationId
	};
}

/** Entities of `kind` named by events: the ones a diff must resend. */
export function touched(events: readonly SimEvent[], kind: EntityRef['kind']): number[] {
	const ids = new Set<number>();
	for (const e of events) for (const ref of e.refs) if (ref.kind === kind) ids.add(ref.id);
	return [...ids].sort((a, b) => a - b);
}

/** Orders named by events: the ones a diff must resend. */
export const touchedOrders = (events: readonly SimEvent[]): number[] => touched(events, 'order');

export function faultView(f: Fault): FaultView {
	return {
		id: f.id,
		type: f.type,
		source: f.source,
		phase: f.phase,
		target: { ...f.target },
		startTick: f.startTick,
		detectedTick: f.detectedTick,
		recoveringTick: f.recoveringTick,
		resolvedTick: f.resolvedTick,
		cancelled: f.cancelled,
		technicianId: f.technicianId,
		orderId: f.orderId,
		cell: f.cell
	};
}

export function technicianViews(state: SimState): TechnicianView[] {
	return rows(state.world.technician).map((t) => ({
		id: t.id,
		from: t.from,
		to: t.to,
		departTick: t.departTick,
		arriveTick: t.arriveTick,
		faultId: t.faultId
	}));
}

/** Pods lying on the floor after a drop, and where. */
export function droppedPods(state: SimState): { id: number; cell: { x: number; z: number } }[] {
	const { world } = state;
	return rows(world.pod).flatMap((pod) => {
		const f = pod.faultId === null ? undefined : get(world.fault, pod.faultId);
		const down = f?.type === 'droppedPod' && f.phase !== 'scheduled' && f.phase !== 'resolved';
		return down ? [{ id: pod.id, cell: { ...pod.cell } }] : [];
	});
}

/** An entity's unresolved faults, and every fault type it can take with the reason it can't take one now. */
export function faultFields(state: SimState, ref: EntityRef): FaultFields {
	const faults = rows(state.world.fault)
		.filter((f) => f.phase !== 'resolved' && f.target.kind === ref.kind && f.target.id === ref.id)
		.map(faultView);
	const inject = faultsFor(ref.kind).map((fault) => ({ fault, problem: faultProblem(state, fault, ref) }));
	return { faults, inject };
}

const sameCell = (a: { x: number; z: number }, b: { x: number; z: number }) => a.x === b.x && a.z === b.z;

/** Robots on a pick station, then in its queue nearest the station first. */
function stationRobots(state: SimState, stationId: number): number[] {
	const station = get(state.world.station, stationId);
	if (station?.kind !== 'pick') return [];
	const robots = rows(state.world.robot);
	const out: number[] = [];
	for (const cell of [station.cell, ...[...station.queue].reverse()]) {
		const r = robots.find((robot) => sameCell(robot.cell, cell));
		if (r) out.push(r.id);
	}
	return out;
}

/** Tote states in which a tote sits at a pack station or at the problem-solve desk, named by its `stationId`. */
const AT_STATION: ReadonlySet<string> = new Set(['packing', 'packed', 'atDesk', 'solving', 'held']);

/**
 * Orders per status over the whole run; all zero without a state. Shipped comes from the running
 * total, so orders the sim has forgotten (`keepShippedOrders`) still count.
 */
export function orderCounts(state: SimState | null): Record<OrderStatus, number> {
	const counts = Object.fromEntries(ORDER_STATUSES.map((s) => [s, 0])) as Record<OrderStatus, number>;
	if (!state) return counts;
	for (const order of rows(state.world.order)) counts[order.status]++;
	counts.shipped = state.metrics.ordersShipped;
	return counts;
}

/**
 * The orders a full diff carries, oldest first: every order not yet shipped, then the newest shipped
 * ones, up to `max` in all when the open ones leave room. The same rule as the page's `capOrders`,
 * so a seek never hides an open order.
 */
export function fullDiffOrders(state: SimState, max: number): number[] {
	const orders = rows(state.world.order);
	const shipped = orders.filter((o) => o.status === 'shipped');
	const room = Math.max(0, max - (orders.length - shipped.length));
	const keep = new Set(shipped.slice(shipped.length - Math.min(room, shipped.length)).map((o) => o.id));
	return orders.flatMap((o) => (o.status !== 'shipped' || keep.has(o.id) ? [o.id] : []));
}

/**
 * Brings counts per status up to date with new events, in place: every order is created
 * `pending` (`OrderCreated`) and every later move emits `OrderStatusChanged`, so this matches
 * `orderCounts` without a pass over the whole order history.
 */
export function tallyOrders(counts: Record<OrderStatus, number>, events: readonly SimEvent[]): void {
	for (const e of events) {
		if (e.type === 'OrderCreated') counts.pending++;
		else if (e.type === 'OrderStatusChanged') {
			counts[e.from]--;
			counts[e.to]++;
		}
	}
}

export function stationViews(state: SimState): StationView[] {
	const { world } = state;
	const open = new Map<number, number>();
	for (const order of rows(world.order)) {
		if (order.stationId !== null && (order.status === 'allocated' || order.status === 'picking'))
			open.set(order.stationId, (open.get(order.stationId) ?? 0) + 1);
	}
	for (const tote of rows(world.tote)) {
		if (AT_STATION.has(tote.status) && tote.stationId !== null) open.set(tote.stationId, (open.get(tote.stationId) ?? 0) + 1);
	}
	const working = new Map<number, number>();
	for (const task of rows(world.task)) {
		if (task.kind === 'fetchPod' && task.phase === 'atStation' && task.stationId !== null && task.podId !== null)
			working.set(task.stationId, task.podId);
	}
	return rows(world.station).map((s) => {
		const robots = stationRobots(state, s.id);
		const present = working.get(s.id) ?? null;
		return {
			id: s.id,
			kind: s.kind,
			picker: s.picker,
			openOrders: open.get(s.id) ?? 0,
			podId: present,
			queued: Math.max(0, robots.length - (present === null ? 0 : 1))
		};
	});
}

function taskView(task: Task): TaskView {
	return {
		id: task.id,
		kind: task.kind,
		phase: task.phase,
		podId: task.podId,
		stationId: task.stationId,
		chargerId: task.chargerId,
		picks: task.picks.length,
		picksDone: task.picks.filter((p) => p.done).length
	};
}

/** The inspector's view of an entity; null if it no longer exists or can't be inspected. */
export function entityView(state: SimState, ref: EntityRef): EntityView | null {
	const { world } = state;
	switch (ref.kind) {
		case 'robot': {
			const r = get(world.robot, ref.id);
			if (!r) return null;
			const task = r.taskId === null ? undefined : get(world.task, r.taskId);
			const now = state.clock.tick;
			let pathCells = 0;
			if (r.plan) for (const seg of r.plan.segments) if (seg.kind === 'run') pathCells += seg.times.slice(1).filter((t) => t > now).length;
			return {
				entity: 'robot',
				id: r.id,
				state: r.state,
				cell: r.cell,
				heading: r.heading,
				battery: r.battery,
				podId: r.podId,
				odometer: r.odometer,
				task: task ? taskView(task) : null,
				goal: r.plan?.goal ?? null,
				arrivesTick: r.plan?.end ?? null,
				pathCells,
				...faultFields(state, ref)
			};
		}
		case 'pod': {
			const pod = get(world.pod, ref.id);
			if (!pod) return null;
			const records = rows(world.inventory).filter((rec) => rec.podId === pod.id);
			const bins: BinView[] = pod.faces.flatMap((face, f) =>
				face.bins.map((bin, b) => {
					const rec = records.find((r) => r.face === f && r.bin === b);
					const sku = bin.skuId === null ? undefined : get(world.sku, bin.skuId);
					return {
						face: f,
						bin: b,
						skuId: bin.skuId,
						sku: sku?.code ?? null,
						qty: bin.qty,
						recordQty: rec?.qty ?? null,
						reserved: rec?.reserved ?? 0
					};
				})
			);
			const task = rows(world.task).find((t) => t.kind === 'fetchPod' && t.podId === pod.id);
			return {
				entity: 'pod',
				id: pod.id,
				home: pod.home,
				cell: pod.cell,
				carriedBy: pod.carriedBy,
				taskId: task?.id ?? null,
				bins,
				...faultFields(state, ref)
			};
		}
		case 'station': {
			const s = get(world.station, ref.id);
			if (!s) return null;
			const view = stationViews(state).find((v) => v.id === s.id) as StationView;
			// A pick station's orders name it; a pack station's or the desk's are the ones whose totes it holds.
			const orders =
				s.kind === 'pack' || s.kind === 'exception'
					? [
							...new Set(
								rows(world.tote).flatMap((t) => (t.stationId === s.id && AT_STATION.has(t.status) && t.orderId !== null ? [t.orderId] : []))
							)
						].sort((a, b) => a - b)
					: rows(world.order)
							.filter((o) => o.stationId === s.id && (o.status === 'allocated' || o.status === 'picking'))
							.map((o) => o.id);
			return {
				entity: 'station',
				id: s.id,
				kind: s.kind,
				picker: s.picker,
				cell: s.cell,
				view,
				orders,
				robots: stationRobots(state, s.id),
				down: stationDown(world, s),
				...faultFields(state, ref)
			};
		}
		case 'order': {
			const o = get(world.order, ref.id);
			if (!o) return null;
			const lines: LineView[] = o.lines.map((line) => ({
				skuId: line.skuId,
				sku: get(world.sku, line.skuId)?.code ?? `#${line.skuId}`,
				qty: line.qty,
				picked: line.picked,
				allocs: line.allocs.map((a) => ({
					inventoryId: a.inventoryId,
					podId: get(world.inventory, a.inventoryId)?.podId ?? -1,
					qty: a.qty,
					scheduled: a.scheduled
				}))
			}));
			const robots = new Set<number>();
			const pods = new Set<number>();
			for (const task of rows(world.task)) {
				if (!task.picks.some((p) => p.orderId === o.id && !p.done)) continue;
				if (task.podId !== null) pods.add(task.podId);
				if (task.robotId !== null) robots.add(task.robotId);
			}
			const byId = (a: number, b: number) => a - b;
			return {
				entity: 'order',
				id: o.id,
				order: orderView(o),
				lines,
				toteId: o.toteId,
				robots: [...robots].sort(byId),
				pods: [...pods].sort(byId)
			};
		}
		case 'charger': {
			const c = get(world.charger, ref.id);
			return c ? { entity: 'charger', id: c.id, cell: c.cell, robotId: c.robotId } : null;
		}
		case 'fault': {
			const f = get(world.fault, ref.id);
			return f ? { entity: 'fault', id: f.id, fault: faultView(f) } : null;
		}
		default:
			return null;
	}
}

/** The entity's last `limit` events, newest first. */
export function recentTimeline(events: EventLog, ref: EntityRef, limit = 100): SimEvent[] {
	return events.timeline(ref, limit).reverse();
}

/**
 * Each robot's remaining planned path, from where it is at `tick` through the cell centres still
 * ahead, as line segments (x1, z1, x2, z2 in cells).
 */
export function pathSegments(state: SimState, tick: number): Float32Array {
	const out: number[] = [];
	for (const robot of rows(state.world.robot)) {
		if (!robot.plan) continue;
		const pose = robotPose(robot, tick, state.clock.tickMs);
		let px = pose.x;
		let pz = pose.z;
		for (const seg of robot.plan.segments) {
			if (seg.kind !== 'run') continue;
			seg.cells.forEach((cell, i) => {
				if ((seg.times[i + 1] as number) <= tick) return;
				out.push(px, pz, cell.x, cell.z);
				px = cell.x;
				pz = cell.z;
			});
		}
	}
	return new Float32Array(out);
}

/**
 * Per cell, how many reservation holds overlap the next `horizon` ticks: one for each stretch a
 * robot's plan holds the cell, and one for each robot resting on it.
 */
export function reservationHeat(state: SimState, horizon: number): Uint16Array {
	const layout = state.layout;
	if (!layout) return new Uint16Array(0);
	const heat = new Uint16Array(layout.width * layout.depth);
	const now = state.clock.tick;
	const end = now + horizon;
	for (const robot of rows(state.world.robot)) {
		const holds = robot.plan ? occupancy(robot.plan) : [{ cell: robot.cell, from: now, to: null }];
		for (const o of holds) {
			if (o.from > end || (o.to !== null && o.to < now)) continue;
			const i = cellIndex(layout, o.cell);
			heat[i] = (heat[i] as number) + 1;
		}
	}
	return heat;
}
