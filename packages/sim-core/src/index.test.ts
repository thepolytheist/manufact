import { describe, expect, it } from 'vitest';
import { createSim, DEFAULT_TICK_MS } from './index';

describe('createSim', () => {
	it('starts at tick 0', () => {
		expect(createSim().state.tick).toBe(0);
	});

	it('advances by fixed steps', () => {
		const sim = createSim();
		sim.step();
		sim.step(9);
		expect(sim.state.tick).toBe(10);
		expect(sim.elapsedMs()).toBe(10 * DEFAULT_TICK_MS);
	});

	it('rejects bad arguments', () => {
		expect(() => createSim(0)).toThrow(RangeError);
		expect(() => createSim(Number.POSITIVE_INFINITY)).toThrow(RangeError);
		expect(() => createSim(Number.NaN)).toThrow(RangeError);
		expect(() => createSim().step(-1)).toThrow(RangeError);
		expect(() => createSim().step(1.5)).toThrow(RangeError);
	});
});
