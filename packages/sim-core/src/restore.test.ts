import { presetLayout } from '@manufact/layouts';
import { describe, expect, it } from 'vitest';
import { type CommandRecord, createSim, ENGINE_VERSION, restoreSim, type SimEvent, type SimState } from './index';

const layout = presetLayout('small');
const settings = { robotFaultsPerHour: 6, mislabelRate: 0.01 };
const MINUTE = 600;

/** A straight 30-minute run with live commands along the way, snapshotting every 5 minutes. */
function recordRun() {
	const sim = createSim({ seed: 42, layout, settings });
	const snapshots: { state: SimState; events: SimEvent[]; nextEventSeq: number }[] = [];
	for (let minute = 0; minute < 30; minute++) {
		if (minute % 5 === 0) {
			sim.flush();
			snapshots.push({ state: JSON.parse(JSON.stringify(sim.state)), events: sim.events.toJSON(), nextEventSeq: sim.events.length });
		}
		if (minute === 3) sim.enqueue({ type: 'updateSettings', settings: { ordersPerHour: 400 } });
		if (minute === 7) sim.enqueue({ type: 'injectFault', fault: 'robotStall', target: { kind: 'robot', id: 2 } });
		if (minute === 12) sim.pause();
		if (minute === 13) sim.resume();
		sim.step(MINUTE);
	}
	sim.flush();
	return { sim, snapshots, log: sim.state.commands as CommandRecord[] };
}

describe('restoreSim', () => {
	it('carries on from any snapshot to the same state and events as the straight run', { timeout: 60_000 }, () => {
		const { sim, snapshots, log } = recordRun();
		expect(log.length).toBeGreaterThanOrEqual(4);
		const end = sim.state.clock.tick;
		for (const snap of snapshots) {
			const { layout: _, ...withoutLayout } = snap.state;
			const restored = restoreSim(
				{ ...withoutLayout, layout: null },
				{ layout, replay: log.slice(snap.state.commands.length), events: snap.events, nextEventSeq: snap.nextEventSeq }
			);
			restored.step(end - restored.state.clock.tick);
			restored.flush();
			expect(restored.replayRemaining).toBe(0);
			expect(restored.hash()).toBe(sim.hash());
			expect(restored.events.length).toBe(sim.events.length);
			expect(restored.events.since(snap.nextEventSeq)).toEqual(sim.events.since(snap.nextEventSeq));
		}
	});

	it('copies the snapshot, and refuses one from another engine version or a log that does not fit', () => {
		const sim = createSim({ seed: 1, layout });
		sim.step(10);
		const state = JSON.parse(JSON.stringify(sim.state)) as SimState;
		const restored = restoreSim(state);
		restored.step(5);
		expect(state.clock.tick).toBe(10);
		expect(() => restoreSim({ ...state, engineVersion: '0.0.1' })).toThrow(new RegExp(`0.0.1.*${ENGINE_VERSION}`));
		// Seq must carry on from the snapshot's log, and no record may come before its tick.
		const record = (seq: number, tick: number): CommandRecord => ({ seq, tick, command: { type: 'pause' } });
		expect(() => restoreSim(state, { replay: [record(1, 20)] })).toThrow(/seq/);
		expect(() => restoreSim(state, { replay: [record(0, 5)] })).toThrow(/before the snapshot/);
		expect(restoreSim(state, { replay: [record(0, 20)] }).replayRemaining).toBe(1);
		// The events given must end just before the next seq.
		expect(() => restoreSim(state, { events: sim.events.toJSON(), nextEventSeq: sim.events.length + 3 })).toThrow(/seq/);
		expect(restoreSim(state, { nextEventSeq: 40 }).events.length).toBe(40);
	});

	it('stops replaying on endReplay, so live commands take over', () => {
		const log: CommandRecord[] = [
			{ seq: 0, tick: 5, command: { type: 'setSpeed', speed: 4 } },
			{ seq: 1, tick: 9, command: { type: 'pause' } }
		];
		const sim = createSim({ seed: 1, layout, replay: log });
		sim.step(6);
		expect(sim.state.clock.speed).toBe(4);
		expect(sim.endReplay()).toEqual([log[1]]);
		expect(sim.replayRemaining).toBe(0);
		sim.setSpeed(2);
		sim.step(10);
		expect(sim.state.clock.paused).toBe(false);
		expect(sim.state.commands.map((r) => [r.seq, r.tick, r.command.type])).toEqual([
			[0, 5, 'setSpeed'],
			[1, 6, 'setSpeed']
		]);
	});
});

describe('event retention', () => {
	it("doesn't change the metrics or the hash", { timeout: 60_000 }, () => {
		const run = (retainEvents?: number) => {
			const sim = createSim({ seed: 42, layout, settings, ...(retainEvents === undefined ? {} : { retainEvents }) });
			sim.step(30 * MINUTE);
			return sim;
		};
		const kept = run();
		const trimmed = run(1);
		expect(trimmed.events.firstSeq).toBeGreaterThan(0);
		expect(trimmed.state.metrics).toEqual(kept.state.metrics);
		expect(trimmed.hash()).toBe(kept.hash());
	});
});

describe('endReplay', () => {
	it('is refused from an event subscriber, leaving the replay alone', () => {
		const sim = createSim({
			seed: 1,
			replay: [
				{ tick: 0, seq: 0, command: { type: 'setSpeed', speed: 2 } },
				{ tick: 5, seq: 1, command: { type: 'pause' } }
			]
		});
		const errors: unknown[] = [];
		sim.events.subscribe((e) => {
			if (e.type !== 'CommandApplied') return;
			try {
				sim.endReplay();
			} catch (error) {
				errors.push(error);
			}
		});
		sim.flush();
		expect(errors).toHaveLength(1);
		expect(String(errors[0])).toMatch(/event subscriber/);
		expect(sim.replayRemaining).toBe(1);
	});
});
