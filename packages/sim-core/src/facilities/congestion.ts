/**
 * The congestion demo: a floor packed with robots, for watching the planner work in extreme
 * congestion. Every open cell but `freeCells` holds a robot at the start. The primary robot (the
 * lowest ID) shuttles west and east along the middle row between the chargers at its ends; every
 * other robot shuttles north and south, each time to a random charger on the far side. On arrival
 * a robot pauses for `dwellMs`, then sets off again. There are no orders, pods or batteries to
 * look after: chargers are only the ends of trips. Faults are not part of the demo: fault commands
 * are refused.
 *
 * The planner, motion and deadlock recovery are the shared ones, unchanged. The facility keeps
 * planning metrics (`Metrics.planning`): what the planner did, how long robots waited and how much
 * longer trips took than they would alone on an empty floor.
 */
import type { CongestionFloor, Layout } from '@manufact/layouts';
import type { FacilityModule, System } from '../facility';
import type { SimState } from '../index';
import { stream } from '../index';
import { createMetrics, createPlanningMetrics, type PlanningMetrics, recordMetrics } from '../metrics';
import { type Cell, CONGESTION_ENTITY_KINDS, type Robot, type Task, type World } from '../model';
import { EMPTY } from '../nav/graph';
import { CooperativeAStar } from '../nav/planner';
import { Reservations } from '../nav/reservations';
import { kinematicsFrom, ticksFor } from '../robots/kinematics';
import { CONGESTION_SETTING_KEYS, congestionSettings, DEFAULT_CONGESTION_SETTINGS, SETTING_KEYS, type SimSettings } from '../settings';
import { get, insert, rows } from '../store';
import { assignNew, at, completeTask, type SystemContext, taskOf } from '../systems/context';
import { resolveDeadlocks } from '../systems/deadlock';
import { move } from '../systems/motion';
import { planPaths } from '../systems/planning';

/** The settings a congestion floor reads: how robots move, plus its own. */
const READS: ReadonlySet<keyof SimSettings> = new Set<keyof SimSettings>(['maxSpeed', 'accel', 'turnMs']);

/** Engine defaults a congestion floor changes: no battery drain (chargers are only trip ends). */
export const CONGESTION_DEFAULTS: Partial<SimSettings> = {
	drainPerMeter: 0,
	drainPerLift: 0,
	idleDrainPerHour: 0,
	...DEFAULT_CONGESTION_SETTINGS
};

/** The floor's parts; throws if the layout isn't a congestion floor. */
const floorOf = (layout: Layout): CongestionFloor => {
	if (!layout.congestion) throw new Error('layout is not a congestion floor');
	return layout.congestion;
};

/** The primary robot: the lowest ID, so it also plans first each tick. */
export const primaryRobot = (world: World): Robot | undefined => rows(world.robot)[0];

/** Which side of the floor a charger (by its index in `Layout.chargers`) is on. */
type Side = 'north' | 'south' | 'west' | 'east';

function sideOf(floor: CongestionFloor, index: number): Side {
	if (index === floor.west) return 'west';
	if (index === floor.east) return 'east';
	return floor.north.includes(index) ? 'north' : 'south';
}

// --- Seeding -------------------------------------------------------------------------------------

function seedProblem(layout: Layout): { key: null; problem: string } | null {
	return layout.congestion ? null : { key: null, problem: 'layout is not a congestion floor' };
}

function seed(state: SimState, layout: Layout, rngFor: (name: string) => ReturnType<typeof stream>): void {
	const floor = floorOf(layout);
	const { world, settings } = state;
	// Charger ids follow `Layout.chargers`, so charger id - 1 is the charger's index there.
	for (const cell of layout.chargers) insert(world.charger, { cell, robotId: null });
	// The free cells: `freeCells` distinct open cells, drawn at random.
	const open: Cell[] = [];
	layout.zones.forEach((zone, i) => {
		if (zone === 'storage') open.push({ x: i % layout.width, z: Math.floor(i / layout.width) });
	});
	const rng = rngFor('congestion.free');
	const free = new Set<number>();
	while (free.size < floor.freeCells) free.add(rng.int(0, open.length - 1));
	const robot = (cell: Cell, heading: Robot['heading']) =>
		insert(world.robot, {
			cell,
			heading,
			state: 'idle',
			battery: 1,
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
	// The primary first, on the west end of its row facing east; then the crowd, in row-major order, facing north.
	robot(layout.chargers[floor.west] as Cell, 1);
	open.forEach((cell, i) => {
		if (!free.has(i)) robot(cell, 0);
	});
}

// --- Systems -------------------------------------------------------------------------------------

const ctxRng = (ctx: SystemContext) => stream(ctx.state, 'congestion.goals');

/** Ticks a trip from `robot`'s cell and heading to `goal` would take alone on an empty floor. */
const lonePlanner = new CooperativeAStar();
function freeFlowTicks(ctx: SystemContext, robot: Robot, goal: Cell): number {
	const plan = lonePlanner.plan(
		{ robotId: robot.id, from: robot.cell, heading: robot.heading, now: 0, goals: [goal], mode: EMPTY, kin: robot.kin },
		{ layout: ctx.layout, reservations: new Reservations(ctx.layout), tickMs: ctx.state.clock.tickMs }
	);
	return plan ? plan.end : 0;
}

/** Gives `robot` its next trip: to a charger on `side`, at random among that side's. */
function startTrip(ctx: SystemContext, robot: Robot, side: Side): void {
	const floor = floorOf(ctx.layout);
	const options = side === 'north' ? floor.north : side === 'south' ? floor.south : [side === 'west' ? floor.west : floor.east];
	const index = options.length === 1 ? (options[0] as number) : (options[ctxRng(ctx).int(0, options.length - 1)] as number);
	const goal = ctx.layout.chargers[index] as Cell;
	assignNew(ctx, robot, 'shuttle', { phase: 'toCharger', chargerId: index + 1, freeFlowTicks: freeFlowTicks(ctx, robot, goal) });
}

/** Records a finished trip in the planning metrics. */
function countTrip(ctx: SystemContext, robot: Robot, task: Task): void {
	const p = ctx.state.metrics.planning as PlanningMetrics;
	const took = ctx.now - task.createdTick;
	const alone = task.freeFlowTicks ?? 0;
	p.trips++;
	p.tripTicks += took;
	p.freeFlowTicks += alone;
	p.tripMax = Math.max(p.tripMax, took);
	if (robot.id === primaryRobot(ctx.state.world)?.id) {
		p.primaryTrips++;
		p.primaryTripTicks += took;
		p.primaryFreeFlowTicks += alone;
		p.primaryTripMax = Math.max(p.primaryTripMax, took);
	}
}

/**
 * Keeps every robot on a trip. A robot at rest on its goal charger starts its pause; once the pause
 * is over its trip is done and it sets off for the far side. A robot with no trip (at the start, or
 * after a fault took its task) gets one: the primary to the far end of its row, the others to a
 * random side, or the far side of the charger they are on.
 */
export const shuttle: System = (ctx) => {
	const { world } = ctx.state;
	const floor = floorOf(ctx.layout);
	const dwell = ticksFor(congestionSettings(ctx.state.settings).dwellMs, ctx.state.clock.tickMs);
	const primary = primaryRobot(world);
	for (const robot of rows(world.robot)) {
		if (robot.state === 'faulted' || robot.plan !== null) continue;
		const task = taskOf(ctx, robot);
		if (task?.kind === 'shuttle' && task.chargerId !== null) {
			const charger = get(world.charger, task.chargerId);
			if (task.phase === 'toCharger' && charger && at(robot.cell, charger.cell)) {
				countTrip(ctx, robot, task);
				task.phase = 'charging';
				robot.busyUntil = ctx.now + dwell;
			}
			if (task.phase !== 'charging' || (robot.busyUntil ?? 0) > ctx.now) continue;
			robot.busyUntil = null;
			completeTask(ctx, robot, task);
			const side = sideOf(floor, task.chargerId - 1);
			const next: Side = { north: 'south', south: 'north', west: 'east', east: 'west' }[side] as Side;
			startTrip(ctx, robot, next);
			continue;
		}
		if (task) continue;
		if (robot.id === primary?.id) {
			const atEast = at(robot.cell, ctx.layout.chargers[floor.east] as Cell);
			startTrip(ctx, robot, atEast ? 'west' : 'east');
		} else {
			const on = ctx.layout.chargers.findIndex((c) => at(c, robot.cell));
			const side = on >= 0 ? sideOf(floor, on) : null;
			startTrip(ctx, robot, side === 'north' ? 'south' : side === 'south' ? 'north' : ctxRng(ctx).int(0, 1) === 0 ? 'north' : 'south');
		}
	}
};

/** Updates the shared metrics, and the planning ones from the robots' states and this tick's events. */
function recordCongestion(ctx: SystemContext, events: Parameters<FacilityModule['recordMetrics']>[1]): void {
	const p = ctx.state.metrics.planning as PlanningMetrics;
	for (const e of events) {
		if (e.type === 'RobotStuck') p.stuck++;
		else if (e.type === 'DeadlockDetected') p.deadlocks++;
		else if (e.type === 'RobotYielded') p.yields++;
	}
	const primary = primaryRobot(ctx.state.world);
	for (const robot of rows(ctx.state.world.robot)) {
		p.robotTicks++;
		if (robot.state !== 'waiting') continue;
		p.waitingTicks++;
		if (robot.id === primary?.id) p.primaryWaitingTicks++;
	}
	recordMetrics(ctx, events, new Set());
}

export const congestion: FacilityModule = {
	kind: 'congestion',
	name: 'Congestion demo',
	entityKinds: CONGESTION_ENTITY_KINDS,
	settingKeys: [...SETTING_KEYS.filter((k) => READS.has(k)), ...CONGESTION_SETTING_KEYS],
	defaultSettings: CONGESTION_DEFAULTS,
	seedProblem,
	seed,
	createMetrics: () => ({ ...createMetrics([]), planning: createPlanningMetrics() }),
	systems: [shuttle, planPaths, resolveDeadlocks, move],
	// No faults system runs here, so fault commands are refused rather than recorded and never acted on.
	faults: false,
	recordMetrics: recordCongestion
};
