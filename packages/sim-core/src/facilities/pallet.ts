/**
 * Pallet shipping: a cross-dock with a case buffer. Inbound trailers bring single-SKU pallets;
 * forklifts carry each to a depalletizer, which puts its cases on the conveyor to the case buffer.
 * Store orders (cases per SKU) are released to a palletizer once the buffer holds their cases; the
 * buffer sends them down the conveyor, the palletizer stacks a mixed pallet, and a forklift takes it
 * to an outbound trailer. When the trailer leaves, the orders on it ship.
 *
 * Forklifts are the engine's robots, and pallets are its pods: the planner, motion, charging,
 * allocation, deadlock recovery and robot faults are the same as on a tote floor. A pallet move is
 * a `movePallet` task: fetch the pallet, carry it to a dock or cell station, set it down there.
 */
import type { Layout } from '@manufact/layouts';
import type { FacilityModule, System } from '../facility';
import { detectFault, faults, takeItemFault } from '../faults';
import { podDown, stationDown } from '../faults/physical';
import { stream } from '../index';
import { createMetrics, createPalletMetrics, type PalletMetrics, recordMetrics } from '../metrics';
import { type Cell, type Order, PALLET_ENTITY_KINDS, type Pod, type Station, type Trailer, type World } from '../model';
import { manhattan } from '../nav/graph';
import { fullyPicked, orderRef, setStatus } from '../orders/lifecycle';
import { popularity } from '../orders/popularity';
import { kinematicsFrom, ticksFor } from '../robots/kinematics';
import {
	DEFAULT_PALLET_SETTINGS,
	PALLET_SETTING_KEYS,
	type PalletSettings,
	palletSettings,
	SETTING_KEYS,
	type SimSettings
} from '../settings';
import { get, insert, remove, rows } from '../store';
import { allocate } from '../systems/allocate';
import { chargeEnergy, chargingPolicy } from '../systems/charging';
import { at, emit, type SystemContext } from '../systems/context';
import { resolveDeadlocks } from '../systems/deadlock';
import { move } from '../systems/motion';
import { generateOrders } from '../systems/orders';
import { planPaths } from '../systems/planning';
import { progress } from '../tasks/progress';
import { parkingSpots } from '../tasks/spots';

/** Settings a pallet floor doesn't read: the tote picking, packing and inventory ones. */
const TOTE_ONLY: ReadonlySet<keyof SimSettings> = new Set([
	'binsPerFace',
	'binFill',
	'packers',
	'picker',
	'pickers',
	'slotsPerStation',
	'packScanMs',
	'shipIntervalMs',
	'humanPickMs',
	'humanErrorRate',
	'armCycleMs',
	'graspFailRate',
	'maxGraspRetries',
	'serviceSpread',
	'restockMs',
	'mislabelRate',
	'cycleCountMs',
	'problemSolveMs'
] as (keyof SimSettings)[]);

/** Tote defaults a pallet floor changes: a smaller catalog, fewer and bigger orders, forklift handling. */
export const PALLET_DEFAULTS: Partial<SimSettings> = {
	robots: 8,
	skus: 60,
	ordersPerHour: 20,
	meanLinesPerOrder: 4,
	maxLinesPerOrder: 12,
	meanUnitsPerLine: 6,
	cutoffMs: 7_200_000,
	expressCutoffMs: 3_600_000,
	conveyorMs: 40_000,
	maxSpeed: 2,
	liftMs: 3000,
	lowerMs: 3000,
	...DEFAULT_PALLET_SETTINGS
};

/** Most inbound trailers waiting in the yard for a door; past that, a truck that would come doesn't. */
export const MAX_YARD = 3;
/**
 * The share of the buffer's capacity inbound stock is ordered up to, shared out by SKU popularity;
 * on top of that, whatever orders waiting for release need. Half leaves room for whole pallets.
 */
export const BUFFER_TARGET = 0.5;

const ticks = (ctx: SystemContext, ms: number): number => Math.max(1, ticksFor(ms, ctx.state.clock.tickMs));
const ps = (ctx: SystemContext): PalletSettings => palletSettings(ctx.state.settings);
const pm = (ctx: SystemContext): PalletMetrics => ctx.state.metrics.pallet as PalletMetrics;
const stationsOf = (world: World, kind: Station['kind']): Station[] => rows(world.station).filter((s) => s.kind === kind);
const stationRef = (s: Station) => ({ kind: 'station' as const, id: s.id });
const podRef = (p: Pod) => ({ kind: 'pod' as const, id: p.id });
const trailerRef = (t: Trailer) => ({ kind: 'trailer' as const, id: t.id });

/** The pallet standing (not carried) on `cell`, if any. */
export function palletAt(world: World, cell: Cell): Pod | undefined {
	return rows(world.pod).find((p) => p.carriedBy === null && at(p.cell, cell));
}

/** The trailer at `dock`'s door now, if any. */
export function trailerAt(world: World, dock: Station, now: number): Trailer | undefined {
	return rows(world.trailer).find((t) => t.dockId === dock.id && t.arriveTick <= now);
}

/** The conveyor (and buffer) station. */
export const conveyorOf = (world: World): Station | undefined => rows(world.station).find((s) => s.kind === 'conveyor');

/** True while the conveyor is jammed: nothing moves on or off it. */
export function jammed(world: World): boolean {
	const c = conveyorOf(world);
	return c !== undefined && stationDown(world, c);
}

/** The order a palletizer is working on (released, being built, or built and waiting for a forklift). */
export function palletizerOrder(world: World, pal: Station): Order | undefined {
	return rows(world.order).find(
		(o) => o.stationId === pal.id && (o.status === 'allocated' || o.status === 'building' || o.status === 'staged')
	);
}

const hasTask = (world: World, test: (t: World['task']['rows'][number]) => boolean): boolean => rows(world.task).some(test);

function newPallet(world: World, cell: Cell, skuId: number | null, cases: number): Pod {
	return insert(world.pod, {
		home: { ...cell },
		cell: { ...cell },
		carriedBy: null,
		faces: [{ bins: skuId === null ? [] : [{ skuId, qty: cases }] }],
		faultId: null,
		// An inbound pallet notes the cases it came with, so its emptying reports them whatever the setting is by then.
		...(skuId === null ? {} : { received: cases })
	});
}

/** Cases on a pallet. */
export const palletCases = (pod: Pod): number => pod.faces.reduce((n, f) => n + f.bins.reduce((m, b) => m + b.qty, 0), 0);

function moveTask(ctx: SystemContext, pod: Pod, to: Station): void {
	const task = insert(ctx.state.world.task, {
		kind: 'movePallet',
		status: 'open',
		robotId: null,
		phase: 'toPod',
		podId: pod.id,
		stationId: to.id,
		chargerId: null,
		spot: null,
		picks: [],
		pickDue: null,
		graspFails: 0,
		createdTick: ctx.now
	});
	emit(ctx, 'TaskCreated', [{ kind: 'task', id: task.id }, podRef(pod), stationRef(to)], { kind: 'movePallet' });
}

// --- Seeding -------------------------------------------------------------------------------------

function seedProblem(layout: Layout, settings: SimSettings): { key: 'robots' | 'skus' | null; problem: string } | null {
	if (!layout.pallet) return { key: null, problem: 'layout is not a pallet floor' };
	const highway = layout.zones.reduce((n, zone) => n + (zone === 'highway' ? 1 : 0), 0);
	const starts = layout.chargers.length + highway;
	if (settings.robots > starts) return { key: 'robots', problem: `layout has room for ${starts} forklifts, asked for ${settings.robots}` };
	const spots = parkingSpots(layout).length;
	if (settings.robots > spots)
		return { key: 'robots', problem: `layout has ${spots} parking spots, too few for ${settings.robots} forklifts` };
	return null;
}

function seed(state: Parameters<FacilityModule['seed']>[0], layout: Layout, rngFor: (name: string) => ReturnType<typeof stream>): void {
	const problem = seedProblem(layout, state.settings);
	if (problem) throw new RangeError(problem.problem);
	const { world, settings, clock } = state;
	const floor = layout.pallet as NonNullable<Layout['pallet']>;
	const p = palletSettings(settings);
	const kinds: Station['kind'][] = [
		...Array<Station['kind']>(floor.inboundDocks).fill('inbound'),
		...Array<Station['kind']>(floor.outboundDocks).fill('outbound'),
		...Array<Station['kind']>(floor.depalletizers).fill('depal'),
		...Array<Station['kind']>(floor.palletizers).fill('pal')
	];
	layout.stations.forEach((spot, i) => {
		insert(world.station, {
			kind: kinds[i] as Station['kind'],
			picker: null,
			cell: spot.cell,
			queue: spot.queue,
			exit: spot.exit,
			faultId: null,
			dueTick: null
		});
	});
	const b = floor.buffer;
	const centre = { x: b.x + Math.floor(b.width / 2), z: b.z + Math.floor(b.depth / 2) };
	insert(world.station, { kind: 'conveyor', picker: null, cell: centre, queue: [], exit: [], faultId: null });
	for (let i = 0; i < settings.technicians; i++)
		insert(world.technician, { home: centre, faultId: null, from: centre, to: centre, departTick: 0, arriveTick: 0 });
	for (const cell of layout.chargers) insert(world.charger, { cell, robotId: null });
	for (let i = 1; i <= settings.skus; i++) {
		const code = `SKU-${String(i).padStart(5, '0')}`;
		insert(world.sku, { code, label: code });
	}
	// The buffer starts half full, shared out by popularity; buffer row i holds SKU i.
	const { weights } = popularity(settings.skus, settings.skuSkew);
	for (let i = 0; i < settings.skus; i++)
		insert(world.buffer, { skuId: i + 1, qty: Math.floor(p.bufferCapacity * 0.5 * (weights[i] as number)), reserved: 0 });
	// An outbound trailer at every outbound door, their departures spread over one interval. They are docked
	// from the start, so their size is the setting they were placed with, like any trailer that docks.
	const outbound = stationsOf(world, 'outbound');
	outbound.forEach((dock, i) => {
		const depart = ticksFor((p.trailerDepartMs * (i + 1)) / outbound.length, clock.tickMs);
		insert(world.trailer, {
			kind: 'outbound',
			dockId: dock.id,
			pallets: [],
			orders: [],
			arriveTick: 0,
			departTick: depart,
			capacity: p.trailerPallets
		});
	});
	// Forklifts start docked on chargers, then on highway cells in row-major order.
	const robotRng = rngFor('robots');
	const highway = layout.zones.flatMap((zone, i) => (zone === 'highway' ? [{ x: i % layout.width, z: Math.floor(i / layout.width) }] : []));
	const starts = [...layout.chargers, ...highway];
	const chargers = rows(world.charger);
	for (let i = 0; i < settings.robots; i++) {
		const charger = chargers[i];
		const robot = insert(world.robot, {
			cell: starts[i] as Cell,
			heading: 2,
			state: charger ? 'charging' : 'idle',
			battery: robotRng.int(60, 100) / 100,
			podId: null,
			kin: kinematicsFrom(settings),
			odometer: 0,
			taskId: null,
			plan: null,
			busyUntil: null,
			retryAt: 0,
			stuckSince: null,
			faultId: null
		});
		if (charger) charger.robotId = robot.id;
	}
}

// --- Systems ---------------------------------------------------------------------------------------

/**
 * Cases of each SKU the floor holds or has coming: in the buffer, on the conveyor to it, on
 * inbound pallets, and on inbound trailers. Indexed by SKU id.
 */
function stockBySku(world: World, skus: number): number[] {
	const have = new Array<number>(skus + 1).fill(0);
	const add = (sku: number, n: number) => {
		have[sku] = (have[sku] ?? 0) + n;
	};
	for (const s of rows(world.buffer)) add(s.skuId, s.qty);
	for (const c of rows(world.case)) if (c.to === null) add(c.skuId, 1);
	for (const t of rows(world.trailer)) for (const p of t.pallets) add(p.skuId, p.cases);
	const outboundPallets = new Set(rows(world.order).flatMap((o) => (o.palletId == null ? [] : [o.palletId])));
	for (const pod of rows(world.pod))
		if (!outboundPallets.has(pod.id)) for (const bin of pod.faces[0]?.bins ?? []) if (bin.skuId !== null) add(bin.skuId, bin.qty);
	return have;
}

/**
 * The pallets a truck coming now should bring, one at a time to the SKU furthest short: below its
 * share of the buffer plus what waiting orders need, counting free stock and stock on its way.
 */
export function inboundLoad(world: World, settings: SimSettings): { skuId: number; cases: number }[] {
	const p = palletSettings(settings);
	const { weights } = popularity(settings.skus, settings.skuSkew);
	const have = stockBySku(world, settings.skus);
	const waiting = new Array<number>(settings.skus + 1).fill(0);
	for (const o of rows(world.order))
		if (o.status === 'pending') for (const l of o.lines) waiting[l.skuId] = (waiting[l.skuId] ?? 0) + l.qty;
	// Stock already booked for released orders is spoken for: count only what is free against the waiting orders.
	const booked = new Array<number>(settings.skus + 1).fill(0);
	for (const s of rows(world.buffer)) booked[s.skuId] = s.reserved;
	const short = weights.map(
		(w, i) => Math.ceil(p.bufferCapacity * BUFFER_TARGET * w) + (waiting[i + 1] ?? 0) - ((have[i + 1] ?? 0) - (booked[i + 1] ?? 0))
	);
	const load: { skuId: number; cases: number }[] = [];
	for (let n = 0; n < p.palletsPerTruck; n++) {
		let best = -1;
		for (let i = 0; i < short.length; i++) if (best < 0 || (short[i] as number) > (short[best] as number)) best = i;
		if (best < 0 || (short[best] as number) <= 0) break;
		load.push({ skuId: best + 1, cases: p.casesPerPallet });
		short[best] = (short[best] as number) - p.casesPerPallet;
	}
	return load;
}

/** Inbound trucks arrive, back onto free doors, have their pallets presented one at a time, and leave empty. */
const inbound: System = (ctx) => {
	const { state, now } = ctx;
	const { world, clock } = state;
	const p = ps(ctx);
	const chance = Math.min(1, (p.inboundTrucksPerHour * clock.tickMs) / 3_600_000);
	if (chance > 0 && stream(state, 'inbound').chance(chance)) {
		const yard = rows(world.trailer).filter((t) => t.kind === 'inbound' && t.dockId === null).length;
		const load = yard < MAX_YARD ? inboundLoad(world, state.settings) : [];
		if (load.length > 0)
			insert(world.trailer, { kind: 'inbound', dockId: null, pallets: load, orders: [], arriveTick: now, departTick: null });
	}
	for (const dock of stationsOf(world, 'inbound')) {
		let trailer = trailerAt(world, dock, now);
		if (!trailer && (dock.dueTick ?? 0) <= now) {
			trailer = rows(world.trailer).find((t) => t.kind === 'inbound' && t.dockId === null);
			if (trailer) {
				trailer.dockId = dock.id;
				trailer.arriveTick = now;
				emit(ctx, 'TrailerArrived', [trailerRef(trailer), stationRef(dock)], { kind: 'inbound', pallets: trailer.pallets.length });
			}
		}
		if (!trailer) continue;
		const occupied = rows(world.pod).some((pod) => at(pod.cell, dock.cell)) || rows(world.robot).some((r) => at(r.cell, dock.cell));
		if (occupied) continue;
		const next = trailer.pallets.shift();
		if (next) {
			newPallet(world, dock.cell, next.skuId, next.cases);
			pm(ctx).palletsReceived++;
		} else {
			remove(world.trailer, trailer.id);
			dock.dueTick = now + ticks(ctx, p.dockTurnMs);
			emit(ctx, 'TrailerDeparted', [trailerRef(trailer), stationRef(dock)], { kind: 'inbound', orders: 0 });
		}
	}
};

/** Books buffer cases for orders, releases orders to free palletizers, and creates the forklift moves. */
const palletWms: System = (ctx) => {
	const { world } = ctx.state;
	const stock = (sku: number) => get(world.buffer, sku);
	const free = (sku: number) => {
		const s = stock(sku);
		return s ? s.qty - s.reserved : 0;
	};
	// Lines short of cases (one was damaged, say) book more as the buffer gets them.
	for (const order of rows(world.order)) {
		if (order.status !== 'allocated' && order.status !== 'building') continue;
		for (const line of order.lines) {
			const need = line.qty - line.picked - (line.sent ?? 0) - (line.booked ?? 0);
			const take = Math.min(need, free(line.skuId));
			if (take <= 0) continue;
			(stock(line.skuId) as NonNullable<ReturnType<typeof stock>>).reserved += take;
			line.booked = (line.booked ?? 0) + take;
		}
	}
	// Release pending orders, most urgent first, to palletizers that are working and empty.
	const pals = stationsOf(world, 'pal').filter((s) => !stationDown(world, s) && !palletizerOrder(world, s) && !palletAt(world, s.cell));
	if (pals.length > 0) {
		const pending = rows(world.order)
			.filter((o) => o.status === 'pending')
			.sort((a, b) => b.priority - a.priority || (a.cutoffTick ?? Infinity) - (b.cutoffTick ?? Infinity) || a.id - b.id);
		for (const order of pending) {
			const pal = pals[0];
			if (!pal) break;
			if (!order.lines.every((l) => free(l.skuId) >= l.qty)) continue;
			for (const line of order.lines) {
				(stock(line.skuId) as NonNullable<ReturnType<typeof stock>>).reserved += line.qty;
				line.booked = line.qty;
				line.sent = 0;
			}
			const pallet = newPallet(world, pal.cell, null, 0);
			order.stationId = pal.id;
			order.palletId = pallet.id;
			order.releasedTick = ctx.now;
			order.nextCaseTick = ctx.now;
			setStatus(ctx, order, 'allocated', [stationRef(pal), podRef(pallet)]);
			pals.shift();
		}
	}
	// Inbound pallets waiting at a door go to a depalletizer that is working, empty and not expecting one.
	const moving = (podId: number) => hasTask(world, (t) => t.podId === podId);
	for (const dock of stationsOf(world, 'inbound')) {
		const pallet = palletAt(world, dock.cell);
		if (!pallet || moving(pallet.id) || podDown(world, pallet.id)) continue;
		const to = stationsOf(world, 'depal')
			.filter((s) => !stationDown(world, s) && !palletAt(world, s.cell) && !hasTask(world, (t) => t.stationId === s.id))
			.sort((a, b) => manhattan(dock.cell, a.cell) - manhattan(dock.cell, b.cell) || a.id - b.id)[0];
		if (to) moveTask(ctx, pallet, to);
	}
	// Built pallets go to the outbound trailer with the most room left.
	for (const order of rows(world.order)) {
		if (order.status !== 'staged' || order.palletId == null) continue;
		const pallet = get(world.pod, order.palletId);
		if (!pallet || pallet.carriedBy !== null || moving(pallet.id) || podDown(world, pallet.id)) continue;
		// A pallet already standing at an outbound door (set back there after a drop) waits to be loaded, not moved.
		if (stationsOf(world, 'outbound').some((d) => at(d.cell, pallet.cell))) continue;
		const room = (dock: Station) => {
			const trailer = trailerAt(world, dock, ctx.now);
			if (!trailer) return 0;
			// Space is taken by what is aboard, what is on its way, and what stands at the door to be loaded
			// (a pallet set back down there after a drop, whose move is gone).
			const waiting = rows(world.pod).filter((p) => p.carriedBy === null && at(p.cell, dock.cell)).length;
			return (
				trailerCapacity(trailer, ps(ctx)) - trailer.orders.length - rows(world.task).filter((t) => t.stationId === dock.id).length - waiting
			);
		};
		const to = stationsOf(world, 'outbound')
			.filter((d) => room(d) > 0)
			.sort((a, b) => room(b) - room(a) || a.id - b.id)[0];
		if (to) moveTask(ctx, pallet, to);
	}
};

/** Depalletizers take a case at a time off the pallet set down on them, onto the conveyor to the buffer. */
const depalletize: System = (ctx) => {
	const { world } = ctx.state;
	const p = ps(ctx);
	if (jammed(world)) return;
	let onBelt = rows(world.case).filter((c) => c.dueTick !== null).length;
	let buffered = rows(world.buffer).reduce((n, s) => n + s.qty, 0) + rows(world.case).filter((c) => c.to === null).length;
	for (const station of stationsOf(world, 'depal')) {
		const pallet = palletAt(world, station.cell);
		if (!pallet || stationDown(world, station)) {
			station.dueTick = null;
			continue;
		}
		if (station.dueTick == null) {
			station.dueTick = ctx.now + ticks(ctx, p.depalCaseMs);
			continue;
		}
		if (station.dueTick > ctx.now || onBelt >= p.conveyorCapacity || buffered >= p.bufferCapacity) continue;
		const bin = pallet.faces[0]?.bins.find((b) => b.qty > 0);
		if (bin && bin.skuId !== null) {
			bin.qty--;
			insert(world.case, {
				skuId: bin.skuId,
				orderId: null,
				from: station.id,
				to: null,
				departTick: ctx.now,
				dueTick: ctx.now + ticks(ctx, ctx.state.settings.conveyorMs)
			});
			onBelt++;
			buffered++;
			pm(ctx).casesDepalletized++;
		}
		if (palletCases(pallet) === 0) {
			remove(world.pod, pallet.id);
			station.dueTick = null;
			emit(ctx, 'PalletEmptied', [podRef(pallet), stationRef(station)], { cases: pallet.received ?? 0 });
		} else station.dueTick = ctx.now + ticks(ctx, p.depalCaseMs);
	}
};

/** Cases ride the conveyor: into the buffer, or to their palletizer, where they wait to be stacked. A jam holds them all. */
const conveyor: System = (ctx) => {
	const { world } = ctx.state;
	const moving = rows(world.case).filter((c) => c.dueTick !== null);
	if (jammed(world)) {
		for (const c of moving) c.dueTick = (c.dueTick as number) + 1;
		pm(ctx).jammedTicks++;
		return;
	}
	for (const c of moving) {
		if ((c.dueTick as number) > ctx.now) continue;
		if (c.to === null) {
			const s = get(world.buffer, c.skuId);
			if (s) s.qty++;
			remove(world.case, c.id);
		} else c.dueTick = null;
	}
};

/** The buffer sends each palletizer's order its booked cases, one every `retrieveCaseMs`. */
const retrieve: System = (ctx) => {
	const { world } = ctx.state;
	const p = ps(ctx);
	if (jammed(world)) return;
	let onBelt = rows(world.case).filter((c) => c.dueTick !== null).length;
	for (const pal of stationsOf(world, 'pal')) {
		if (onBelt >= p.conveyorCapacity) break;
		const order = palletizerOrder(world, pal);
		if (!order || order.status === 'staged' || stationDown(world, pal) || (order.nextCaseTick ?? 0) > ctx.now) continue;
		const line = order.lines.find((l) => (l.booked ?? 0) > 0);
		const stock = line ? get(world.buffer, line.skuId) : undefined;
		if (!line || !stock) continue;
		stock.qty--;
		stock.reserved--;
		line.booked = (line.booked ?? 0) - 1;
		line.sent = (line.sent ?? 0) + 1;
		insert(world.case, {
			skuId: line.skuId,
			orderId: order.id,
			from: null,
			to: pal.id,
			departTick: ctx.now,
			dueTick: ctx.now + ticks(ctx, ctx.state.settings.conveyorMs)
		});
		order.nextCaseTick = ctx.now + ticks(ctx, p.retrieveCaseMs);
		onBelt++;
	}
};

/** Palletizers stack the cases that reached them, one every `palletizeCaseMs`; a complete order's pallet is staged. */
const palletize: System = (ctx) => {
	const { state, now } = ctx;
	const { world } = state;
	const p = ps(ctx);
	for (const pal of stationsOf(world, 'pal')) {
		const order = palletizerOrder(world, pal);
		const pallet = order?.palletId == null ? undefined : get(world.pod, order.palletId);
		const waiting = rows(world.case).filter((c) => c.to === pal.id && c.dueTick === null);
		if (!order || !pallet || order.status === 'staged' || waiting.length === 0 || stationDown(world, pal)) {
			pal.dueTick = null;
			continue;
		}
		if (pal.dueTick == null) {
			pal.dueTick = now + ticks(ctx, p.palletizeCaseMs);
			continue;
		}
		if (pal.dueTick > now) continue;
		const c = waiting[0] as (typeof waiting)[number];
		let built = false;
		remove(world.case, c.id);
		const line = order.lines.find((l) => l.skuId === c.skuId);
		if (line) line.sent = (line.sent ?? 1) - 1;
		const damaged = takeItemFault(state, pal.id);
		if (damaged || !line) {
			if (damaged) {
				damaged.orderId = order.id;
				pm(ctx).casesWrittenOff++;
				emit(ctx, 'CaseDamaged', [orderRef(order), stationRef(pal), { kind: 'fault', id: damaged.id }], { skuId: c.skuId });
				detectFault(ctx, damaged);
			}
		} else {
			line.picked++;
			const bins = (pallet.faces[0] as Pod['faces'][number]).bins;
			const bin = bins.find((b) => b.skuId === c.skuId);
			if (bin) bin.qty++;
			else bins.push({ skuId: c.skuId, qty: 1 });
			emit(ctx, 'ItemPicked', [orderRef(order), podRef(pallet), stationRef(pal)], { skuId: c.skuId, qty: 1 });
			if (order.status === 'allocated') setStatus(ctx, order, 'building', [stationRef(pal)]);
			if (fullyPicked(order)) {
				built = true;
				setStatus(ctx, order, 'staged', [stationRef(pal), podRef(pallet)]);
				emit(ctx, 'PalletBuilt', [orderRef(order), podRef(pallet), stationRef(pal)], { cases: palletCases(pallet) });
			}
		}
		pal.dueTick = waiting.length > 1 && !built ? now + ticks(ctx, p.palletizeCaseMs) : null;
	}
};

/** The pallets an outbound trailer takes: its own once docked, else the current setting (its arrival tick, before `docks` runs). */
const trailerCapacity = (trailer: Trailer, p: { trailerPallets: number }): number => trailer.capacity ?? p.trailerPallets;

/** Pallets set down at an outbound door go onto its trailer; trailers leave when full or due, shipping their orders. */
const docks: System = (ctx) => {
	const { state, now } = ctx;
	const { world } = state;
	const p = ps(ctx);
	for (const dock of stationsOf(world, 'outbound')) {
		const trailer = trailerAt(world, dock, now);
		if (trailer && trailer.arriveTick === now && now > 0)
			emit(ctx, 'TrailerArrived', [trailerRef(trailer), stationRef(dock)], { kind: 'outbound', pallets: 0 });
		if (!trailer) continue;
		// Its size is set once it is at the door; a later change to the setting waits for the next trailer.
		trailer.capacity ??= p.trailerPallets;
		// Every pallet standing at the door loads now, by id: drops recovered in the same tick can set down more than one.
		for (const pallet of rows(world.pod).filter((p) => p.carriedBy === null && at(p.cell, dock.cell))) {
			const order = rows(world.order).find((o) => o.palletId === pallet.id);
			remove(world.pod, pallet.id);
			if (order) {
				trailer.orders.push(order.id);
				order.trailerId = trailer.id;
				setStatus(ctx, order, 'loaded', [trailerRef(trailer), stationRef(dock)]);
				emit(ctx, 'PalletLoaded', [orderRef(order), podRef(pallet), trailerRef(trailer), stationRef(dock)], {});
			}
		}
		const full = trailer.orders.length >= trailerCapacity(trailer, p);
		const due = trailer.departTick !== null && trailer.departTick <= now;
		const expected = hasTask(world, (t) => t.stationId === dock.id);
		if (!(full || due) || expected) continue;
		for (const id of trailer.orders) {
			const order = get(world.order, id);
			if (order?.status !== 'loaded') continue;
			order.shippedTick = now;
			setStatus(ctx, order, 'shipped', [trailerRef(trailer)]);
			emit(ctx, 'OrderShipped', [orderRef(order), trailerRef(trailer), stationRef(dock)], {
				late: order.cutoffTick !== null && now > order.cutoffTick
			});
		}
		remove(world.trailer, trailer.id);
		emit(ctx, 'TrailerDeparted', [trailerRef(trailer), stationRef(dock)], { kind: 'outbound', orders: trailer.orders.length });
		const arrive = now + ticks(ctx, p.dockTurnMs);
		insert(world.trailer, {
			kind: 'outbound',
			dockId: dock.id,
			pallets: [],
			orders: [],
			arriveTick: arrive,
			departTick: arrive + ticks(ctx, p.trailerDepartMs)
		});
	}
};

/** Updates the shared metrics, with the depalletizers and palletizers as the stations, and the pallet totals. */
function recordPallet(ctx: SystemContext, events: Parameters<FacilityModule['recordMetrics']>[1]): void {
	const m = pm(ctx);
	for (const e of events) {
		// Inbound trailers count when they arrive full, outbound ones when they leave loaded.
		if (e.type === 'TrailerArrived') {
			if (e.kind === 'inbound') m.trailersIn++;
		} else if (e.type === 'TrailerDeparted') {
			if (e.kind === 'outbound') m.trailersOut++;
		} else if (e.type === 'PalletEmptied') m.palletsEmptied++;
		else if (e.type === 'PalletBuilt') m.palletsBuilt++;
		else if (e.type === 'PalletLoaded') m.palletsLoaded++;
		else if (e.type === 'TaskCompleted' && e.kind === 'movePallet') m.palletMoves++;
	}
	const busy = new Set(rows(ctx.state.world.station).flatMap((s) => (s.dueTick != null ? [s.id] : [])));
	recordMetrics(ctx, events, busy);
}

export const palletShip: FacilityModule = {
	kind: 'palletShip',
	name: 'Pallet shipping',
	entityKinds: PALLET_ENTITY_KINDS,
	settingKeys: [...SETTING_KEYS.filter((k) => !TOTE_ONLY.has(k)), ...PALLET_SETTING_KEYS],
	defaultSettings: PALLET_DEFAULTS,
	seedProblem,
	seed,
	createMetrics: (world) => ({
		...createMetrics(rows(world.station).flatMap((s) => (s.kind === 'depal' || s.kind === 'pal' ? [s.id] : []))),
		pallet: createPalletMetrics()
	}),
	systems: [
		inbound,
		generateOrders,
		faults,
		palletWms,
		chargingPolicy,
		allocate,
		progress,
		planPaths,
		resolveDeadlocks,
		move,
		chargeEnergy,
		depalletize,
		conveyor,
		retrieve,
		palletize,
		docks
	],
	recordMetrics: recordPallet
};
