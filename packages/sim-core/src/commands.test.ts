import { presetLayout } from '@manufact/layouts';
import { describe, expect, it } from 'vitest';
import type { CommandRecord, SimCommand } from './commands';
import { isSimCommand } from './commands';
import { createSim } from './index';
import { rows } from './store';

const layout = presetLayout('small');

describe('command intake', () => {
	it('applies a queued command at the next tick boundary and records that tick', () => {
		const sim = createSim();
		sim.step(5);
		sim.enqueue({ type: 'setSpeed', speed: 4 });
		expect(sim.state.clock.speed).toBe(1);
		sim.step();
		expect(sim.state.clock.speed).toBe(4);
		expect(sim.state.commands).toEqual([{ tick: 5, seq: 0, command: { type: 'setSpeed', speed: 4 } }]);
		expect(sim.events.ofType('CommandApplied').map((e) => e.tick)).toEqual([5]);
	});

	it('applies commands in the order they were queued', () => {
		const sim = createSim();
		sim.pause();
		sim.resume();
		sim.pause();
		sim.step();
		expect(sim.state.clock.paused).toBe(true);
		expect(sim.state.commands.map((r) => [r.seq, r.command.type])).toEqual([
			[0, 'pause'],
			[1, 'resume'],
			[2, 'pause']
		]);
	});

	it('applies pending commands before advancing, so resume works while paused', () => {
		const sim = createSim();
		sim.pause();
		expect(sim.advance(1000)).toBe(0);
		sim.resume();
		expect(sim.advance(1000)).toBe(10);
	});

	it('copies the command, so later changes to the caller object do not rewrite history', () => {
		const sim = createSim();
		const command = { type: 'setSpeed', speed: 2 } as SimCommand & { speed: number };
		sim.enqueue(command);
		sim.step();
		command.speed = 99;
		expect(sim.state.commands[0]?.command).toEqual({ type: 'setSpeed', speed: 2 });
	});

	it('rejects malformed commands when queued', () => {
		const sim = createSim();
		expect(() => sim.enqueue({ type: 'setSpeed', speed: -1 })).toThrow(RangeError);
		expect(() => sim.enqueue({ type: 'explode' } as unknown as SimCommand)).toThrow(RangeError);
		expect(sim.state.commands).toEqual([]);
	});

	it('changes pickers per station with updateSettings', () => {
		const sim = createSim({ layout });
		sim.enqueue({ type: 'updateSettings', settings: { pickers: ['human', 'arm'] } });
		sim.step();
		expect(rows(sim.state.world.station).map((s) => s.picker)).toEqual(['human', 'arm']);
		expect(sim.state.settings.pickers).toEqual(['human', 'arm']);
	});

	it('records injected faults as entities and events', () => {
		const sim = createSim({ layout });
		sim.step(3);
		sim.enqueue({ type: 'injectFault', fault: 'robotStall', target: { kind: 'robot', id: 2 } });
		sim.step();
		expect(rows(sim.state.world.fault)).toEqual([
			{ id: 1, type: 'robotStall', target: { kind: 'robot', id: 2 }, startTick: 3, clearedTick: null }
		]);
		expect(sim.events.timeline({ kind: 'robot', id: 2 }).map((e) => e.type)).toEqual(['FaultInjected']);
	});
});

describe('replay', () => {
	const script = (sim: ReturnType<typeof createSim>) => {
		sim.step(10);
		sim.setSpeed(8);
		sim.enqueue({ type: 'injectFault', fault: 'mislabeledItem', target: { kind: 'sku', id: 3 } });
		sim.step(25);
		sim.pause();
		sim.step(1);
		sim.resume();
		sim.advance(500);
	};

	it('reproduces a run from its seed and command log', () => {
		const original = createSim({ seed: 11, layout });
		script(original);
		const log = JSON.parse(JSON.stringify(original.state.commands)) as CommandRecord[];

		const replayed = createSim({ seed: 11, layout, replay: log });
		replayed.step(original.state.clock.tick);
		expect(replayed.hash()).toBe(original.hash());
		expect(replayed.events.toJSON()).toEqual(original.events.toJSON());
	});

	it('applies a log entry for tick 0 before the first tick', () => {
		const sim = createSim({ replay: [{ tick: 0, seq: 0, command: { type: 'pause' } }] });
		sim.step(2);
		expect(sim.state.clock.paused).toBe(true);
	});

	it('rejects logs whose ticks go backwards or are invalid', () => {
		const backwards = createSim({
			replay: [
				{ tick: 5, seq: 0, command: { type: 'pause' } },
				{ tick: 3, seq: 1, command: { type: 'resume' } }
			]
		});
		expect(() => backwards.step(6)).toThrow(/tick 3/);
		expect(() => createSim({ replay: [{ tick: -1, seq: 0, command: { type: 'pause' } }] })).toThrow(RangeError);
		expect(() => createSim({ replay: [{ tick: 0, seq: 0, command: { type: 'nope' } as unknown as SimCommand }] })).toThrow(RangeError);
	});
});

describe('isSimCommand', () => {
	it.each([
		{ type: 'pause' },
		{ type: 'resume' },
		{ type: 'setSpeed', speed: 0.5 },
		{ type: 'updateSettings', settings: {} },
		{ type: 'updateSettings', settings: { picker: 'arm', pickers: ['human'] } },
		{ type: 'injectFault', fault: 'stationDown', target: { kind: 'station', id: 1 } },
		{ type: 'injectFault', fault: 'commsLoss', target: null }
	])('accepts %j', (cmd) => {
		expect(isSimCommand(cmd)).toBe(true);
	});

	it.each([
		null,
		'pause',
		{},
		{ type: 'step', ticks: 1 },
		{ type: 'setSpeed', speed: 0 },
		{ type: 'setSpeed', speed: Number.POSITIVE_INFINITY },
		{ type: 'updateSettings', settings: { robots: 5 } },
		{ type: 'updateSettings', settings: { picker: 'robot' } },
		{ type: 'injectFault', fault: 'meteor', target: null },
		{ type: 'injectFault', fault: 'robotStall', target: { kind: 'robot', id: 0 } },
		{ type: 'injectFault', fault: 'robotStall', target: { kind: 'dragon', id: 1 } }
	])('rejects %j', (cmd) => {
		expect(isSimCommand(cmd)).toBe(false);
	});
});
