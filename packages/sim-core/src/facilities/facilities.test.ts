import { presetLayout } from '@manufact/layouts';
import { describe, expect, it } from 'vitest';
import { createSim, DEFAULT_FACILITY, ENTITY_KINDS, FACILITIES, FACILITY_KINDS, type FacilityKind, facilityOf, restoreSim } from '../index';

describe('facility modules', () => {
	it('has one module per kind, each naming its own kind', () => {
		expect(Object.keys(FACILITIES).sort()).toEqual([...FACILITY_KINDS].sort());
		for (const kind of FACILITY_KINDS) expect(FACILITIES[kind].kind).toBe(kind);
	});

	it('leaves the default facility out of the state, so tote states are as before modules', () => {
		const sim = createSim({ seed: 1, layout: presetLayout('small') });
		expect('facility' in sim.state).toBe(false);
		expect(facilityOf(sim.state).kind).toBe(DEFAULT_FACILITY);
		expect(Object.keys(sim.state.world)).toEqual([...ENTITY_KINDS]);
	});

	it('refuses a facility it does not know, for a new sim and for a snapshot', () => {
		expect(() => createSim({ facility: 'moonBase' as FacilityKind })).toThrow(/unknown facility "moonBase"/);
		expect(() => createSim({ facility: 'toString' as FacilityKind })).toThrow(/unknown facility/);
		const state = { ...createSim({ seed: 1 }).state, facility: 'moonBase' as FacilityKind };
		expect(() => restoreSim(state)).toThrow(/facility "moonBase"/);
	});

	it('runs the tote systems through the module', () => {
		const sim = createSim({ seed: 1, layout: presetLayout('small') });
		sim.step(600);
		expect(sim.state.metrics.ordersCreated).toBeGreaterThan(0);
		expect(FACILITIES.toteG2P.systems.length).toBe(13);
	});
});
