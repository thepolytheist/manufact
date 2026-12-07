/**
 * Commands: the only way outside input (UI actions, fault injections, settings changes) changes
 * a run. They queue up and are applied at the next tick boundary, and each applied command is
 * recorded with its tick, so seed + command log replays the run exactly.
 */

import { isValidSpeed } from './clock';
import { FAULT_TYPES } from './faults/catalog';
import type { EntityKind, EntityRef, FaultType } from './model';
import { ENTITY_KINDS } from './model';
import { type PalletSettings, type RuntimeSettings, runtimeSettingProblem } from './settings';

export type SimCommand =
	| { type: 'pause' }
	| { type: 'resume' }
	| { type: 'setSpeed'; speed: number }
	/** Every pallet setting is runtime too; the facility's own keys are checked when the command is applied. */
	| { type: 'updateSettings'; settings: Partial<RuntimeSettings & PalletSettings> }
	/**
	 * Starts a fault on an entity, now or at tick `atTick`. Refused if the catalog says the fault
	 * can't hit that entity, or the entity already has one (see faults/catalog.ts).
	 */
	| { type: 'injectFault'; fault: FaultType; target: EntityRef; atTick?: number }
	/** Ends a fault now, as if its repair just finished; a scheduled one is cancelled. */
	| { type: 'resolveFault'; faultId: number };

export type SimCommandType = SimCommand['type'];

/** An applied command and the tick boundary it was applied at. */
export interface CommandRecord {
	tick: number;
	/** Order of application, from 0 across the whole run. */
	seq: number;
	command: SimCommand;
}

const FAULTS: ReadonlySet<string> = new Set<string>(FAULT_TYPES);
const KINDS: ReadonlySet<string> = new Set<EntityKind>(ENTITY_KINDS);

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function isRef(v: unknown): v is EntityRef {
	return isRecord(v) && typeof v.kind === 'string' && KINDS.has(v.kind) && Number.isInteger(v.id) && (v.id as number) > 0;
}

function isRuntimeSettings(v: unknown): v is Partial<RuntimeSettings> {
	return isRecord(v) && Object.entries(v).every(([key, value]) => runtimeSettingProblem(key, value) === null);
}

/** Narrows untrusted input (for example a worker message) to a well-formed SimCommand. */
export function isSimCommand(value: unknown): value is SimCommand {
	if (!isRecord(value)) return false;
	switch (value.type) {
		case 'pause':
		case 'resume':
			return true;
		case 'setSpeed':
			return isValidSpeed(value.speed);
		case 'updateSettings':
			return isRuntimeSettings(value.settings);
		case 'injectFault':
			return (
				typeof value.fault === 'string' &&
				FAULTS.has(value.fault) &&
				isRef(value.target) &&
				(value.atTick === undefined || (Number.isSafeInteger(value.atTick) && (value.atTick as number) >= 0))
			);
		case 'resolveFault':
			return Number.isSafeInteger(value.faultId) && (value.faultId as number) > 0;
		default:
			return false;
	}
}
