/**
 * Plain helpers for the fault UI: which faults the panel lists, how a fault's step reads, and
 * which entity kinds take faults. Kept out of the components so they are tested without a DOM.
 */
import type { FaultView } from '@manufact/protocol';
import { type EntityKind, FAULT_CATALOG, faultsFor } from '@manufact/sim-core';

/** Entity kinds the inspector offers faults for. */
export const FAULT_TARGETS: readonly EntityKind[] = ['robot', 'pod', 'station'];

/** Every fault type the inspector's menus offer, over all target kinds. */
export const injectableTypes = () => FAULT_TARGETS.flatMap((k) => faultsFor(k));

/** Resolved faults the panel keeps listing under the active ones. */
export const RECENT_RESOLVED = 20;

/** Active faults oldest first, then the most recently resolved, newest first. */
export function panelFaults(
	faults: ReadonlyMap<number, FaultView>,
	recent = RECENT_RESOLVED
): { active: FaultView[]; resolved: FaultView[] } {
	const active: FaultView[] = [];
	const resolved: FaultView[] = [];
	for (const f of faults.values()) {
		if (f.phase === 'scheduled') continue;
		(f.phase === 'resolved' ? resolved : active).push(f);
	}
	active.sort((a, b) => a.startTick - b.startTick || a.id - b.id);
	resolved.sort((a, b) => (b.resolvedTick ?? 0) - (a.resolvedTick ?? 0) || b.id - a.id);
	return { active, resolved: resolved.slice(0, recent) };
}

/** Where a fault is, in words. */
export function phaseText(f: FaultView): string {
	const spec = FAULT_CATALOG[f.type];
	switch (f.phase) {
		case 'scheduled':
			return 'scheduled';
		case 'active':
			return 'not noticed yet';
		case 'detected':
			return spec.technician ? (f.technicianId === null ? 'waiting for a technician' : 'technician on the way') : 'noticed';
		case 'recovering':
			if (spec.technician) return 'being repaired';
			if (f.type === 'inventoryDiscrepancy') return 'cycle count';
			if (f.orderId !== null) return 'at the problem-solve desk';
			return 'recovering';
		case 'resolved':
			return f.cancelled ? 'cancelled' : 'resolved';
	}
}

/** How long it has been in effect (to now, or to when it was resolved), in ticks. */
export const faultAge = (f: FaultView, now: number): number => (f.resolvedTick ?? now) - f.startTick;
