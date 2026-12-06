import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../settings';
import { idleDrain, kinematicsFrom, runDrain, runMs, runTicks, ticksBy, ticksFor, timeAt, turnTicks } from './kinematics';

const kin = { maxSpeed: 1.5, accel: 1, turnMs: 1500, liftMs: 1500, lowerMs: 1500 };

describe('kinematics', () => {
	it('times a long run as accelerate, cruise, brake', () => {
		// Ramps take 1.5 s and 1.125 m each; 12 m leaves 9.75 m of cruise at 1.5 m/s (6.5 s).
		expect(runMs(12, kin)).toBeCloseTo((12 / 1.5 + 1.5 / 1) * 1000, 9);
		expect(runMs(12, kin)).toBeCloseTo(9500, 9);
	});

	it('times a short run that never reaches top speed', () => {
		// 1.2 m < 2.25 m: peak at the midpoint, t = 2√(d/a).
		expect(runMs(1.2, kin)).toBeCloseTo(2 * Math.sqrt(1.2) * 1000, 9);
	});

	it('is symmetric and monotonic along a run', () => {
		const total = 6;
		let last = -1;
		for (let s = 0; s <= total; s += 0.25) {
			const t = timeAt(s, total, kin);
			expect(t).toBeGreaterThan(last);
			last = t;
			expect(t + timeAt(total - s, total, kin)).toBeCloseTo(runMs(total, kin), 6);
		}
	});

	it('converts to ticks without being early or losing to float error', () => {
		expect(ticksFor(300, 100)).toBe(3);
		expect(ticksFor(300.0001, 100)).toBe(4);
		expect(ticksFor(0.1 + 0.2, 0.1)).toBe(3);
		expect(ticksBy(299.9, 100)).toBe(2);
	});

	it('lists cell-centre arrival ticks along a run', () => {
		const ticks = runTicks(10, 1.2, kin, 100);
		expect(ticks[0]).toBe(0);
		expect(ticks[10]).toBe(ticksFor(runMs(12, kin), 100));
		expect(ticks).toEqual([...ticks].sort((a, b) => a - b));
		// Cruising cells take 1.2 m / 1.5 m/s = 0.8 s each.
		expect(ticks[6]! - ticks[5]!).toBe(8);
	});

	it('times turns per quarter', () => {
		expect(turnTicks(1, kin, 100)).toBe(15);
		expect(turnTicks(2, kin, 100)).toBe(30);
	});

	it('drains the battery with distance and, slowly, while idle', () => {
		expect(runDrain(100, DEFAULT_SETTINGS)).toBeCloseTo(0.008, 12);
		expect(idleDrain(100, DEFAULT_SETTINGS) * 36_000).toBeCloseTo(DEFAULT_SETTINGS.idleDrainPerHour, 12);
		expect(kinematicsFrom(DEFAULT_SETTINGS)).toEqual(kin);
	});
});
