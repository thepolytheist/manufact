import { describe, expect, it } from 'vitest';
import { createSim, DEFAULT_TICK_MS } from './index';

describe('createSim', () => {
	it('starts at tick 0', () => {
		expect(createSim().state.clock.tick).toBe(0);
	});

	it('advances by fixed steps', () => {
		const sim = createSim();
		sim.step();
		sim.step(9);
		expect(sim.state.clock.tick).toBe(10);
		expect(sim.elapsedMs()).toBe(10 * DEFAULT_TICK_MS);
	});

	it('rejects bad arguments', () => {
		expect(() => createSim({ tickMs: 0 })).toThrow(RangeError);
		expect(() => createSim({ tickMs: Number.POSITIVE_INFINITY })).toThrow(RangeError);
		expect(() => createSim({ tickMs: Number.NaN })).toThrow(RangeError);
		expect(() => createSim().step(-1)).toThrow(RangeError);
		expect(() => createSim().step(1.5)).toThrow(RangeError);
	});
});

describe('clock', () => {
	it('advances N ticks in exactly N * tickMs of sim time', () => {
		const sim = createSim({ tickMs: 50 });
		sim.step(7);
		expect(sim.elapsedMs()).toBe(350);
	});

	it('turns wall time into whole ticks at the current speed, carrying the remainder', () => {
		const sim = createSim({ tickMs: 100 });
		expect(sim.advance(60)).toBe(0);
		expect(sim.advance(60)).toBe(1);
		sim.setSpeed(10);
		expect(sim.advance(100)).toBe(10);
		expect(sim.state.clock.tick).toBe(11);
	});

	it('runs no ticks from wall time while paused, but still single-steps', () => {
		const sim = createSim();
		sim.pause();
		expect(sim.advance(10_000)).toBe(0);
		sim.step();
		expect(sim.state.clock.tick).toBe(1);
		sim.resume();
		expect(sim.advance(100)).toBe(1);
	});

	it('rejects bad speeds and wall times', () => {
		expect(() => createSim().setSpeed(0)).toThrow(RangeError);
		expect(() => createSim().setSpeed(Number.NaN)).toThrow(RangeError);
		expect(() => createSim().advance(-1)).toThrow(RangeError);
	});
});
