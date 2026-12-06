/**
 * The hooks a fault type implements: what it does to the world as it moves through its life. The
 * faults system (faults/index.ts) holds the map from type to hooks; a hook a type leaves out gets
 * the default (no effect, noticed `faultDetectMs` after it starts, nothing to undo).
 */
import type { Cell } from '@manufact/layouts';
import type { SimState } from '../index';
import type { Fault, Pod, Robot, Station } from '../model';
import type { SystemContext } from '../systems/context';

export type FaultTarget = Robot | Pod | Station;

export interface FaultHandler {
	/** Why the fault can't start on `target` now, or null if it can. Checked when injected and again when it takes effect. */
	problem?(state: SimState, target: FaultTarget): string | null;
	/** It takes effect. */
	apply?(ctx: SystemContext, fault: Fault): void;
	/** Each tick while active: true once the system notices. Default: `faultDetectMs` after it took effect. */
	detect?(ctx: SystemContext, fault: Fault): boolean;
	/** The system has noticed. */
	onDetected?(ctx: SystemContext, fault: Fault): void;
	/**
	 * For a fault fixed without a technician: how long its recovery takes once noticed, ms, or null
	 * if a process (the problem-solve desk) starts it. Default: the catalog's `repairMs`.
	 */
	recoveryMs?(state: SimState, fault: Fault): number | null;
	/** The repair is done (or it was resolved by hand): undo the effect. */
	recover?(ctx: SystemContext, fault: Fault): void;
	/** Where a technician goes; default the target's own cell. */
	site?(state: SimState, fault: Fault): Cell;
}
