/**
 * Commands: the only way outside input (UI actions, fault injections, settings changes) changes
 * a run. They queue up and are applied at the next tick boundary, and each applied command is
 * recorded with its tick, so seed + command log replays the run exactly.
 */
import type { EntityKind, EntityRef, FaultType, Picker } from './model';
import { ENTITY_KINDS } from './model';

/** Settings that may change mid-run. World-shaping settings (fleet size, catalog) apply only at the start. */
export interface RuntimeSettings {
	picker: Picker;
	pickers: Picker[];
}

export type SimCommand =
	| { type: 'pause' }
	| { type: 'resume' }
	| { type: 'setSpeed'; speed: number }
	| { type: 'updateSettings'; settings: Partial<RuntimeSettings> }
	/** Records a fault against an entity. Faults have no effect on the world until M5. */
	| { type: 'injectFault'; fault: FaultType; target: EntityRef | null };

export type SimCommandType = SimCommand['type'];

/** An applied command and the tick boundary it was applied at. */
export interface CommandRecord {
	tick: number;
	/** Order of application, from 0 across the whole run. */
	seq: number;
	command: SimCommand;
}

const FAULT_TYPES: ReadonlySet<string> = new Set<FaultType>([
	'robotStall',
	'localizationLoss',
	'slowRobot',
	'batteryFault',
	'droppedPod',
	'commsLoss',
	'stationDown',
	'graspFailure',
	'mispick',
	'wrongQuantity',
	'mislabeledItem',
	'inventoryDiscrepancy'
]);
const PICKERS: ReadonlySet<string> = new Set<Picker>(['human', 'arm']);
const KINDS: ReadonlySet<string> = new Set<EntityKind>(ENTITY_KINDS);

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isPositiveFinite = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v > 0;

function isRef(v: unknown): v is EntityRef {
	return isRecord(v) && typeof v.kind === 'string' && KINDS.has(v.kind) && Number.isInteger(v.id) && (v.id as number) > 0;
}

function isRuntimeSettings(v: unknown): v is Partial<RuntimeSettings> {
	if (!isRecord(v)) return false;
	for (const [key, value] of Object.entries(v)) {
		if (key === 'picker' && !(typeof value === 'string' && PICKERS.has(value))) return false;
		// Array.from visits holes too (as undefined), so sparse arrays are rejected; every() would skip them.
		if (key === 'pickers' && !(Array.isArray(value) && Array.from(value, (p) => typeof p === 'string' && PICKERS.has(p)).every(Boolean))) {
			return false;
		}
		if (key !== 'picker' && key !== 'pickers') return false;
	}
	return true;
}

/** Narrows untrusted input (for example a worker message) to a well-formed SimCommand. */
export function isSimCommand(value: unknown): value is SimCommand {
	if (!isRecord(value)) return false;
	switch (value.type) {
		case 'pause':
		case 'resume':
			return true;
		case 'setSpeed':
			return isPositiveFinite(value.speed);
		case 'updateSettings':
			return isRuntimeSettings(value.settings);
		case 'injectFault':
			return typeof value.fault === 'string' && FAULT_TYPES.has(value.fault) && (value.target === null || isRef(value.target));
		default:
			return false;
	}
}
