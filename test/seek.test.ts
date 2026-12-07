/**
 * Seeking must land on exactly the state a straight run reaches: restore the nearest snapshot at
 * or before the target, replay the rest of the command log up to it, and apply what is due there.
 * This is what the worker does when the replay scrubber moves (apps/web/src/worker/runner.ts).
 */
import { presetScenario, simOptions } from '@manufact/protocol';
import { type CommandRecord, createSim, restoreSim, type SimState } from '@manufact/sim-core';
import { describe, expect, it } from 'vitest';

const MINUTE = 600;
const scenario = { ...presetScenario('small'), seed: 42, settings: { robotFaultsPerHour: 6, podDropsPerHour: 2 } };

interface Snapshot {
	state: Omit<SimState, 'layout'>;
	nextEventSeq: number;
}

/** A 20-minute run with live commands, snapshotting every 4 minutes as the recorder would (no layout, as JSON). */
function record() {
	const sim = createSim(simOptions(scenario));
	const snapshots: Snapshot[] = [];
	for (let minute = 0; minute < 20; minute++) {
		sim.flush();
		if (minute % 4 === 0) {
			const { layout: _, ...rest } = sim.state;
			snapshots.push({ state: JSON.parse(JSON.stringify(rest)), nextEventSeq: sim.events.length });
		}
		if (minute === 2) sim.enqueue({ type: 'updateSettings', settings: { ordersPerHour: 500 } });
		if (minute === 6) sim.enqueue({ type: 'injectFault', fault: 'robotStall', target: { kind: 'robot', id: 3 } });
		if (minute === 9) sim.pause();
		if (minute === 10) sim.enqueue({ type: 'injectFault', fault: 'stationDown', target: { kind: 'station', id: 1 } });
		if (minute === 11) sim.resume();
		sim.step(MINUTE);
	}
	sim.flush();
	return { log: sim.state.commands as CommandRecord[], snapshots, head: sim.state.clock.tick, layout: simOptions(scenario).layout };
}

describe('seeking', () => {
	const { log, snapshots, head, layout } = record();

	function seek(target: number) {
		const snapshot = [...snapshots].reverse().find((s) => s.state.clock.tick <= target) as Snapshot;
		const sim = restoreSim(
			{ ...snapshot.state, layout: null },
			{ layout, replay: log.slice(snapshot.state.commands.length), nextEventSeq: snapshot.nextEventSeq }
		);
		sim.step(target - sim.state.clock.tick);
		sim.flush();
		return sim;
	}

	function straight(target: number) {
		const sim = createSim({ ...simOptions(scenario), replay: log });
		sim.step(target);
		sim.flush();
		return sim;
	}

	it('records the commands the test scripts', () => {
		expect(log.map((r) => r.command.type)).toEqual(['updateSettings', 'injectFault', 'pause', 'injectFault', 'resume']);
	});

	it('gives the same state hash as a straight run, at any tick', { timeout: 60_000 }, () => {
		const commandTicks = log.map((r) => r.tick);
		const targets = [0, 1, 1234, 4 * MINUTE, 8 * MINUTE + 1, ...commandTicks, ...commandTicks.map((t) => t - 1), head];
		for (const target of targets) {
			const sought = seek(target);
			const run = straight(target);
			expect(sought.state.clock.tick).toBe(target);
			expect(sought.hash(), `tick ${target}`).toBe(run.hash());
			// Events from the snapshot on match too.
			expect(sought.events.length).toBe(run.events.length);
		}
	});
});
