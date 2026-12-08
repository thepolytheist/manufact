/**
 * A facility module: one kind of warehouse the engine can run. The engine itself (clock, random
 * streams, entity store, command intake, hashing, the grid planner and motion) is shared; a
 * module supplies what makes its floor that kind of warehouse: which entity tables exist, how
 * the world is seeded from the layout, which systems run each tick and in what order, and how
 * the metrics are kept.
 *
 * A run's state names its facility only when it isn't tote G2P, the first and default one, so
 * tote states, and with them their hashes, are the same as before modules existed.
 */
import type { Layout } from '@manufact/layouts';
import type { SimEvent } from './events';
import type { SimState } from './index';
import type { Metrics } from './metrics';
import type { EntityKind, World } from './model';
import type { Rng } from './rng';
import type { SeedProblem } from './seed';
import type { RuntimeSettings, SimSettings } from './settings';
import type { SystemContext } from './systems/context';

/** The kinds of facility the engine can run. */
export type FacilityKind = 'toteG2P' | 'palletShip' | 'congestion';

export const FACILITY_KINDS: readonly FacilityKind[] = ['toteG2P', 'palletShip', 'congestion'];

/** The facility a run is when its state doesn't say. */
export const DEFAULT_FACILITY: FacilityKind = 'toteG2P';

/** One step of a tick: turns the state at `ctx.now` into the state at `ctx.now + 1`. */
export type System = (ctx: SystemContext) => void;

export interface FacilityModule {
	readonly kind: FacilityKind;
	/** A short name for people: "Tote goods-to-person". */
	readonly name: string;
	/** The entity tables a world of this kind has, in the order they are created (it is part of the state). */
	readonly entityKinds: readonly EntityKind[];
	/** The settings this facility reads, and so the ones a scenario for it may set. */
	readonly settingKeys: readonly (keyof SimSettings)[];
	/** Settings this facility starts from in place of the engine's defaults (tote G2P's), before a run's own. */
	readonly defaultSettings?: Partial<SimSettings>;
	/** Why this floor and these settings can't be seeded, or null if they can. Checked before anything is created. */
	seedProblem(layout: Layout, settings: SimSettings): SeedProblem | null;
	/** Fills a new, empty world from the layout. `stream` gives a named random stream (see `stream`). */
	seed(state: SimState, layout: Layout, stream: (name: string) => Rng): void;
	/** The starting metrics for a world (an empty one too, for a sim without a floor). */
	createMetrics(world: World): Metrics;
	/** The systems, in the order they run each tick. */
	readonly systems: readonly System[];
	/** False when the facility doesn't run the faults system: fault commands are then refused. */
	readonly faults?: false;
	/** Updates the metrics at the end of a tick, from the state and that tick's events. */
	recordMetrics(ctx: SystemContext, tickEvents: readonly SimEvent[]): void;
	/** Applies a settings change the facility reflects in its entities (beyond robot kinematics). */
	onSettings?(state: SimState, changed: Partial<RuntimeSettings>): void;
}
