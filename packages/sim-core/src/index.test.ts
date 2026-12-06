import { describe, expect, it } from 'vitest';
import { createSim, DEFAULT_TICK_MS, MAX_SPEED, MAX_TICKS_PER_ADVANCE, Rng, stream } from './index';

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

describe('pacing edge cases', () => {
	it('counts fractional tick lengths exactly', () => {
		const once = createSim({ tickMs: 0.1 });
		expect(once.advance(0.3)).toBe(3);
		const split = createSim({ tickMs: 0.1 });
		expect(split.advance(0.1) + split.advance(0.1) + split.advance(0.1)).toBe(3);
	});

	it('does not lose ticks to rounding over a long frame', () => {
		const once = createSim();
		once.setSpeed(3);
		once.flush();
		const split = createSim();
		split.setSpeed(3);
		split.flush();
		let ticks = 0;
		// 3333 s at speed 3 is 99,990 ticks: as long a single frame as the per-call bound allows.
		for (let i = 0; i < 3333; i++) ticks += split.advance(1000);
		expect(ticks).toBe(99_990);
		expect(once.advance(3_333_000)).toBe(99_990);
	});

	it('bounds the ticks one advance call runs and drops the rest of the frame', () => {
		const sim = createSim();
		sim.setSpeed(MAX_SPEED);
		sim.flush();
		expect(sim.advance(1e308)).toBe(MAX_TICKS_PER_ADVANCE);
		expect(sim.state.clock.tick).toBe(MAX_TICKS_PER_ADVANCE);
		// Nothing carried over: the next frame is an ordinary one.
		expect(sim.advance(100)).toBe(1000);
	});

	it('bounds the ticks for a tiny tick length', () => {
		const sim = createSim({ tickMs: 1e-9 });
		expect(sim.advance(1000)).toBe(MAX_TICKS_PER_ADVANCE);
		expect(sim.advance(0)).toBe(0);
	});

	it('caps speed, so a frame always ends', () => {
		const sim = createSim();
		expect(() => sim.setSpeed(1e308)).toThrow(RangeError);
		expect(() => sim.setSpeed(MAX_SPEED + 1)).toThrow(RangeError);
		expect(() => createSim({ replay: [{ tick: 0, seq: 0, command: { type: 'setSpeed', speed: 1e308 } }] })).toThrow(RangeError);
		sim.setSpeed(MAX_SPEED);
		sim.flush();
		expect(sim.advance(100)).toBe(1000);
	});

	it('finishes a frame that changes speed partway through', () => {
		const sim = createSim({
			replay: [
				{ tick: 0, seq: 0, command: { type: 'setSpeed', speed: 2 } },
				{ tick: 2, seq: 1, command: { type: 'setSpeed', speed: 1 } }
			]
		});
		// 100 ms at speed 2 buys ticks 0 and 1; the remaining 200 ms at speed 1 buys 2 more.
		expect(sim.advance(300)).toBe(4);
	});

	it('refuses tick counts too large to count exactly', () => {
		expect(() => createSim().step(2 ** 53)).toThrow(RangeError);
	});

	it('stops a frame when a replayed pause takes effect partway through', () => {
		const sim = createSim({ replay: [{ tick: 1, seq: 0, command: { type: 'pause' } }] });
		expect(sim.advance(300)).toBe(1);
		expect(sim.state.clock.tick).toBe(1);
		expect(sim.state.clock.paused).toBe(true);
	});

	it('spends the rest of a frame at a replayed new speed', () => {
		const sim = createSim({ replay: [{ tick: 1, seq: 0, command: { type: 'setSpeed', speed: 2 } }] });
		// 100 ms for tick 1 at speed 1, then 200 ms at speed 2 buys 4 more.
		expect(sim.advance(300)).toBe(5);
	});
});

describe('stream', () => {
	it.each(['toString', '__proto__', 'hasOwnProperty'])('gives the name %s a stream of its own', (name) => {
		const sim = createSim();
		const rng = stream(sim.state, name);
		const first = rng.next();
		expect(Object.hasOwn(sim.state.rng, name)).toBe(true);
		expect(first).toBe(Rng.stream(sim.state.seed, name).next());
		expect(JSON.parse(JSON.stringify(sim.state.rng))[name]).toEqual(rng.state);
	});
});
