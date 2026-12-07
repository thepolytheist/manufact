/**
 * The fault catalog: every fault type, what it can hit, and how it is fixed. The faults system
 * (faults/index.ts) runs each fault through its life, injected → detected → recovering → resolved,
 * and each type's handler (faults/handlers.ts) says what it does to the world at each step.
 */
import type { EntityKind, FaultType, StationKind } from '../model';

export interface FaultSpec {
	/** The kind of entity it hits. */
	target: Extract<EntityKind, 'robot' | 'pod' | 'station'>;
	/** Short name for people. */
	label: string;
	/** What it does, for people. */
	description: string;
	/** Needs a technician on site; otherwise it recovers by itself or through a process (the desk, a cycle count). */
	technician: boolean;
	/** Hands-on repair time once someone is there (or self-recovery time), ms. */
	repairMs: number;
	/** Station faults: the kinds of station it can hit (pick stations when left out). */
	stations?: readonly StationKind[];
}

export const FAULT_CATALOG: Readonly<Record<FaultType, FaultSpec>> = {
	robotStall: {
		target: 'robot',
		label: 'Motor stall',
		description: 'A drive motor fails: the robot stops when it next comes to rest and waits for a technician.',
		technician: true,
		repairMs: 120_000
	},
	localizationLoss: {
		target: 'robot',
		label: 'Localization loss',
		description: 'The robot loses track of where it is: it stops when it next comes to rest until a technician re-homes it.',
		technician: true,
		repairMs: 180_000
	},
	slowRobot: {
		target: 'robot',
		label: 'Slow robot',
		description: 'A worn drive: the robot runs at 40 % of its top speed until it is serviced.',
		technician: true,
		repairMs: 240_000
	},
	batteryFault: {
		target: 'robot',
		label: 'Battery fault',
		description: 'A failing battery drains eight times as fast until a technician swaps it.',
		technician: true,
		repairMs: 300_000
	},
	commsLoss: {
		target: 'robot',
		label: 'Comms loss',
		description: 'The robot drops off the network: it stops when it next comes to rest, then reboots by itself.',
		technician: false,
		repairMs: 60_000
	},
	droppedPod: {
		target: 'pod',
		label: 'Dropped pod',
		description: 'A carried pod falls off its robot and blocks the cell until a technician puts it back home.',
		technician: true,
		repairMs: 180_000
	},
	inventoryDiscrepancy: {
		target: 'pod',
		label: 'Inventory discrepancy',
		description: 'Units go missing from a bin while the system still counts them; a short pick starts a cycle count.',
		technician: false,
		repairMs: 0
	},
	stationDown: {
		target: 'station',
		label: 'Station down',
		description:
			"A pick station, depalletizer or palletizer goes out of service until it is repaired. A pick station's orders and pod trips move to another station meanwhile.",
		technician: true,
		repairMs: 300_000,
		stations: ['pick', 'depal', 'pal']
	},
	graspFailure: {
		target: 'station',
		label: 'Arm grasp failure',
		description: 'An arm station fails every grasp of its next pick; the station then goes down until the arm is recalibrated.',
		technician: true,
		repairMs: 240_000
	},
	mispick: {
		target: 'station',
		label: 'Mispick',
		description: 'The next pick at the station takes units from the wrong bin; pack verification catches it.',
		technician: false,
		repairMs: 0
	},
	wrongQuantity: {
		target: 'station',
		label: 'Wrong quantity',
		description: 'The next pick at the station puts one unit too many or too few in the tote; pack verification catches it.',
		technician: false,
		repairMs: 0
	},
	mislabeledItem: {
		target: 'station',
		label: 'Mislabeled item',
		description: "The next item picked at the station carries a label that doesn't match its SKU; the pack scan catches it.",
		technician: false,
		repairMs: 0
	},
	conveyorJam: {
		target: 'station',
		label: 'Conveyor jam',
		description: 'The case conveyor jams: no case moves on or off it until a technician clears it.',
		technician: true,
		repairMs: 150_000,
		stations: ['conveyor']
	},
	damagedCase: {
		target: 'station',
		label: 'Damaged case',
		description: "The next case a palletizer scans is damaged: it is written off, and the order's line takes another from the buffer.",
		technician: false,
		repairMs: 0,
		stations: ['pal']
	}
};

export const FAULT_TYPES: readonly FaultType[] = Object.keys(FAULT_CATALOG) as FaultType[];

/** Faults that act on a pick station's next pick, queued per station rather than taking the station over. */
export const ITEM_FAULTS: ReadonlySet<FaultType> = new Set<FaultType>(['mispick', 'wrongQuantity', 'mislabeledItem', 'damagedCase']);

/** The fault types that can hit an entity of `kind`. */
export function faultsFor(kind: EntityKind): FaultType[] {
	return FAULT_TYPES.filter((t) => FAULT_CATALOG[t].target === kind);
}
