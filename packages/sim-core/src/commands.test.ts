import { presetLayout } from '@manufact/layouts';
import { describe, expect, it } from 'vitest';
import type { CommandRecord, SimCommand } from './commands';
import { isSimCommand } from './commands';
import { createSim, SubscriberError } from './index';
import type { Picker } from './model';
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

	it('queues a copy, so changing the object after enqueue changes nothing', () => {
		const sim = createSim();
		const command = { type: 'setSpeed', speed: 2 };
		sim.enqueue(command as SimCommand);
		sim.pause();
		command.speed = 0;
		sim.step();
		expect(sim.state.clock).toMatchObject({ speed: 2, paused: true });
	});

	it('keeps later commands queued and still records the batch when a subscriber throws', () => {
		const sim = createSim();
		const seen: string[] = [];
		sim.events.subscribe(() => {
			throw new Error('bad subscriber');
		});
		sim.events.subscribe((e) => seen.push(e.type));
		sim.setSpeed(2);
		sim.pause();
		expect(() => sim.step()).toThrow(AggregateError);
		expect(sim.state.clock).toMatchObject({ tick: 1, speed: 2, paused: true });
		expect(sim.state.commands.map((r) => r.command.type)).toEqual(['setSpeed', 'pause']);
		expect(seen).toEqual(['CommandApplied', 'CommandApplied']);
	});

	it('holds a command a subscriber enqueues until the next boundary', () => {
		const sim = createSim();
		sim.events.subscribe((e) => {
			if (e.type === 'CommandApplied') sim.resume();
		});
		sim.resume();
		sim.step();
		expect(sim.state.commands.map((r) => r.tick)).toEqual([0]);
		sim.step();
		expect(sim.state.commands.map((r) => r.tick)).toEqual([0, 1]);
	});

	it('holds a command enqueued in response to a replayed command until the next boundary', () => {
		const sim = createSim({ replay: [{ tick: 0, seq: 0, command: { type: 'pause' } }] });
		sim.events.subscribe((e) => {
			if (e.type === 'CommandApplied' && e.command.type === 'pause') sim.resume();
		});
		sim.step();
		expect(sim.state.commands.map((r) => [r.tick, r.command.type])).toEqual([[0, 'pause']]);
		sim.step();
		expect(sim.state.commands.map((r) => [r.tick, r.command.type])).toEqual([
			[0, 'pause'],
			[1, 'resume']
		]);
	});

	it.each(['step', 'advance', 'flush'] as const)('refuses %s from inside an event subscriber', (call) => {
		const replay = [
			{ tick: 0, seq: 0, command: { type: 'setSpeed', speed: 2 } },
			{ tick: 1, seq: 1, command: { type: 'pause' } }
		] as const;
		const sim = createSim({ replay: replay.map((r) => ({ ...r, command: { ...r.command } })) });
		const nested: unknown[] = [];
		sim.events.subscribe(() => {
			try {
				if (call === 'step') sim.step();
				else if (call === 'advance') sim.advance(1000);
				else sim.flush();
			} catch (error) {
				nested.push(error);
			}
		});
		sim.step(2);
		sim.flush();
		expect(nested).toHaveLength(2);
		expect(String(nested[0])).toContain(`can't ${call} from an event subscriber`);
		expect(sim.state.clock.tick).toBe(2);
		expect(sim.replayRemaining).toBe(0);
		expect(sim.state.commands.map((r) => [r.tick, r.command.type])).toEqual([
			[0, 'setSpeed'],
			[1, 'pause']
		]);
	});

	it('reports what advance committed when a subscriber throws', () => {
		const sim = createSim();
		sim.events.subscribe(() => {
			throw new Error('bad subscriber');
		});
		sim.setSpeed(2);
		let thrown: unknown;
		try {
			sim.advance(100);
		} catch (error) {
			thrown = error;
		}
		expect(thrown).toBeInstanceOf(SubscriberError);
		expect((thrown as SubscriberError).result).toBe(2);
		expect(sim.state.clock.tick).toBe(2);
	});

	it('validates the copy it queues, not just the caller object', () => {
		const sim = createSim();
		const sneaky = { type: 'setSpeed', speed: 2, toJSON: () => ({ type: 'setSpeed', speed: 0 }) };
		expect(() => sim.enqueue(sneaky as SimCommand)).toThrow(RangeError);
		sim.step();
		expect(sim.state.commands).toEqual([]);
	});

	it('rejects malformed commands when queued', () => {
		const sim = createSim();
		expect(() => sim.enqueue({ type: 'setSpeed', speed: -1 })).toThrow(RangeError);
		expect(() => sim.enqueue({ type: 'explode' } as unknown as SimCommand)).toThrow(RangeError);
		// biome-ignore lint/suspicious/noSparseArray: the sparse array is the point of this case
		expect(() => sim.enqueue({ type: 'updateSettings', settings: { pickers: [, 'arm'] as unknown as Picker[] } })).toThrow(RangeError);
		expect(sim.state.commands).toEqual([]);
	});

	it('changes pickers per station with updateSettings', () => {
		const sim = createSim({ layout });
		sim.enqueue({ type: 'updateSettings', settings: { pickers: ['human', 'arm'] } });
		sim.step();
		expect(rows(sim.state.world.station).map((s) => s.picker)).toEqual(['human', 'arm', null, null, null, null]);
		expect(sim.state.settings.pickers).toEqual(['human', 'arm']);
	});

	it('records injected faults as entities and events', () => {
		const sim = createSim({ layout });
		sim.step(3);
		sim.enqueue({ type: 'injectFault', fault: 'robotStall', target: { kind: 'robot', id: 2 } });
		sim.step();
		expect(rows(sim.state.world.fault)).toEqual([
			{
				id: 1,
				type: 'robotStall',
				target: { kind: 'robot', id: 2 },
				source: 'manual',
				phase: 'active',
				startTick: 3,
				detectedTick: null,
				recoveringTick: null,
				resolvedTick: null,
				cancelled: false,
				technicianId: null,
				repairDue: null,
				orderId: null,
				cell: { x: 9, z: 0 }
			}
		]);
		expect(sim.state.world.robot.rows[2]?.faultId).toBe(1);
		// The robot was at rest, so it stopped as soon as the fault took effect.
		expect(sim.events.timeline({ kind: 'robot', id: 2 }).map((e) => e.type)).toEqual(['FaultInjected', 'RobotStopped']);
	});

	it('records a command before emitting the events it causes', () => {
		const sim = createSim({ layout });
		const seen: { type: string; logged: string[] }[] = [];
		sim.events.subscribe((e) => {
			if (e.type === 'CommandApplied' || e.type === 'FaultInjected')
				seen.push({ type: e.type, logged: sim.state.commands.map((r) => r.command.type) });
		});
		sim.enqueue({ type: 'injectFault', fault: 'robotStall', target: { kind: 'robot', id: 2 } });
		sim.step();
		expect(seen).toEqual([
			{ type: 'CommandApplied', logged: ['injectFault'] },
			{ type: 'FaultInjected', logged: ['injectFault'] }
		]);
	});
});

describe('runtime settings', () => {
	it('copies new kinematics to every robot', () => {
		const sim = createSim({ layout });
		sim.enqueue({ type: 'updateSettings', settings: { maxSpeed: 2, turnMs: 900 } });
		sim.step();
		for (const robot of rows(sim.state.world.robot)) expect(robot.kin).toMatchObject({ maxSpeed: 2, turnMs: 900 });
	});

	it('rejects out-of-range values at the door', () => {
		expect(isSimCommand({ type: 'updateSettings', settings: { maxSpeed: 0 } })).toBe(false);
		expect(isSimCommand({ type: 'updateSettings', settings: { chargeThreshold: 2 } })).toBe(false);
		expect(isSimCommand({ type: 'updateSettings', settings: { allocator: 'magic' } })).toBe(false);
		expect(isSimCommand({ type: 'updateSettings', settings: { robots: 5 } })).toBe(false);
		expect(isSimCommand({ type: 'updateSettings', settings: { ordersPerHour: 0, liftMs: 0 } })).toBe(true);
	});

	it('refuses a change that only fails once merged, and records nothing', () => {
		const sim = createSim();
		sim.enqueue({ type: 'updateSettings', settings: { chargeTarget: 0.2 } });
		expect(() => sim.step()).toThrow(RangeError);
		expect(sim.state.settings.chargeTarget).toBe(0.95);
		expect(sim.state.commands).toEqual([]);
	});

	it('refuses an order rate above one order per tick, at creation and at runtime', () => {
		expect(() => createSim({ layout, tickMs: 100, settings: { ordersPerHour: 40_000 } })).toThrow(/at most 36000/);
		expect(() => createSim({ layout, tickMs: 50, settings: { ordersPerHour: 40_000 } })).not.toThrow();
		const sim = createSim({ layout, tickMs: 100 });
		sim.enqueue({ type: 'updateSettings', settings: { ordersPerHour: 40_000 } });
		expect(() => sim.step()).toThrow(/ordersPerHour/);
		expect(sim.state.commands).toEqual([]);
		sim.enqueue({ type: 'updateSettings', settings: { ordersPerHour: 36_000 } });
		sim.step();
		expect(sim.state.settings.ordersPerHour).toBe(36_000);
	});

	it('refuses background fault rates above one per tick', () => {
		for (const key of ['robotFaultsPerHour', 'podDropsPerHour', 'stationFaultsPerHour'] as const) {
			expect(() => createSim({ layout, tickMs: 60_000, settings: { ordersPerHour: 0, [key]: 1000 } })).toThrow(
				new RegExp(`${key}.*at most 60`)
			);
			expect(() => createSim({ layout, tickMs: 100, settings: { [key]: 1000 } })).not.toThrow();
			const sim = createSim({ layout, tickMs: 60_000, settings: { ordersPerHour: 0 } });
			sim.enqueue({ type: 'updateSettings', settings: { [key]: 61 } });
			expect(() => sim.step()).toThrow(new RegExp(key));
			expect(sim.state.commands).toEqual([]);
		}
	});

	it('skips the order-rate check without a floor, where no orders are made', () => {
		expect(() => createSim({ tickMs: 60_000 })).not.toThrow();
		expect(() => createSim({ layout, tickMs: 60_000 })).toThrow(/ordersPerHour/);
		const sim = createSim({ tickMs: 60_000 });
		sim.enqueue({ type: 'updateSettings', settings: { ordersPerHour: 1000 } });
		sim.step();
		expect(sim.state.settings.ordersPerHour).toBe(1000);
	});

	it('checks settings when the sim is created', () => {
		expect(() => createSim({ settings: { accel: -1 } })).toThrow(RangeError);
	});
});

describe('replay', () => {
	it('does not count a refused record as replayed', () => {
		const replay: CommandRecord[] = [
			{ tick: 0, seq: 0, command: { type: 'updateSettings', settings: { chargeTarget: 0.2 } } },
			{ tick: 5, seq: 1, command: { type: 'pause' } }
		];
		const sim = createSim({ replay });
		expect(() => sim.step()).toThrow(RangeError);
		expect(sim.replayRemaining).toBe(2);
		// The replay can't move past it: stepping on refuses it again instead of skipping it.
		expect(() => sim.step(10)).toThrow(RangeError);
		expect(sim.replayRemaining).toBe(2);
		expect(sim.state.clock.tick).toBe(0);
		expect(sim.state.commands).toEqual([]);
	});

	const script = (sim: ReturnType<typeof createSim>) => {
		sim.step(10);
		sim.setSpeed(8);
		sim.enqueue({ type: 'injectFault', fault: 'mislabeledItem', target: { kind: 'station', id: 1 } });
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
		replayed.flush();
		expect(replayed.replayRemaining).toBe(0);
		expect(replayed.hash()).toBe(original.hash());
		expect(replayed.events.toJSON()).toEqual(original.events.toJSON());
	});

	it('replays a command recorded at the last tick once flushed, without another tick', () => {
		const original = createSim({ layout });
		original.step(1);
		original.pause();
		original.advance(100);
		expect(original.state.commands).toEqual([{ tick: 1, seq: 0, command: { type: 'pause' } }]);

		const replayed = createSim({ layout, replay: original.state.commands });
		replayed.step(1);
		expect(replayed.replayRemaining).toBe(1);
		replayed.flush();
		expect(replayed.state.clock.tick).toBe(1);
		expect(replayed.replayRemaining).toBe(0);
		expect(replayed.hash()).toBe(original.hash());
	});

	it('keeps its own copy of the replay log', () => {
		const log: CommandRecord[] = [{ tick: 0, seq: 0, command: { type: 'setSpeed', speed: 3 } }];
		const sim = createSim({ replay: log });
		(log[0] as { command: { speed: number } }).command.speed = 0;
		sim.flush();
		expect(sim.state.clock.speed).toBe(3);
	});

	it('applies a log entry for tick 0 before the first tick', () => {
		const sim = createSim({ replay: [{ tick: 0, seq: 0, command: { type: 'pause' } }] });
		sim.step(2);
		expect(sim.state.clock.paused).toBe(true);
	});

	it('rejects logs whose ticks go backwards, whose seq has gaps, or that hold bad records', () => {
		const pause = { type: 'pause' } as const;
		expect(() =>
			createSim({
				replay: [
					{ tick: 5, seq: 0, command: pause },
					{ tick: 3, seq: 1, command: { type: 'resume' } }
				]
			})
		).toThrow(/back in time/);
		expect(() => createSim({ replay: [{ tick: 0, seq: 1, command: pause }] })).toThrow(/seq must run/);
		expect(() => createSim({ replay: [{ tick: -1, seq: 0, command: pause }] })).toThrow(RangeError);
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
		{ type: 'injectFault', fault: 'commsLoss', target: { kind: 'robot', id: 3 }, atTick: 0 },
		{ type: 'resolveFault', faultId: 1 }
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
		{ type: 'updateSettings', settings: { pickers: new Array(1) } },
		{ type: 'injectFault', fault: 'meteor', target: null },
		{ type: 'injectFault', fault: 'robotStall', target: { kind: 'robot', id: 0 } },
		{ type: 'injectFault', fault: 'robotStall', target: { kind: 'dragon', id: 1 } },
		{ type: 'injectFault', fault: 'commsLoss', target: null },
		{ type: 'injectFault', fault: 'commsLoss', target: { kind: 'robot', id: 1 }, atTick: -1 },
		{ type: 'injectFault', fault: 'commsLoss', target: { kind: 'robot', id: 1 }, atTick: 1.5 },
		{ type: 'resolveFault', faultId: 0 },
		{ type: 'resolveFault' }
	])('rejects %j', (cmd) => {
		expect(isSimCommand(cmd)).toBe(false);
	});
});
