/**
 * The warehouse management system. Each tick it:
 *
 * 1. Releases pending orders to pick stations, most urgent first (priority, then cutoff, then
 *    age). An order is released only when a station has a free slot on its put wall and every
 *    line can be covered by stock nobody else has booked; an order that can't be covered waits
 *    while later ones go ahead. Its units are booked (reserved) against inventory records, and it
 *    gets a tote.
 * 2. Schedules pod trips for booked units. A pick rides along on the pod's trip if that trip is
 *    going to the same station and hasn't finished its picks yet, so one pod visit can serve
 *    several orders; otherwise a new trip is created once the pod is free.
 *
 * Choices favour batching: an order goes to the station whose scheduled visits already cover
 * most of its lines, and each line books stock first on pods already bound for that station,
 * then on pods that cover more of the order.
 */
import { podDown, stationDown } from '../faults/physical';
import type { InventoryRecord, Order, Station, Task, TaskPhase, World } from '../model';
import { orderRef, setStatus, toteRef } from '../orders/lifecycle';
import { insert, must, rows } from '../store';
import { emit, type SystemContext, taskRef } from './context';

/** Phases in which a trip still takes on picks: until it leaves the station. */
const TAKES_PICKS: ReadonlySet<TaskPhase> = new Set<TaskPhase>(['toPod', 'lift', 'toStation', 'atStation']);

/** True if the trip can't move: its robot has stopped, or its pod lies on the floor, until a technician comes. */
function stalled(world: World, trip: Task): boolean {
	const robot = trip.robotId === null ? undefined : world.robot.rows[trip.robotId];
	return robot?.state === 'faulted' || (trip.podId !== null && podDown(world, trip.podId));
}

/** True if the trip can still take on picks: it hasn't left its station and its robot can carry on. */
const takesPicks = (world: World, trip: Task): boolean => TAKES_PICKS.has(trip.phase) && !stalled(world, trip);

export function wms(ctx: SystemContext): void {
	release(ctx);
	schedule(ctx);
}

const available = (r: InventoryRecord): number => r.qty - r.reserved;

/** Most urgent first: higher priority, then earlier cutoff, then older. Release and scheduling share it. */
const urgency = (a: Order, b: Order): number =>
	b.priority - a.priority || (a.cutoffTick ?? Number.POSITIVE_INFINITY) - (b.cutoffTick ?? Number.POSITIVE_INFINITY) || a.id - b.id;

// Records never come or go after seeding, so the SKU index is derived once per inventory table.
const indexCache = new WeakMap<World['inventory'], { nextId: number; bySku: Map<number, number[]> }>();

/** Inventory record ids per SKU, in id order. */
function skuIndex(world: World): Map<number, number[]> {
	const cached = indexCache.get(world.inventory);
	if (cached && cached.nextId === world.inventory.nextId) return cached.bySku;
	const bySku = new Map<number, number[]>();
	for (const r of rows(world.inventory)) {
		const ids = bySku.get(r.skuId);
		if (ids) ids.push(r.id);
		else bySku.set(r.skuId, [r.id]);
	}
	indexCache.set(world.inventory, { nextId: world.inventory.nextId, bySku });
	return bySku;
}

/** The pod trip each pod is on, if any. */
function tripsByPod(world: World): Map<number, Task> {
	const trips = new Map<number, Task>();
	for (const t of rows(world.task)) if (t.kind === 'fetchPod' && t.podId !== null) trips.set(t.podId, t);
	return trips;
}

function release(ctx: SystemContext): void {
	const { world, settings } = ctx.state;
	const pending = rows(world.order).filter((o) => o.status === 'pending');
	if (pending.length === 0) return;
	const stations = rows(world.station).filter((s) => s.kind === 'pick' && !stationDown(world, s));
	const open = new Map(stations.map((s) => [s.id, 0]));
	for (const o of rows(world.order)) {
		if ((o.status === 'allocated' || o.status === 'picking') && o.stationId !== null)
			open.set(o.stationId, (open.get(o.stationId) ?? 0) + 1);
	}
	pending.sort(urgency);
	const index = skuIndex(world);
	const trips = tripsByPod(world);
	// Pods with no trip yet that orders released this tick have booked, and their station:
	// schedule() will send one trip there, so later orders can ride along.
	const planned = new Map<number, number>();
	const usable = (r: InventoryRecord) => {
		const trip = trips.get(r.podId);
		return available(r) > 0 && !(trip && stalled(world, trip));
	};
	const stock = (skuId: number) => (index.get(skuId) ?? []).map((id) => must(world.inventory, id)).filter(usable);

	for (const order of pending) {
		const free = stations.filter((s) => (open.get(s.id) as number) < settings.slotsPerStation);
		if (free.length === 0) return;
		const lineStock = order.lines.map((l) => stock(l.skuId));
		// A re-picked order books only what its held tote is missing.
		const need = (l: Order['lines'][number]) => l.qty - l.picked;
		if (order.lines.some((l, i) => (lineStock[i] as InventoryRecord[]).reduce((n, r) => n + available(r), 0) < need(l))) continue;

		const bound = (r: InventoryRecord, s: Station) => {
			const trip = trips.get(r.podId);
			if (trip === undefined) return planned.get(r.podId) === s.id;
			return trip.stationId === s.id && takesPicks(world, trip);
		};
		const covered = (s: Station) => lineStock.filter((recs) => recs.some((r) => bound(r, s))).length;
		const station = free.reduce((best, s) => {
			const d = covered(s) - covered(best) || (open.get(best.id) as number) - (open.get(s.id) as number);
			return d > 0 ? s : best;
		});

		// How many of the order's lines each pod could serve.
		const cover = new Map<number, number>();
		for (const recs of lineStock) for (const pod of new Set(recs.map((r) => r.podId))) cover.set(pod, (cover.get(pod) ?? 0) + 1);
		order.lines.forEach((line, i) => {
			const recs = [...(lineStock[i] as InventoryRecord[])].sort(
				(a, b) =>
					Number(bound(b, station)) - Number(bound(a, station)) ||
					(cover.get(b.podId) as number) - (cover.get(a.podId) as number) ||
					available(b) - available(a) ||
					a.id - b.id
			);
			let left = need(line);
			for (const r of recs) {
				if (left <= 0) break;
				const qty = Math.min(left, available(r));
				r.reserved += qty;
				if (!trips.has(r.podId) && !planned.has(r.podId)) planned.set(r.podId, station.id);
				line.allocs.push({ inventoryId: r.id, qty, scheduled: false });
				left -= qty;
			}
		});

		const tote = insert(world.tote, { orderId: order.id, stationId: station.id, items: [], status: 'open', dueTick: null });
		order.stationId = station.id;
		order.toteId = tote.id;
		order.releasedTick = ctx.now;
		open.set(station.id, (open.get(station.id) as number) + 1);
		setStatus(ctx, order, 'allocated', [{ kind: 'station', id: station.id }, toteRef(tote)]);
	}
}

function schedule(ctx: SystemContext): void {
	const { world } = ctx.state;
	const trips = tripsByPod(world);
	// In the order release used, so a pod's new trip goes where its most urgent orders were sent.
	const open = rows(world.order)
		.filter((o) => o.status === 'allocated' || o.status === 'picking')
		.sort(urgency);
	for (const order of open) {
		// An order waiting on a station that is down gets no new trip there until it is repaired.
		if (order.stationId !== null && stationDown(world, must(world.station, order.stationId))) continue;
		order.lines.forEach((line, li) => {
			for (const alloc of line.allocs) {
				if (alloc.scheduled) continue;
				const record = must(world.inventory, alloc.inventoryId);
				const pick = { orderId: order.id, line: li, inventoryId: record.id, qty: alloc.qty, done: false };
				const trip = trips.get(record.podId);
				if (trip) {
					if (trip.stationId === order.stationId && takesPicks(world, trip)) {
						trip.picks.push(pick);
						alloc.scheduled = true;
					}
					continue;
				}
				trips.set(record.podId, newTrip(ctx, order, record.podId, pick));
				alloc.scheduled = true;
			}
		});
	}
}

function newTrip(ctx: SystemContext, order: Order, podId: number, pick: Task['picks'][number]): Task {
	const stationId = order.stationId as number;
	const task = insert(ctx.state.world.task, {
		kind: 'fetchPod',
		status: 'open',
		robotId: null,
		phase: 'toPod',
		podId,
		stationId,
		chargerId: null,
		spot: null,
		picks: [pick],
		pickDue: null,
		graspFails: 0,
		createdTick: ctx.now
	});
	const pod = { kind: 'pod' as const, id: podId };
	const station = { kind: 'station' as const, id: stationId };
	emit(ctx, 'TaskCreated', [taskRef(task), pod, station], { kind: 'fetchPod' });
	emit(ctx, 'PodAssigned', [pod, station, taskRef(task), orderRef(order)], { stationId });
	return task;
}
