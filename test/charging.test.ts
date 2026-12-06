// Charging keeps the fleet running: on a busy floor (orders near the small preset's capacity) no
// robot runs flat in five sim-hours, and every robot charges along the way. Robots start at 60–100 %
// charge and a busy one uses about two thirds of a charge in four hours, so the last of them reach
// the charge threshold late in the fifth. Takes about fifteen seconds.
import { presetLayout } from '@manufact/layouts';
import { createSim, rows } from '@manufact/sim-core';
import { describe, expect, it } from 'vitest';

const FIVE_HOURS = 5 * 36_000;

describe('charging', () => {
	it('keeps every robot above empty for five sim-hours', { timeout: 120_000 }, () => {
		const sim = createSim({ seed: 42, layout: presetLayout('small'), settings: { ordersPerHour: 270 } });
		let lowest = 1;
		for (let t = 0; t < FIVE_HOURS; t++) {
			sim.step();
			for (const r of rows(sim.state.world.robot)) lowest = Math.min(lowest, r.battery);
		}
		expect(sim.events.ofType('BatteryDepleted')).toEqual([]);
		expect(lowest).toBeGreaterThan(0.1);
		const charged = new Set(sim.events.ofType('ChargingStarted').map((e) => e.refs[0]?.id));
		expect(charged.size).toBe(sim.state.settings.robots);
		expect(sim.events.ofType('TaskCompleted').filter((e) => e.kind === 'fetchPod').length).toBeGreaterThan(500);
	});
});
