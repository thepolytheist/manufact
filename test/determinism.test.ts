// Same seed + same command log ⇒ same state hash. This is the property replays, bug reports and
// the headless benchmarks rely on, so CI runs it on a full simulated hour.
import { presetLayout } from '@manufact/layouts';
import { type CommandRecord, createSim, type Sim } from '@manufact/sim-core';
import { describe, expect, it } from 'vitest';

const layout = presetLayout('small');
const HOUR = 36_000;

/** A scripted hour of user input: speed changes, pauses, settings, and faults injected, scheduled, drawn at random and resolved. */
function scriptedHour(sim: Sim): void {
	sim.step(1_000);
	sim.setSpeed(8);
	sim.enqueue({ type: 'injectFault', fault: 'robotStall', target: { kind: 'robot', id: 3 } });
	sim.enqueue({ type: 'injectFault', fault: 'stationDown', target: { kind: 'station', id: 2 }, atTick: 3_000 });
	sim.enqueue({ type: 'updateSettings', settings: { robotFaultsPerHour: 4 } });
	sim.step(3_500);
	sim.enqueue({ type: 'resolveFault', faultId: 2 });
	sim.step(1_500);
	sim.pause();
	sim.advance(60_000);
	sim.step(10);
	sim.resume();
	sim.enqueue({ type: 'updateSettings', settings: { pickers: ['arm', 'human'] } });
	sim.advance(2_500);
	sim.enqueue({ type: 'injectFault', fault: 'mislabeledItem', target: { kind: 'station', id: 1 } });
	sim.step(HOUR - sim.state.clock.tick);
	// A command at the very last boundary: replays must pick it up without running another tick.
	sim.setSpeed(2);
	sim.flush();
}

function run(seed: number): Sim {
	const sim = createSim({ seed, layout });
	scriptedHour(sim);
	return sim;
}

// Each run simulates a full hour with moving robots, so allow more than the default 5 s.
describe('determinism', { timeout: 60_000 }, () => {
	const a = run(42);
	const b = run(42);

	it('gives the same state hash and events for the same seed and input', () => {
		expect(a.state.clock.tick).toBe(HOUR);
		expect(b.hash()).toBe(a.hash());
		expect(b.events.toJSON()).toEqual(a.events.toJSON());
		expect(a.state.commands.length).toBeGreaterThan(0);
	});

	it('gives a different state for a different seed', () => {
		expect(run(43).hash()).not.toBe(a.hash());
	});

	it('replays the recorded command log to the same state', () => {
		const log = JSON.parse(JSON.stringify(a.state.commands)) as CommandRecord[];
		const replayed = createSim({ seed: 42, layout, replay: log });
		replayed.step(HOUR);
		replayed.flush();
		expect(replayed.replayRemaining).toBe(0);
		expect(replayed.hash()).toBe(a.hash());
		expect(replayed.events.toJSON()).toEqual(a.events.toJSON());
	});
});
