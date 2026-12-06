import { presetLayout } from '@manufact/layouts';
import { describe, expect, it } from 'vitest';
import { createSim, type Sim } from '../index';
import { metricsSummary } from '../metrics';
import { ticksFor } from '../robots/kinematics';
import type { SimSettings } from '../settings';
import { get, rows } from '../store';
import { FAULT_CATALOG, FAULT_TYPES, faultsFor } from './catalog';
import { techCell } from './index';

const layout = presetLayout('small');
const quiet: Partial<SimSettings> = { ordersPerHour: 0 };

const sim = (settings: Partial<SimSettings> = {}) => createSim({ layout, seed: 7, settings: { ...quiet, ...settings } });

/** Steps until `done` holds, failing after `limit` ticks. */
function until(s: Sim, done: () => boolean, limit = 20_000): void {
	for (let i = 0; i < limit; i++) {
		if (done()) return;
		s.step();
	}
	throw new Error('condition not reached');
}

const faultEvents = (s: Sim) => s.events.timeline({ kind: 'fault', id: 1 }).map((e) => e.type);

describe('fault catalog', () => {
	it('lists every fault type once, each for one target kind', () => {
		expect(new Set(FAULT_TYPES).size).toBe(12);
		const all = [...faultsFor('robot'), ...faultsFor('pod'), ...faultsFor('station')];
		expect(all.sort()).toEqual([...FAULT_TYPES].sort());
	});
});

describe('fault lifecycle', () => {
	it('runs a stall from injection to resolution with a technician, and reports its repair time', () => {
		const s = sim();
		s.step(3);
		s.enqueue({ type: 'injectFault', fault: 'robotStall', target: { kind: 'robot', id: 2 } });
		s.step();
		const fault = get(s.state.world.fault, 1);
		expect(fault?.phase).toBe('active');
		until(s, () => fault?.phase === 'resolved');
		expect(faultEvents(s)).toEqual([
			'FaultInjected',
			'RobotStopped',
			'FaultDetected',
			'TechnicianDispatched',
			'FaultRecovering',
			'FaultResolved'
		]);

		const { tickMs } = s.state.clock;
		const dispatched = s.events.ofType('TechnicianDispatched')[0];
		expect(fault?.detectedTick).toBe((fault?.startTick as number) + ticksFor(s.state.settings.faultDetectMs, tickMs));
		expect(fault?.recoveringTick).toBe(dispatched?.arriveTick);
		expect(fault?.resolvedTick).toBe((fault?.recoveringTick as number) + ticksFor(FAULT_CATALOG.robotStall.repairMs, tickMs));
		expect(fault?.cancelled).toBe(false);
		expect(get(s.state.world.robot, 2)?.faultId).toBeNull();

		const tech = get(s.state.world.technician, fault?.technicianId as number);
		expect(tech?.faultId).toBeNull();
		expect(tech?.to).toEqual(tech?.home);

		const minutes = (((fault?.resolvedTick as number) - (fault?.startTick as number)) * tickMs) / 60_000;
		expect(metricsSummary(s.state).faultMttrMinutes).toBe(Math.round(minutes * 10) / 10);
	});

	it('recovers comms loss by itself, with no technician', () => {
		const s = sim();
		s.enqueue({ type: 'injectFault', fault: 'commsLoss', target: { kind: 'robot', id: 1 } });
		s.step();
		const fault = get(s.state.world.fault, 1);
		until(s, () => fault?.phase === 'resolved');
		expect(fault?.technicianId).toBeNull();
		expect(faultEvents(s)).toEqual(['FaultInjected', 'RobotStopped', 'FaultDetected', 'FaultRecovering', 'FaultResolved']);
	});

	it('never applies a scheduled fault resolved in the tick it comes due', () => {
		const s = sim();
		s.enqueue({ type: 'injectFault', fault: 'stationDown', target: { kind: 'station', id: 1 }, atTick: 40 });
		until(s, () => s.state.clock.tick === 40);
		s.enqueue({ type: 'resolveFault', faultId: 1 });
		s.step();
		const fault = get(s.state.world.fault, 1);
		expect(fault?.phase).toBe('resolved');
		expect(fault?.cancelled).toBe(true);
		expect(faultEvents(s)).toEqual(['FaultResolved']);
		expect(get(s.state.world.station, 1)?.faultId).toBeNull();
	});

	it('keeps a manual resolve when the technician arrives in the same tick', () => {
		const s = sim();
		s.enqueue({ type: 'injectFault', fault: 'robotStall', target: { kind: 'robot', id: 2 } });
		const fault = () => get(s.state.world.fault, 1);
		until(s, () => fault()?.technicianId !== null && fault()?.technicianId !== undefined);
		const tech = get(s.state.world.technician, fault()?.technicianId as number);
		const arrive = tech?.arriveTick as number;
		expect(arrive).toBeGreaterThan(s.state.clock.tick);
		until(s, () => s.state.clock.tick === arrive);
		s.enqueue({ type: 'resolveFault', faultId: 1 });
		s.step();
		expect(fault()?.phase).toBe('resolved');
		expect(fault()?.resolvedTick).toBe(arrive);
	});

	it('places a walking technician along their way, so a returning one is sent from where they are', () => {
		const t = { id: 1, home: { x: 0, z: 0 }, faultId: null, from: { x: 12, z: 0 }, to: { x: 0, z: 0 }, departTick: 0, arriveTick: 100 };
		expect(techCell(t, 0)).toEqual({ x: 12, z: 0 });
		expect(techCell(t, 50)).toEqual({ x: 6, z: 0 });
		expect(techCell(t, 100)).toEqual({ x: 0, z: 0 });
		expect(techCell(t, 150)).toEqual({ x: 0, z: 0 });
	});

	it('starts a scheduled fault at its tick', () => {
		const s = sim();
		s.enqueue({ type: 'injectFault', fault: 'stationDown', target: { kind: 'station', id: 1 }, atTick: 40 });
		s.step(40);
		const fault = get(s.state.world.fault, 1);
		expect(fault).toMatchObject({ phase: 'scheduled', source: 'scheduled', startTick: 40 });
		expect(get(s.state.world.station, 1)?.faultId).toBeNull();
		s.step();
		expect(fault?.phase).toBe('detected'); // A down station is noticed at once.
		expect(get(s.state.world.station, 1)?.faultId).toBe(1);
		expect(s.events.ofType('FaultInjected')[0]?.tick).toBe(41);
	});

	it('resolves a fault by hand, and cancels one that has not started', () => {
		const s = sim();
		s.enqueue({ type: 'injectFault', fault: 'robotStall', target: { kind: 'robot', id: 1 } });
		s.enqueue({ type: 'injectFault', fault: 'robotStall', target: { kind: 'robot', id: 2 }, atTick: 500 });
		s.step(100);
		s.enqueue({ type: 'resolveFault', faultId: 1 });
		s.enqueue({ type: 'resolveFault', faultId: 2 });
		s.step();
		const [first, second] = rows(s.state.world.fault);
		expect(first).toMatchObject({ phase: 'resolved', resolvedTick: 100, cancelled: false });
		expect(second).toMatchObject({ phase: 'resolved', cancelled: true });
		expect(s.events.ofType('FaultInjected')).toHaveLength(1);
		expect(get(s.state.world.robot, 1)?.faultId).toBeNull();
		expect(metricsSummary(s.state).faults).toEqual({ active: 0, resolved: 1 });
		expect(() => {
			s.enqueue({ type: 'resolveFault', faultId: 1 });
			s.step();
		}).toThrow(RangeError);
	});

	it('refuses faults that cannot hit their target', () => {
		const refused = (cmd: Parameters<Sim['enqueue']>[0]) => {
			const s = sim();
			s.enqueue({ type: 'injectFault', fault: 'robotStall', target: { kind: 'robot', id: 3 } });
			s.step(5);
			s.enqueue(cmd);
			expect(() => s.step()).toThrow(RangeError);
			expect(s.state.commands.map((r) => r.command.type)).toEqual(['injectFault']);
		};
		refused({ type: 'injectFault', fault: 'robotStall', target: { kind: 'pod', id: 1 } });
		refused({ type: 'injectFault', fault: 'robotStall', target: { kind: 'robot', id: 999 } });
		refused({ type: 'injectFault', fault: 'slowRobot', target: { kind: 'robot', id: 3 } });
		refused({ type: 'injectFault', fault: 'robotStall', target: { kind: 'robot', id: 4 }, atTick: 2 });
		refused({ type: 'resolveFault', faultId: 9 });
	});

	it('lets item faults queue on one station', () => {
		const s = sim();
		s.enqueue({ type: 'injectFault', fault: 'mispick', target: { kind: 'station', id: 1 } });
		s.enqueue({ type: 'injectFault', fault: 'mislabeledItem', target: { kind: 'station', id: 1 } });
		s.step();
		expect(rows(s.state.world.fault).map((f) => f.phase)).toEqual(['active', 'active']);
		expect(get(s.state.world.station, 1)?.faultId).toBeNull();
	});

	it('cancels a scheduled fault whose target is taken when it is due', () => {
		const s = sim();
		s.enqueue({ type: 'injectFault', fault: 'robotStall', target: { kind: 'robot', id: 2 }, atTick: 10 });
		s.enqueue({ type: 'injectFault', fault: 'commsLoss', target: { kind: 'robot', id: 2 } });
		s.step(11);
		const [late] = rows(s.state.world.fault);
		expect(late).toMatchObject({ phase: 'resolved', cancelled: true });
		expect(s.events.ofType('FaultResolved')[0]).toMatchObject({ cancelled: true });
	});
});

describe('background faults', () => {
	it('draws nothing at rate 0', () => {
		const s = sim();
		s.step(2000);
		expect(Object.hasOwn(s.state.rng, 'faults')).toBe(false);
		expect(rows(s.state.world.fault)).toEqual([]);
	});

	it('draws robot faults at the set rate', { timeout: 60_000 }, () => {
		const perHour = 20;
		const hours = 2;
		const s = sim({ robotFaultsPerHour: perHour });
		s.step(Math.round((hours * 3_600_000) / s.state.clock.tickMs));
		const drawn = rows(s.state.world.fault);
		expect(drawn.every((f) => f.source === 'random' && f.target.kind === 'robot')).toBe(true);
		const expected = perHour * hours;
		expect(Math.abs(drawn.length - expected)).toBeLessThan(4 * Math.sqrt(expected));
		const old = drawn.filter((f) => f.startTick < s.state.clock.tick - 9000);
		expect(old.every((f) => f.phase === 'resolved')).toBe(true);
	});
});
