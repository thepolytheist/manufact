/**
 * The faults system: runs every fault through its life, once per tick, after orders arrive and
 * before the WMS plans work (so a station that just went down gets no new orders).
 *
 *   scheduled → active → detected → recovering → resolved
 *
 * 1. Background faults are drawn at the rates in the settings (skipped entirely at rate 0).
 * 2. Faults due now take effect (or are cancelled if their target can no longer have them).
 * 3. Active faults are checked for detection.
 * 4. Detected faults that need hands get the nearest free technician; one who arrives starts the repair.
 * 5. Repairs that are done resolve their fault, undo its effect, and send the technician home.
 *
 * What each type does is in its handler (see handlers.ts); FAULT_CATALOG says what it can hit and
 * how long it takes to fix. Repair time (MTTR) runs from taking effect to resolved.
 */
import type { Cell } from '@manufact/layouts';
import type { SimState } from '../index';
import { stream } from '../index';
import type { EntityRef, Fault, FaultType, Station, Technician } from '../model';
import { ticksFor } from '../robots/kinematics';
import type { RuntimeSettings } from '../settings';
import { get, insert, rows, type Table } from '../store';
import { emit, type SystemContext } from '../systems/context';
import { FAULT_CATALOG, ITEM_FAULTS } from './catalog';
import type { FaultHandler, FaultTarget } from './handlers';
import { cycleCount, ITEM_HANDLERS } from './items';
import { PHYSICAL_HANDLERS } from './physical';
import { ROBOT_HANDLERS } from './robot';

/** Technicians' walking speed, metres per second. */
export const TECH_SPEED = 1.2;

/** Hooks per fault type; types not listed use the defaults. */
export const HANDLERS: Partial<Record<FaultType, FaultHandler>> = { ...ROBOT_HANDLERS, ...PHYSICAL_HANDLERS, ...ITEM_HANDLERS };

const handler = (type: FaultType): FaultHandler => HANDLERS[type] ?? {};

/** Background fault rates and the faults each one draws from. */
const BACKGROUND: readonly { rate: keyof RuntimeSettings; types: readonly FaultType[] }[] = [
	{ rate: 'robotFaultsPerHour', types: ['robotStall', 'localizationLoss', 'slowRobot', 'batteryFault', 'commsLoss'] },
	{ rate: 'podDropsPerHour', types: ['droppedPod'] },
	{ rate: 'stationFaultsPerHour', types: ['stationDown'] }
];

export const faultRef = (f: Fault): EntityRef => ({ kind: 'fault', id: f.id });

/** The entity a fault targets, if it still exists. */
export function targetOf(state: SimState, ref: EntityRef): FaultTarget | undefined {
	const { world } = state;
	if (ref.kind === 'robot') return get(world.robot, ref.id);
	if (ref.kind === 'pod') return get(world.pod, ref.id);
	if (ref.kind === 'station') return get(world.station, ref.id);
	return undefined;
}

/** Why `type` can't hit `target` now, or null if it can: the catalog's target kind, then the type's own rule. */
export function faultProblem(state: SimState, type: FaultType, target: EntityRef): string | null {
	const spec = FAULT_CATALOG[type];
	if (target.kind !== spec.target) return `${spec.label} hits a ${spec.target}, not a ${target.kind}`;
	const entity = targetOf(state, target);
	if (!entity) return `there is no ${target.kind} ${target.id}`;
	if ('kind' in entity) {
		const allowed = spec.stations ?? ['pick'];
		if (!allowed.includes(entity.kind)) {
			// Name only the kinds this floor has, so a tote floor still says "a pick station".
			const here = allowed.filter((k) => rows(state.world.station).some((s) => s.kind === k));
			const hits = (here.length > 0 ? here : allowed).map(stationName).join(' or ');
			return `${spec.label} hits ${article(hits)} ${hits} station, not ${article(stationName(entity.kind))} ${stationName(entity.kind)} station`;
		}
	}
	// Item faults queue up on a station; every other fault takes its target over, one at a time.
	if (!ITEM_FAULTS.has(type) && entity.faultId !== null) return `${target.kind} ${target.id} already has a fault`;
	return handler(type).problem?.(state, entity) ?? null;
}

/** Records a fault to take effect at `startTick` (the current tick for one injected now). */
export function addFault(state: SimState, type: FaultType, target: EntityRef, startTick: number, source: Fault['source']): Fault {
	return insert(state.world.fault, {
		type,
		target: { kind: target.kind, id: target.id },
		source,
		phase: 'scheduled',
		startTick,
		detectedTick: null,
		recoveringTick: null,
		resolvedTick: null,
		cancelled: false,
		technicianId: null,
		repairDue: null,
		orderId: null,
		cell: null
	});
}

const refs = (f: Fault, ...more: EntityRef[]): EntityRef[] => [faultRef(f), f.target, ...more];

const STATION_NAMES: Partial<Record<Station['kind'], string>> = { depal: 'depalletizer', pal: 'palletizer' };
const stationName = (kind: Station['kind']): string => STATION_NAMES[kind] ?? kind;
const article = (word: string): string => (/^[aeiou]/.test(word) ? 'an' : 'a');

/**
 * The system has noticed `fault`. One fixed without a technician starts its recovery now, unless
 * a process (the problem-solve desk) starts it later.
 */
export function detectFault(ctx: SystemContext, fault: Fault): void {
	if (fault.phase !== 'active') return;
	fault.phase = 'detected';
	fault.detectedTick = ctx.now;
	emit(ctx, 'FaultDetected', refs(fault), { fault: fault.type });
	const h = handler(fault.type);
	h.onDetected?.(ctx, fault);
	const spec = FAULT_CATALOG[fault.type];
	if (spec.technician) return;
	const ms = h.recoveryMs ? h.recoveryMs(ctx.state, fault) : spec.repairMs;
	if (ms !== null) startRecovery(ctx, fault, ms);
}

/** Starts a fault on `target` now, from outside the faults system; undefined if it can't hit it. */
export function raiseFault(ctx: SystemContext, type: FaultType, target: EntityRef, source: Fault['source']): Fault | undefined {
	if (faultProblem(ctx.state, type, target) !== null) return undefined;
	const fault = addFault(ctx.state, type, target, ctx.now, source);
	activate(ctx, fault);
	return fault;
}

/** The oldest item fault waiting to spoil the next pick at `stationId`, if any. */
export function takeItemFault(state: SimState, stationId: number): Fault | undefined {
	return rows(state.world.fault).find(
		(f) => ITEM_FAULTS.has(f.type) && f.phase === 'active' && f.orderId === null && f.target.kind === 'station' && f.target.id === stationId
	);
}

/** The grasp fault waiting on `station`'s arm, if it hasn't shown yet. */
export function pendingGraspFault(state: SimState, station: Station): Fault | undefined {
	const f = station.faultId === null ? undefined : get(state.world.fault, station.faultId);
	return f?.type === 'graspFailure' && f.phase === 'active' ? f : undefined;
}

/**
 * The faults that spoiled `orderId`'s picks, are not resolved yet, and are the order's to fix: the
 * desk and the order's shipping end them. One that needs a technician (an arm's grasp failure) is
 * left to its repair.
 */
export function orderFaults(state: SimState, orderId: number): Fault[] {
	return rows(state.world.fault).filter((f) => f.orderId === orderId && f.phase !== 'resolved' && !FAULT_CATALOG[f.type].technician);
}

/**
 * A pick found a bin on `podId` holding fewer units than it booked: notice the pod's inventory
 * discrepancy, or raise one for drift with no known cause, so a cycle count corrects the records.
 */
export function noticeShortBin(ctx: SystemContext, podId: number): void {
	const pod = get(ctx.state.world.pod, podId);
	if (!pod) return;
	if (pod.faultId !== null) {
		const f = get(ctx.state.world.fault, pod.faultId);
		if (f?.type === 'inventoryDiscrepancy') detectFault(ctx, f);
		return;
	}
	const f = raiseFault(ctx, 'inventoryDiscrepancy', { kind: 'pod', id: podId }, 'system');
	// A pod with nothing left on it can't hold a fault; count it on the spot.
	if (f) detectFault(ctx, f);
	else cycleCount(ctx, podId);
}

/** Repair of `fault` starts: it is resolved after `repairMs`, or by the process handling it if `repairMs` is null. */
export function startRecovery(ctx: SystemContext, fault: Fault, repairMs: number | null): void {
	if (fault.phase !== 'detected') return;
	fault.phase = 'recovering';
	fault.recoveringTick = ctx.now;
	// A deadline already set (by `resolveFault`) stands.
	if (repairMs !== null && fault.repairDue === null) fault.repairDue = ctx.now + ticksFor(repairMs, ctx.state.clock.tickMs);
	const tech = fault.technicianId === null ? [] : [{ kind: 'technician' as const, id: fault.technicianId }];
	emit(ctx, 'FaultRecovering', refs(fault, ...tech), { fault: fault.type });
}

/**
 * Ends `fault`: undoes its effect, frees its target and sends its technician home. One ended
 * before anyone noticed it is marked cancelled and left out of repair times.
 */
export function resolveFault(ctx: SystemContext, fault: Fault): void {
	if (fault.phase === 'resolved') return;
	const tookEffect = fault.phase !== 'scheduled';
	fault.cancelled = fault.detectedTick === null;
	fault.phase = 'resolved';
	fault.resolvedTick = ctx.now;
	fault.repairDue = null;
	if (tookEffect) handler(fault.type).recover?.(ctx, fault);
	const target = targetOf(ctx.state, fault.target);
	if (target && target.faultId === fault.id) target.faultId = null;
	const tech = fault.technicianId === null ? undefined : get(ctx.state.world.technician, fault.technicianId);
	if (tech) sendHome(ctx, tech);
	emit(ctx, 'FaultResolved', refs(fault, ...(tech ? [{ kind: 'technician' as const, id: tech.id }] : [])), {
		fault: fault.type,
		cancelled: fault.cancelled
	});
}

/** Where a technician is: the cell nearest their point along the straight line of their walk (as the scene draws it). */
export function techCell(t: Technician, now: number): Cell {
	if (now >= t.arriveTick) return t.to;
	const span = t.arriveTick - t.departTick;
	if (span <= 0 || now <= t.departTick) return t.from;
	const f = (now - t.departTick) / span;
	return { x: t.from.x + Math.round((t.to.x - t.from.x) * f), z: t.from.z + Math.round((t.to.z - t.from.z) * f) };
}

function walkTicks(state: SimState, a: Cell, b: Cell): number {
	const metres = (Math.abs(a.x - b.x) + Math.abs(a.z - b.z)) * (state.layout?.cellSize ?? 1);
	return ticksFor((metres / TECH_SPEED) * 1000, state.clock.tickMs);
}

function walk(ctx: SystemContext, tech: Technician, to: Cell): void {
	const from = techCell(tech, ctx.now);
	tech.from = from;
	tech.to = { x: to.x, z: to.z };
	tech.departTick = ctx.now;
	tech.arriveTick = ctx.now + walkTicks(ctx.state, from, to);
}

function sendHome(ctx: SystemContext, tech: Technician): void {
	tech.faultId = null;
	walk(ctx, tech, tech.home);
}

/** Where a technician goes to fix `fault`. */
export function siteOf(state: SimState, fault: Fault): Cell {
	const custom = handler(fault.type).site?.(state, fault);
	if (custom) return custom;
	if (fault.cell) return fault.cell;
	const target = targetOf(state, fault.target);
	return target?.cell ?? { x: 0, z: 0 };
}

function activate(ctx: SystemContext, fault: Fault): void {
	const problem = faultProblem(ctx.state, fault.type, fault.target);
	if (problem !== null) {
		// Its target changed since it was scheduled (gone, or busy with another fault): it never happens.
		resolveFault(ctx, fault);
		return;
	}
	fault.phase = 'active';
	fault.startTick = ctx.now;
	const target = targetOf(ctx.state, fault.target) as FaultTarget;
	if (!ITEM_FAULTS.has(fault.type)) target.faultId = fault.id;
	emit(ctx, 'FaultInjected', refs(fault), { fault: fault.type, source: fault.source });
	handler(fault.type).apply?.(ctx, fault);
}

/** Draws background faults: one chance per tick per rate, skipped when the rate is 0. */
function drawBackground(ctx: SystemContext): void {
	const { state, now } = ctx;
	for (const { rate, types } of BACKGROUND) {
		const perHour = state.settings[rate] as number;
		if (perHour <= 0) continue;
		const rng = stream(state, 'faults');
		if (!rng.chance(Math.min(1, (perHour * state.clock.tickMs) / 3_600_000))) continue;
		const type = types[rng.int(0, types.length - 1)] as FaultType;
		const kind = FAULT_CATALOG[type].target;
		const candidates = rows(state.world[kind] as Table<FaultTarget>).filter((e) => faultProblem(state, type, { kind, id: e.id }) === null);
		if (candidates.length === 0) continue;
		const target = candidates[rng.int(0, candidates.length - 1)] as FaultTarget;
		addFault(state, type, { kind, id: target.id }, now, 'random');
	}
}

export function faults(ctx: SystemContext): void {
	const { state, now } = ctx;
	const { world } = state;
	drawBackground(ctx);
	const live = () => rows(world.fault).filter((f) => f.phase !== 'resolved');

	// A scheduled fault resolved before it came due never takes effect; the resolve loop cancels it.
	for (const fault of live()) if (fault.phase === 'scheduled' && fault.startTick <= now && fault.repairDue === null) activate(ctx, fault);

	const detectAfter = ticksFor(state.settings.faultDetectMs, state.clock.tickMs);
	for (const fault of live()) {
		if (fault.phase !== 'active') continue;
		const detect = handler(fault.type).detect;
		if (detect ? detect(ctx, fault) : now - fault.startTick >= detectAfter) detectFault(ctx, fault);
	}

	// Technicians: arrivals start their repair; then free technicians go to waiting faults, oldest first, nearest first.
	for (const tech of rows(world.technician)) {
		const fault = tech.faultId === null ? undefined : get(world.fault, tech.faultId);
		if (fault?.phase === 'detected' && now >= tech.arriveTick) startRecovery(ctx, fault, FAULT_CATALOG[fault.type].repairMs);
	}
	for (const fault of live()) {
		if (fault.phase !== 'detected' || fault.technicianId !== null || !FAULT_CATALOG[fault.type].technician) continue;
		const site = siteOf(state, fault);
		const free = rows(world.technician).filter((t) => t.faultId === null);
		if (free.length === 0) break;
		const distance = (t: Technician) => {
			const c = techCell(t, now);
			return Math.abs(c.x - site.x) + Math.abs(c.z - site.z);
		};
		const tech = free.reduce((best, t) => (distance(t) < distance(best) ? t : best));
		tech.faultId = fault.id;
		fault.technicianId = tech.id;
		walk(ctx, tech, site);
		emit(ctx, 'TechnicianDispatched', [faultRef(fault), { kind: 'technician', id: tech.id }, fault.target], {
			fault: fault.type,
			arriveTick: tech.arriveTick
		});
		// Already there (a repair at the technician's own spot): start at once.
		if (tech.arriveTick <= now) startRecovery(ctx, fault, FAULT_CATALOG[fault.type].repairMs);
	}

	for (const fault of live()) if (fault.repairDue !== null && fault.repairDue <= now) resolveFault(ctx, fault);
}
