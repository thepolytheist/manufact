/**
 * What the runner sends for a pallet shipping floor: its fixtures (docks, cell stations, the
 * conveyor), the trailers, the pallets standing on the floor, the case buffer, and the inspector's
 * views of its stations, pallets and trailers. Robots (forklifts), orders, faults and chargers use
 * the shared views, since they are the same entities as on a tote floor.
 */
import type { BufferView, EntityView, PalletView, PalletWorld, StationView, TrailerView } from '@manufact/protocol';
import {
	type EntityRef,
	get,
	jammed,
	type Pod,
	palletCases,
	palletizerOrder,
	palletSettings,
	rows,
	type SimState,
	type Station,
	stationDown,
	type Trailer,
	trailerAt
} from '@manufact/sim-core';
import { entityView, faultFields } from './views';

export function palletWorld(state: SimState): PalletWorld {
	if (!state.layout) throw new Error('the sim has no floor');
	const { world } = state;
	return {
		facility: 'palletShip',
		layout: state.layout,
		stations: rows(world.station).map(({ id, kind, cell }) => ({ id, kind, cell })),
		chargers: rows(world.charger).map(({ id, cell }) => ({ id, cell }))
	};
}

const sameCell = (a: { x: number; z: number }, b: { x: number; z: number }) => a.x === b.x && a.z === b.z;

/** The pallet standing on a station's cell, if any. */
const standingAt = (state: SimState, s: Station): Pod | undefined =>
	rows(state.world.pod).find((p) => p.carriedBy === null && sameCell(p.cell, s.cell));

/** Forklifts on a station's cell, then in its queue nearest the station first. */
function stationForklifts(state: SimState, s: Station): number[] {
	const robots = rows(state.world.robot);
	const out: number[] = [];
	for (const cell of [s.cell, ...[...s.queue].reverse()]) {
		const r = robots.find((robot) => sameCell(robot.cell, cell));
		if (r) out.push(r.id);
	}
	return out;
}

/** The orders a station holds: the one a palletizer is building, or those aboard an outbound dock's trailer. */
function stationOrders(state: SimState, s: Station): number[] {
	if (s.kind === 'pal') {
		const order = palletizerOrder(state.world, s);
		return order ? [order.id] : [];
	}
	if (s.kind === 'outbound') return [...(trailerAt(state.world, s, state.clock.tick)?.orders ?? [])];
	return [];
}

export function palletStationViews(state: SimState): StationView[] {
	return rows(state.world.station).map((s) => {
		const robots = stationForklifts(state, s);
		const onCell = robots.length > 0 && sameCell(get(state.world.robot, robots[0] as number)?.cell ?? { x: -1, z: -1 }, s.cell);
		return {
			id: s.id,
			kind: s.kind,
			picker: null,
			openOrders: stationOrders(state, s).length,
			podId: standingAt(state, s)?.id ?? null,
			queued: Math.max(0, robots.length - (onCell ? 1 : 0))
		};
	});
}

export function trailerView(t: Trailer): TrailerView {
	return {
		id: t.id,
		kind: t.kind,
		dockId: t.dockId,
		arriveTick: t.arriveTick,
		departTick: t.departTick,
		pallets: t.kind === 'inbound' ? t.pallets.length : t.orders.length,
		orders: [...t.orders]
	};
}

export const trailerViews = (state: SimState): TrailerView[] => rows(state.world.trailer).map(trailerView);

/** Every pallet standing on the floor (carried ones are drawn on their forklift). */
export function standingPallets(state: SimState): PalletView[] {
	return rows(state.world.pod).flatMap((p) =>
		p.carriedBy === null ? [{ id: p.id, cell: { ...p.cell }, cases: palletCases(p), skuId: singleSku(p) }] : []
	);
}

/** The SKU of a single-SKU pallet; null for a mixed or empty one. */
function singleSku(p: Pod): number | null {
	const skus = new Set(p.faces.flatMap((f) => f.bins.flatMap((b) => (b.skuId === null ? [] : [b.skuId]))));
	return skus.size === 1 ? ([...skus][0] as number) : null;
}

export function bufferView(state: SimState): BufferView {
	const { world } = state;
	const p = palletSettings(state.settings);
	let cases = 0;
	let booked = 0;
	for (const s of rows(world.buffer)) {
		cases += s.qty;
		booked += s.reserved;
	}
	return {
		cases,
		booked,
		capacity: p.bufferCapacity,
		conveyor: rows(world.case).filter((c) => c.dueTick !== null).length,
		conveyorCapacity: p.conveyorCapacity,
		jammed: jammed(world)
	};
}

/** The inspector's view of an entity on a pallet floor; null if it no longer exists. */
export function palletEntityView(state: SimState, ref: EntityRef): EntityView | null {
	const { world } = state;
	switch (ref.kind) {
		case 'station': {
			const s = get(world.station, ref.id);
			if (!s) return null;
			return {
				entity: 'station',
				id: s.id,
				kind: s.kind,
				picker: null,
				cell: s.cell,
				view: palletStationViews(state).find((v) => v.id === s.id) as StationView,
				orders: stationOrders(state, s),
				robots: stationForklifts(state, s),
				down: stationDown(world, s),
				...faultFields(state, ref)
			};
		}
		case 'pod': {
			const pod = get(world.pod, ref.id);
			if (!pod) return null;
			const task = rows(world.task).find((t) => t.kind === 'movePallet' && t.podId === pod.id);
			return {
				entity: 'pod',
				id: pod.id,
				home: pod.home,
				cell: pod.cell,
				carriedBy: pod.carriedBy,
				taskId: task?.id ?? null,
				bins: pod.faces.flatMap((face, f) =>
					face.bins.map((bin, b) => ({
						face: f,
						bin: b,
						skuId: bin.skuId,
						sku: bin.skuId === null ? null : (get(world.sku, bin.skuId)?.code ?? null),
						qty: bin.qty,
						recordQty: null,
						reserved: 0
					}))
				),
				...faultFields(state, ref)
			};
		}
		case 'trailer': {
			const t = get(world.trailer, ref.id);
			if (!t) return null;
			return {
				entity: 'trailer',
				id: t.id,
				trailer: trailerView(t),
				load: t.pallets.map((p) => ({ skuId: p.skuId, sku: get(world.sku, p.skuId)?.code ?? null, cases: p.cases }))
			};
		}
		case 'order': {
			// The shared view finds pods and robots through picks, which a pallet move has none of: add the
			// order's pallet while it stands on the floor, and the forklift moving it.
			const view = entityView(state, ref);
			if (view?.entity !== 'order') return view;
			const palletId = get(world.order, ref.id)?.palletId;
			if (palletId == null || !get(world.pod, palletId)) return view;
			const robots = rows(world.task).flatMap((t) =>
				t.kind === 'movePallet' && t.podId === palletId && t.robotId !== null ? [t.robotId] : []
			);
			const byId = (a: number, b: number) => a - b;
			return {
				...view,
				pods: [...new Set([...view.pods, palletId])].sort(byId),
				robots: [...new Set([...view.robots, ...robots])].sort(byId)
			};
		}
		case 'robot':
		case 'charger':
		case 'fault':
			return entityView(state, ref);
		default:
			return null;
	}
}
