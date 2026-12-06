import type { FaultView } from '@manufact/protocol';
import { FAULT_TYPES } from '@manufact/sim-core';
import { describe, expect, it } from 'vitest';
import { injectableTypes, panelFaults, phaseText } from './faults';

const fault = (id: number, over: Partial<FaultView> = {}): FaultView => ({
	id,
	type: 'robotStall',
	source: 'manual',
	phase: 'active',
	target: { kind: 'robot', id: 1 },
	startTick: id * 10,
	detectedTick: null,
	recoveringTick: null,
	resolvedTick: null,
	cancelled: false,
	technicianId: null,
	orderId: null,
	cell: null,
	...over
});

describe('fault UI helpers', () => {
	it('offers every catalog fault in some inspector menu', () => {
		expect([...injectableTypes()].sort()).toEqual([...FAULT_TYPES].sort());
	});

	it('lists active faults oldest first, then recently resolved newest first', () => {
		const faults = new Map(
			[
				fault(1, { phase: 'resolved', resolvedTick: 50 }),
				fault(2, { phase: 'detected' }),
				fault(3, { phase: 'resolved', resolvedTick: 90 }),
				fault(4, { phase: 'active', startTick: 5 }),
				fault(5, { phase: 'scheduled' })
			].map((f) => [f.id, f])
		);
		const { active, resolved } = panelFaults(faults);
		expect(active.map((f) => f.id)).toEqual([4, 2]);
		expect(resolved.map((f) => f.id)).toEqual([3, 1]);
		expect(panelFaults(faults, 1).resolved.map((f) => f.id)).toEqual([3]);
	});

	it('says where a fault is', () => {
		expect(phaseText(fault(1, { phase: 'detected' }))).toBe('waiting for a technician');
		expect(phaseText(fault(1, { phase: 'detected', technicianId: 2 }))).toBe('technician on the way');
		expect(phaseText(fault(1, { type: 'mislabeledItem', phase: 'recovering', orderId: 4 }))).toBe('at the problem-solve desk');
		expect(phaseText(fault(1, { type: 'inventoryDiscrepancy', phase: 'recovering' }))).toBe('cycle count');
		expect(phaseText(fault(1, { phase: 'resolved', cancelled: true }))).toBe('cancelled');
	});
});
