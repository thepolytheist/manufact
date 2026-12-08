import { gridSize } from '@manufact/layouts';
import {
	parseReplay,
	presetScenario,
	REPLAY_FORMAT,
	REPLAY_VERSION,
	type Replay,
	readRobot,
	robotCount,
	type Scenario,
	simOptions,
	type ToteDiff,
	type ToteWorld,
	type WorkerMessage
} from '@manufact/protocol';
import { createSim, ENGINE_VERSION } from '@manufact/sim-core';
import { describe, expect, it, vi } from 'vitest';
import { type Codec, plainCodec } from './recorder';
import { CADENCE, MAX_GAP_MS, Runner, type RunnerOptions, STEP_BUDGET_MS } from './runner';
import { orderCounts } from './views';

/** Set to make the next `staticWorld` call throw, as a broken floor would. */
const broken = vi.hoisted(() => ({ world: false }));
/** A message of `type` from a run on a tote floor. */
type ToteMessage<T extends WorkerMessage['type']> = T extends 'diff'
	? ToteDiff
	: T extends 'ready'
		? Extract<WorkerMessage, { type: 'ready' }> & { world: ToteWorld }
		: Extract<WorkerMessage, { type: T }>;

vi.mock('./views', async (importOriginal) => {
	const views = await importOriginal<typeof import('./views')>();
	return {
		...views,
		staticWorld: (...args: Parameters<typeof views.staticWorld>) => {
			if (broken.world) throw new Error('no floor to describe');
			return views.staticWorld(...args);
		}
	};
});

/** Sends `command` as the page would: stamped with the runner's current run, a load starting the next. */
const runs = new WeakMap<Runner, number>();
function send(runner: Runner, command: unknown): void {
	let run = runs.get(runner) ?? 0;
	const type = typeof command === 'object' && command !== null ? (command as { type?: unknown }).type : undefined;
	if (type === 'load' || type === 'loadReplay') runs.set(runner, ++run);
	runner.handle({ run, command });
}

const SCENARIO: Scenario = { ...presetScenario('small'), seed: 7, settings: { robots: 6, ordersPerHour: 600 } };

/** A runner on a fake clock. `tickClock` makes every clock read advance time, to exhaust the step budget. */
function setup(opts: { tickClock?: number; runner?: RunnerOptions; codec?: Codec } = {}) {
	let wall = 1000;
	const posts: WorkerMessage[] = [];
	const runner = new Runner(
		{
			post: (m) => posts.push(m),
			now: () => {
				wall += opts.tickClock ?? 0;
				return wall;
			},
			...(opts.codec ? { codec: opts.codec } : {})
		},
		opts.runner
	);
	// These runs are all on tote floors, so their ready and diff messages are tote ones.
	const of = <T extends WorkerMessage['type']>(type: T) => posts.filter((m) => m.type === type) as ToteMessage<T>[];
	/** Runs loops every `stepMs` of wall time for `ms`. */
	const run = (ms: number, stepMs = 20) => {
		for (let t = 0; t < ms; t += stepMs) {
			wall += stepMs;
			runner.loop();
		}
	};
	const loaded = (scenario = SCENARIO) => {
		send(runner, { type: 'load', scenario });
		runner.loop();
		return runner;
	};
	return { runner, posts, of, run, loaded, tick: () => runner.current?.state.clock.tick ?? -1 };
}

describe('Runner', () => {
	it('answers a load with the static world, a frame and a diff', () => {
		const { loaded, of } = setup();
		loaded();
		const [ready] = of('ready');
		expect(ready?.scenario).toEqual(SCENARIO);
		expect(ready?.world.layout.width).toBe(gridSize('small').width);
		expect(ready?.world.stations.length).toBeGreaterThan(0);
		expect(ready?.world.facility === 'toteG2P' && ready.world.pods.length).toBeGreaterThan(0);
		const frame = of('frame')[0];
		expect(frame && robotCount(frame.robots)).toBe(6);
		expect(of('diff')).toHaveLength(1);
	});

	it('refuses commands before a load, and malformed ones', () => {
		const { runner, of } = setup();
		send(runner, { type: 'pause' });
		send(runner, { type: 'explode' });
		send(runner, { type: 'load', scenario: { ...SCENARIO, settings: { robots: -1 } } });
		expect(of('error').map((e) => e.message)).toEqual([
			expect.stringContaining('no scenario loaded'),
			expect.stringContaining('malformed'),
			expect.stringContaining("can't load the scenario: settings.robots: must be a whole number")
		]);
		expect(runner.running).toBe(false);
	});

	it('runs ticks for wall time at the sim speed', () => {
		const { loaded, run, tick, runner } = setup();
		loaded();
		run(1000);
		expect(tick()).toBe(10);
		send(runner, { type: 'setSpeed', speed: 10 });
		run(1000);
		expect(tick()).toBe(110);
	});

	it('starts at the scenario speed, recorded as a command', () => {
		const { loaded, run, tick, runner } = setup();
		loaded({ ...SCENARIO, speed: 5 });
		run(1000);
		expect(tick()).toBe(50);
		expect(runner.current?.state.commands.map((c) => c.command)).toEqual([{ type: 'setSpeed', speed: 5 }]);
	});

	it('stops while paused, and steps exactly on request', () => {
		const { loaded, run, tick, runner, of } = setup();
		loaded();
		run(500);
		send(runner, { type: 'pause' });
		run(1000);
		const paused = tick();
		expect(paused).toBe(5);
		const frames = of('frame').length;
		send(runner, { type: 'step', ticks: 3 });
		expect(tick()).toBe(paused + 3);
		expect(of('frame').length).toBe(frames + 1);
		expect(of('frame').at(-1)?.paused).toBe(true);
		send(runner, { type: 'resume' });
		run(500);
		expect(tick()).toBe(paused + 8);
	});

	it('drops the backlog past its time budget, and reports the speed reached', () => {
		// Every clock read takes 1 ms, so a loop gets through about STEP_BUDGET_MS ticks.
		const { loaded, run, tick, runner, of } = setup({ tickClock: 1 });
		loaded({ ...SCENARIO, speed: 1000 });
		run(2000, 100);
		expect(tick()).toBeGreaterThan(0);
		// 2000 ms at 1000× is 20,000 ticks owed; 20 loops of the budget run 25 each.
		expect(tick()).toBeLessThanOrEqual(20 * STEP_BUDGET_MS);
		const last = of('frame').at(-1);
		expect(last?.speed).toBe(1000);
		expect(last?.actualSpeed).toBeGreaterThan(0);
		expect(last?.actualSpeed).toBeLessThan(1000);
		expect(runner.running).toBe(true);
	});

	it("doesn't catch up after a long gap", () => {
		const { loaded, run, tick } = setup();
		loaded();
		run(60_000, 60_000);
		expect(tick()).toBe(Math.floor(MAX_GAP_MS / 100));
	});

	it('posts frames, diffs and inspections on their cadences', () => {
		const { loaded, run, of, runner } = setup();
		loaded();
		send(runner, { type: 'select', ref: { kind: 'robot', id: 1 } });
		const start = { frame: of('frame').length, diff: of('diff').length, inspect: of('inspect').length };
		run(1000, 10);
		expect(of('frame').length - start.frame).toBeCloseTo(1000 / CADENCE.frame, -1);
		expect(of('diff').length - start.diff).toBe(4);
		expect(of('inspect').length - start.inspect).toBe(4);
		expect(of('inspect').at(-1)?.view?.entity).toBe('robot');
		send(runner, { type: 'select', ref: null });
		const after = of('inspect').length;
		run(1000, 10);
		expect(of('inspect').length).toBe(after);
	});

	it('draws robots between ticks', () => {
		const { loaded, run, of } = setup();
		loaded();
		run(1230, 10);
		const frame = of('frame').at(-1);
		expect(frame && frame.tick % 1).toBeGreaterThan(0);
		expect(frame && readRobot(frame.robots, 0).id).toBe(1);
	});

	it('sends each order once it changes, not every diff', () => {
		const { loaded, run, of } = setup();
		loaded({ ...SCENARIO, speed: 50, settings: { ...SCENARIO.settings, ordersPerHour: 3000 } });
		run(20_000, 50);
		const sent = of('diff').flatMap((d) => d.orders.map((o) => o.id));
		expect(sent.length).toBeGreaterThan(0);
		// An order goes out again only when it changed; most diffs carry few.
		const diffs = of('diff');
		const last = diffs.at(-1);
		expect(last?.metrics.ordersCreated).toBeGreaterThan(0);
		expect(new Set(sent).size).toBe(last?.metrics.ordersCreated);
		expect(last?.stations.length).toBeGreaterThan(0);
	});

	it('sends faults as they change, with the technicians and dropped pods', () => {
		const { loaded, run, of, runner } = setup();
		loaded({ ...SCENARIO, speed: 20 });
		run(200);
		send(runner, { type: 'injectFault', fault: 'robotStall', target: { kind: 'robot', id: 1 } });
		run(30_000, 50);
		const diffs = of('diff');
		const phases = diffs.flatMap((d) => d.faults.filter((f) => f.id === 1).map((f) => f.phase));
		expect(phases[0]).toBe('active');
		expect(phases.at(-1)).toBe('resolved');
		// An open fault goes out with every diff; once resolved, it goes out once more and then no longer.
		expect(phases.filter((p) => p === 'resolved')).toHaveLength(1);
		expect(phases.length).toBeLessThan(diffs.length);
		expect(diffs.at(-1)?.technicians).toHaveLength(2);
		expect(diffs.at(-1)?.droppedPods).toEqual([]);
	});

	it('sends an item fault as soon as a pick uses it up, before anyone notices it', () => {
		const { loaded, run, of, runner } = setup();
		loaded({ ...SCENARIO, speed: 20 });
		run(200);
		send(runner, { type: 'injectFault', fault: 'mislabeledItem', target: { kind: 'station', id: 1 } });
		run(60_000, 50);
		const sent = of('diff').flatMap((d) => d.faults.filter((f) => f.id === 1));
		// Its order and start are set by the pick, which names no fault; the page still hears of them.
		expect(sent.some((f) => f.phase === 'active' && f.orderId !== null)).toBe(true);
	});

	it('computes overlays only while one is on', () => {
		const { loaded, run, of, runner } = setup();
		loaded();
		run(2000);
		expect(of('overlay')).toHaveLength(0);
		send(runner, { type: 'overlays', paths: true, heat: true });
		const overlay = of('overlay').at(-1);
		const { width, depth } = gridSize('small');
		expect(overlay?.heat?.length).toBe(width * depth);
		expect(overlay?.paths).toBeInstanceOf(Float32Array);
		run(1000, 10);
		expect(of('overlay').length).toBe(1 + 1000 / CADENCE.overlay);
		send(runner, { type: 'overlays', paths: false, heat: false });
		const off = of('overlay').at(-1);
		expect(off?.paths).toBeNull();
		expect(off?.heat).toBeNull();
		const count = of('overlay').length;
		run(1000, 10);
		expect(of('overlay').length).toBe(count);
	});

	it('reports a refused command and keeps running', () => {
		const { loaded, run, tick, runner, of } = setup();
		loaded();
		// Valid in shape, refused by the sim: the charge target must stay above the threshold.
		send(runner, { type: 'updateSettings', settings: { chargeTarget: 0.1 } });
		run(1000);
		expect(of('error').map((e) => e.message)).toEqual([expect.stringContaining('command refused')]);
		expect(of('error')[0]?.fatal).toBeUndefined();
		expect(runner.running).toBe(true);
		expect(tick()).toBe(10);
	});

	it('sends each metric sample once, in order, and starts over on a load', () => {
		const { loaded, run, runner, of } = setup();
		loaded({ ...SCENARIO, speed: 100 });
		run(3000);
		const minutes = of('diff').flatMap((d) => d.samples.map((s) => s.minute));
		expect(minutes.length).toBeGreaterThan(2);
		expect(minutes).toEqual(Array.from({ length: minutes.length }, (_, i) => i + 1));
		expect(minutes.at(-1)).toBe(runner.current?.state.metrics.series.at(-1)?.minute);
		const counts = of('diff').at(-1)?.orderCounts;
		expect(counts && Object.values(counts).reduce((a, b) => a + b, 0)).toBe(runner.current?.state.metrics.ordersCreated);
		const before = of('diff').length;
		send(runner, { type: 'load', scenario: SCENARIO });
		run(500);
		expect(
			of('diff')
				.slice(before)
				.flatMap((d) => d.samples)
		).toEqual([]);
	});

	it('keeps order counts from events that match a full count, through faults and re-picks', () => {
		let wall = 1000;
		const diffs: ToteDiff[] = [];
		const runner = new Runner({ post: (m) => m.type === 'diff' && m.facility === 'toteG2P' && diffs.push(m), now: () => wall });
		const settings = { ...SCENARIO.settings, mislabelRate: 0.05, robotFaultsPerHour: 6, stationFaultsPerHour: 2, humanErrorRate: 0.02 };
		send(runner, { type: 'load', scenario: { ...SCENARIO, speed: 1000, settings } });
		let checked = 0;
		let exceptions = 0;
		// Two sim-hours (a diff each 250 ms of wall time, about 28), comparing each diff with a full count of the state it was made from.
		while ((runner.current?.state.clock.tick ?? 0) < 72_000) {
			wall += 20;
			const before = diffs.length;
			runner.loop();
			const state = runner.current?.state;
			if (diffs.length > before && state) {
				expect(diffs.at(-1)?.orderCounts).toEqual(orderCounts(state));
				exceptions = Math.max(exceptions, state.metrics.ordersException);
				checked++;
			}
		}
		expect(checked).toBeGreaterThan(20);
		expect(exceptions).toBeGreaterThan(0);
	}, 60_000);

	it('answers an export with the CSV asked for', () => {
		const { loaded, run, runner, of } = setup();
		loaded({ ...SCENARIO, speed: 100 });
		run(1000);
		send(runner, { type: 'export', what: 'metrics' });
		send(runner, { type: 'export', what: 'orders' });
		const [metrics, orders] = of('export');
		expect(metrics?.what).toBe('metrics');
		expect(metrics?.text.split('\r\n')[0]?.startsWith('﻿minute,day,sim_time,')).toBe(true);
		expect(metrics?.text.trimEnd().split('\r\n')).toHaveLength(1 + (runner.current?.state.metrics.series.length ?? 0));
		expect(orders?.text.trimEnd().split('\r\n')).toHaveLength(1 + (runner.current?.state.metrics.ordersCreated ?? 0));
	});

	it('follows the settings and speed changes the sim applies, and only those', () => {
		const { loaded, run, runner, of } = setup();
		loaded();
		expect(of('scenario')).toHaveLength(0);
		send(runner, { type: 'updateSettings', settings: { ordersPerHour: 90 } });
		send(runner, { type: 'setSpeed', speed: 2 });
		run(100);
		const after = { ...SCENARIO, speed: 2, settings: { ...SCENARIO.settings, ordersPerHour: 90 } };
		expect(of('scenario').at(-1)?.scenario).toEqual(after);
		expect(runner.loaded).toEqual(after);
		const sent = of('scenario').length;
		// Refused by the sim, so the scenario doesn't change and nothing is sent.
		send(runner, { type: 'updateSettings', settings: { chargeTarget: 0.1 } });
		send(runner, { type: 'pause' });
		run(100);
		expect(of('scenario')).toHaveLength(sent);
		expect(runner.loaded).toEqual(after);
	});

	it('stops, without throwing, when posting a view fails, and runs again after a load', () => {
		let wall = 1000;
		const posts: WorkerMessage[] = [];
		let breakFrames = false;
		const runner = new Runner({
			post: (m) => {
				if (breakFrames && m.type === 'frame') throw new Error('postMessage failed');
				posts.push(m);
			},
			now: () => wall
		});
		send(runner, { type: 'load', scenario: SCENARIO });
		runner.loop();
		breakFrames = true;
		wall += 100;
		expect(() => runner.loop()).not.toThrow();
		expect(posts.filter((m) => m.type === 'error')).toEqual([
			expect.objectContaining({ message: expect.stringContaining('postMessage failed'), fatal: true })
		]);
		expect(runner.running).toBe(false);
		breakFrames = false;
		send(runner, { type: 'load', scenario: SCENARIO });
		wall += 100;
		runner.loop();
		expect(runner.running).toBe(true);
	});

	it('stops when telling the page about an applied change fails, rather than calling it a refused command', () => {
		let wall = 1000;
		const posts: WorkerMessage[] = [];
		const runner = new Runner({
			post: (m) => {
				if (m.type === 'scenario') throw new Error('postMessage failed');
				posts.push(m);
			},
			now: () => wall
		});
		send(runner, { type: 'load', scenario: SCENARIO });
		runner.loop();
		send(runner, { type: 'updateSettings', settings: { ordersPerHour: 90 } });
		wall += 100;
		expect(() => runner.loop()).not.toThrow();
		const errors = posts.filter((m): m is Extract<WorkerMessage, { type: 'error' }> => m.type === 'error');
		expect(errors).toEqual([expect.objectContaining({ message: expect.stringContaining('postMessage failed'), fatal: true })]);
		expect(errors[0]?.message).not.toContain('command refused');
		expect(runner.running).toBe(false);
	});

	it('keeps the current run when a new one fails to build', () => {
		const { loaded, run, tick, runner, of } = setup();
		loaded();
		run(500);
		const before = runner.current;
		const readies = of('ready').length;
		broken.world = true;
		try {
			send(runner, { type: 'load', scenario: presetScenario('medium') });
		} finally {
			broken.world = false;
		}
		expect(of('error')).toEqual([expect.objectContaining({ message: expect.stringContaining('no floor to describe') })]);
		expect(of('error')[0]?.fatal).toBeUndefined();
		expect(of('ready')).toHaveLength(readies);
		expect(runner.current).toBe(before);
		expect(runner.loaded).toEqual(SCENARIO);
		run(500);
		expect(runner.running).toBe(true);
		expect(tick()).toBe(10);
	});

	it('stops the new run, without throwing, when announcing it fails', () => {
		let wall = 1000;
		const posts: WorkerMessage[] = [];
		const runner = new Runner({
			post: (m) => {
				if (m.type === 'ready') throw new Error('postMessage failed');
				posts.push(m);
			},
			now: () => wall
		});
		expect(() => send(runner, { type: 'load', scenario: SCENARIO })).not.toThrow();
		expect(posts.filter((m) => m.type === 'error')).toEqual([
			expect.objectContaining({ message: expect.stringContaining('postMessage failed'), fatal: true })
		]);
		expect(runner.running).toBe(false);
		wall += 1000;
		runner.loop();
		expect(posts.filter((m) => m.type === 'frame')).toHaveLength(0);
	});

	it('stops and says so when the sim throws, until the next load', () => {
		const { loaded, run, tick, runner, of } = setup();
		loaded();
		const sim = runner.current;
		if (!sim) throw new Error('not loaded');
		sim.step = () => {
			throw new Error('planner exploded');
		};
		run(1000);
		expect(of('error')).toEqual([expect.objectContaining({ message: expect.stringContaining('planner exploded'), fatal: true })]);
		expect(runner.running).toBe(false);
		const frames = of('frame').length;
		run(1000);
		expect(of('frame').length).toBe(frames);
		loaded();
		run(1000);
		expect(runner.running).toBe(true);
		expect(tick()).toBe(10);
	});
});

describe('Runner recording', () => {
	it('drops a command stamped with an older run', () => {
		const { runner, loaded, run, tick } = setup();
		loaded();
		run(100);
		// The page sent this for the first run, and it arrives after the second load.
		send(runner, { type: 'load', scenario: SCENARIO });
		runner.handle({ run: 1, command: { type: 'pause' } });
		runner.loop();
		expect(runner.current?.state.clock.paused).toBe(false);
		expect(runner.current?.state.commands).toEqual([]);
		runner.handle({ run: 2, command: { type: 'pause' } });
		runner.loop();
		expect(runner.current?.state.clock.paused).toBe(true);
		expect(tick()).toBeGreaterThanOrEqual(0);
	});

	it('keeps taking commands for the run it has after refusing a load', () => {
		const { runner, loaded, run, of } = setup();
		loaded();
		run(100);
		const before = runner.current;
		// Passes the schema, but sim-core refuses its first command: there is no robot 999.
		const replay: Replay = {
			format: REPLAY_FORMAT,
			version: REPLAY_VERSION,
			engine: ENGINE_VERSION,
			scenario: SCENARIO,
			commands: [{ tick: 0, seq: 0, command: { type: 'injectFault', fault: 'robotStall', target: { kind: 'robot', id: 999 } } }],
			endTick: 0,
			checkpoints: [{ tick: 0, hash: '0' }]
		};
		send(runner, { type: 'loadReplay', replay });
		expect(of('error').at(-1)?.message).toMatch(/^can't load the replay: /);
		expect(runner.current).toBe(before);
		// The page has moved on to the refused load's run number; its commands still reach the run it shows.
		send(runner, { type: 'pause' });
		runner.loop();
		expect(runner.current?.state.clock.paused).toBe(true);
		// The same after a scenario the schema refuses.
		send(runner, { type: 'load', scenario: { ...SCENARIO, seed: 1.5 } });
		expect(of('error').at(-1)?.message).toMatch(/^can't load the scenario: /);
		send(runner, { type: 'resume' });
		runner.loop();
		expect(runner.current?.state.clock.paused).toBe(false);
	});

	it('keeps memory bounded over a long run: snapshots, events and orders stay under their caps', { timeout: 120_000 }, async () => {
		const budgetBytes = 2_000_000;
		const { runner, loaded, run } = setup({
			runner: { retainEvents: 5000, recorder: { budgetBytes, keepNewest: 2 } }
		});
		loaded({ ...SCENARIO, speed: 1000, settings: { ...SCENARIO.settings, keepShippedOrders: 200 } });
		const sim = () => runner.current as NonNullable<typeof runner.current>;
		let most = { bytes: 0, events: 0, shipped: 0 };
		while (sim().state.clock.tick < 3 * 36_000) {
			run(250, 250);
			await new Promise((resolve) => setTimeout(resolve, 0));
			const { state, events } = sim();
			const shipped = Object.values(state.world.order.rows).filter((o) => o.status === 'shipped').length;
			most = {
				bytes: Math.max(most.bytes, runner.recorder.bytes),
				events: Math.max(most.events, events.length - events.firstSeq),
				shipped: Math.max(most.shipped, shipped)
			};
		}
		expect(most.bytes).toBeLessThanOrEqual(budgetBytes);
		expect(most.events).toBeLessThanOrEqual(5000 * 1.25);
		// Forgotten at each sim-minute; between, one carrier departure (up to about 120 orders here) can sit over the cap.
		expect(most.shipped).toBeLessThanOrEqual(200 + 150);
		expect(sim().events.length).toBeGreaterThan(5000 * 1.25);
		expect(sim().state.metrics.ordersShipped).toBeGreaterThan(400);
		expect(runner.recorder.checkpoints.length).toBeGreaterThan(runner.recorder.kept.length);
		expect(runner.recorder.head).toBe(sim().state.clock.tick);
	});
});

describe('Runner seeking', () => {
	const MINUTE = 600;
	const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

	/** A run recorded for 10 sim-minutes at speed 1000, a snapshot every sim-minute, with commands along the way, then paused. */
	async function recorded(codec?: Codec) {
		const t = setup({ runner: { recorder: { minSimMs: 60_000, maxSimMs: 60_000 } }, ...(codec ? { codec } : {}) });
		const { runner, loaded, run } = t;
		loaded({ ...SCENARIO, speed: 1000 });
		const sim = () => runner.current as NonNullable<typeof runner.current>;
		let changed = false;
		let faulted = false;
		while (sim().state.clock.tick < 10 * MINUTE) {
			run(20, 20);
			await settle();
			if (!changed && sim().state.clock.tick > 2 * MINUTE) {
				send(runner, { type: 'updateSettings', settings: { ordersPerHour: 900 } });
				changed = true;
			}
			if (!faulted && sim().state.clock.tick > 4 * MINUTE) {
				send(runner, { type: 'injectFault', fault: 'robotStall', target: { kind: 'robot', id: 2 } });
				faulted = true;
			}
		}
		send(runner, { type: 'pause' });
		runner.loop();
		await settle();
		const head = sim().state.clock.tick;
		expect(runner.recorder.head).toBe(head);
		expect(runner.recorder.log.map((r) => r.command.type)).toEqual(['setSpeed', 'updateSettings', 'injectFault', 'pause']);
		return { ...t, sim, head, headHash: sim().hash() };
	}

	/** Sends a seek and loops until it lands. */
	async function seek(runner: Runner, tick: number) {
		send(runner, { type: 'seek', tick });
		for (let i = 0; i < 100 && runner.seekTarget !== null; i++) {
			await settle();
			runner.loop();
		}
		expect(runner.seekTarget).toBeNull();
	}

	/** The state hash a straight replay of the recording reaches at `tick`. */
	function straight(runner: Runner, tick: number): string {
		const sim = createSim({ ...simOptions({ ...SCENARIO, speed: 1000 }), replay: runner.recorder.log });
		sim.step(tick);
		sim.flush();
		return sim.hash();
	}

	it('seeks back to the same state as a straight run, and plays on to the same head', { timeout: 60_000 }, async () => {
		const { runner, sim, head, headHash, of } = await recorded();
		for (const target of [3 * MINUTE + 17, MINUTE, 0, 7 * MINUTE]) {
			await seek(runner, target);
			expect(sim().state.clock.tick).toBe(target);
			expect(sim().hash()).toBe(straight(runner, target));
			expect(runner.isReplaying).toBe(true);
			const frame = of('frame').at(-1);
			expect(frame).toMatchObject({ replaying: true, head, seekTarget: null, paused: true });
		}
		// The full diff holds nothing from after the target.
		const full = of('diff')
			.filter((d) => d.full)
			.at(-1);
		expect(full?.samples.at(-1)?.minute).toBe(7);
		expect(full?.orders.length).toBeGreaterThan(0);
		expect(full?.orders.every((o) => o.createdTick <= 7 * MINUTE)).toBe(true);
		// Step on to the head: the same state as before, and live again.
		send(runner, { type: 'step', ticks: head - sim().state.clock.tick });
		expect(sim().state.clock.tick).toBe(head);
		expect(sim().hash()).toBe(headHash);
		expect(runner.isReplaying).toBe(false);
		expect(runner.recorder.log).toHaveLength(4);
	});

	it('plays and pauses while replaying without changing the recording', { timeout: 60_000 }, async () => {
		const { runner, sim, run, of, head } = await recorded();
		await seek(runner, 2 * MINUTE);
		send(runner, { type: 'setSpeed', speed: 500 });
		send(runner, { type: 'resume' });
		run(200, 20);
		expect(sim().state.clock.tick).toBeGreaterThan(2 * MINUTE);
		expect(of('frame').at(-1)).toMatchObject({ paused: false, speed: 500, replaying: true });
		expect(of('notice')).toEqual([]);
		expect(runner.recorder.log).toHaveLength(4);
		// Playing on reaches the head and carries on live at the chosen speed, the recorded pause passed over.
		while (sim().state.clock.tick <= head) run(50, 50);
		expect(runner.isReplaying).toBe(false);
		expect(sim().state.clock).toMatchObject({ paused: false, speed: 500 });
		expect(runner.recorder.log.slice(4).map((r) => [r.tick, r.command.type])).toEqual([
			[head, 'setSpeed'],
			[head, 'resume']
		]);
	});

	it('branches when a change is made while replaying', { timeout: 60_000 }, async () => {
		const { runner, sim, of } = await recorded();
		await seek(runner, 3 * MINUTE);
		const before = runner.recorder.kept.length;
		send(runner, { type: 'updateSettings', settings: { ordersPerHour: 100 } });
		runner.loop();
		expect(of('notice').at(-1)?.message).toMatch(/^Branched at Day 1 · 00:03:00: the recorded run after this point was discarded\.$/);
		expect(runner.isReplaying).toBe(false);
		expect(sim().replayRemaining).toBe(0);
		expect(runner.recorder.head).toBe(3 * MINUTE);
		expect(runner.recorder.kept.length).toBeLessThan(before);
		expect(runner.recorder.kept.every((k) => k.tick <= 3 * MINUTE)).toBe(true);
		// The recording now holds what came before, then the branch: the change (applied first, so a
		// refused one wouldn't branch), then the transport's pause.
		expect(runner.recorder.log.map((r) => [r.tick, r.command.type])).toEqual([
			[0, 'setSpeed'],
			[expect.any(Number), 'updateSettings'],
			[3 * MINUTE, 'updateSettings'],
			[3 * MINUTE, 'pause']
		]);
		expect(sim().state.settings.ordersPerHour).toBe(100);
	});

	it('finishes a seek whose snapshot was still decoding when a load was refused', { timeout: 60_000 }, async () => {
		// Decoding waits until the test lets it go.
		let release = () => {};
		let hold = false;
		const codec: Codec = {
			encode: plainCodec.encode,
			decode: async (bytes) => {
				if (hold) await new Promise<void>((resolve) => (release = resolve));
				return plainCodec.decode(bytes);
			}
		};
		const { runner, sim, of } = await recorded(codec);
		hold = true;
		send(runner, { type: 'seek', tick: 3 * MINUTE });
		await settle();
		expect(runner.seekTarget).toBe(3 * MINUTE);
		const replay: Replay = {
			format: REPLAY_FORMAT,
			version: REPLAY_VERSION,
			engine: ENGINE_VERSION,
			scenario: SCENARIO,
			commands: [{ tick: 0, seq: 0, command: { type: 'injectFault', fault: 'robotStall', target: { kind: 'robot', id: 999 } } }],
			endTick: 0,
			checkpoints: [{ tick: 0, hash: '0' }]
		};
		send(runner, { type: 'loadReplay', replay });
		expect(of('error').at(-1)?.message).toMatch(/^can't load the replay: /);
		release();
		for (let i = 0; i < 100 && runner.seekTarget !== null; i++) {
			await settle();
			runner.loop();
		}
		expect(runner.seekTarget).toBeNull();
		expect(sim().state.clock.tick).toBe(3 * MINUTE);
		expect(sim().hash()).toBe(straight(runner, 3 * MINUTE));
	});

	it("doesn't branch for a change the sim refuses", { timeout: 60_000 }, async () => {
		const { runner, sim, of, head } = await recorded();
		const fault = runner.recorder.log.find((r) => r.command.type === 'injectFault');
		await seek(runner, (fault?.tick ?? 0) + 1);
		const remaining = sim().replayRemaining;
		const log = runner.recorder.log.length;
		// Robot 2 already has this fault: the sim refuses another.
		send(runner, { type: 'injectFault', fault: 'robotStall', target: { kind: 'robot', id: 2 } });
		runner.loop();
		expect(of('error').at(-1)?.message).toMatch(/^command refused: /);
		expect(of('notice')).toEqual([]);
		expect(runner.isReplaying).toBe(true);
		expect(sim().replayRemaining).toBe(remaining);
		expect(runner.recorder.head).toBe(head);
		expect(runner.recorder.log).toHaveLength(log);
		// One the sim accepts still branches.
		send(runner, { type: 'injectFault', fault: 'robotStall', target: { kind: 'robot', id: 3 } });
		runner.loop();
		expect(of('notice').at(-1)?.message).toMatch(/^Branched at /);
		expect(runner.recorder.log.at(-2)?.command).toMatchObject({ type: 'injectFault', target: { id: 3 } });
	});

	it('keeps a pause sent just before a seek', { timeout: 60_000 }, async () => {
		const { runner, sim, run } = await recorded();
		send(runner, { type: 'step', ticks: 0 });
		// Live and playing, then a pause and a seek back arrive together, before the next boundary.
		send(runner, { type: 'resume' });
		runner.loop();
		run(20, 20);
		expect(sim().state.clock.paused).toBe(false);
		send(runner, { type: 'pause' });
		await seek(runner, 2 * MINUTE);
		expect(runner.isReplaying).toBe(true);
		const tick = sim().state.clock.tick;
		run(200, 20);
		expect(sim().state.clock.tick).toBe(tick);
	});

	it('counts orders from the state a seek lands on, however many events it re-ran', { timeout: 60_000 }, async () => {
		const t = setup({ runner: { retainEvents: 50, recorder: { minSimMs: 600_000, maxSimMs: 600_000 } } });
		t.loaded({ ...SCENARIO, speed: 1000 });
		const sim = () => t.runner.current as NonNullable<typeof t.runner.current>;
		while (sim().state.clock.tick < 6 * MINUTE) {
			t.run(20, 20);
			await settle();
		}
		send(t.runner, { type: 'pause' });
		t.runner.loop();
		await seek(t.runner, 5 * MINUTE);
		const full = t
			.of('diff')
			.filter((d) => d.full)
			.at(-1);
		expect(full?.orderCounts).toEqual(orderCounts(sim().state));
	});

	it('reports a seek in a frame as soon as it starts', { timeout: 60_000 }, async () => {
		const { runner, of } = await recorded();
		const frames = of('frame').length;
		send(runner, { type: 'seek', tick: 2 * MINUTE });
		expect(of('frame').slice(frames)[0]?.seekTarget).toBe(2 * MINUTE);
	});

	it('lets a newer seek replace one in progress, and refuses other changes meanwhile', { timeout: 60_000 }, async () => {
		const { runner, sim, of } = await recorded();
		send(runner, { type: 'seek', tick: 2 * MINUTE });
		send(runner, { type: 'updateSettings', settings: { ordersPerHour: 100 } });
		expect(of('notice').at(-1)?.message).toBe('Wait for the seek to finish.');
		await seek(runner, 5 * MINUTE);
		await settle();
		runner.loop();
		expect(sim().state.clock.tick).toBe(5 * MINUTE);
		expect(sim().state.settings.ordersPerHour).toBe(900);
		// Past the head is clamped to it.
		await seek(runner, 99 * MINUTE);
		expect(sim().state.clock.tick).toBe(runner.recorder.head);
		expect(runner.isReplaying).toBe(false);
	});

	/** Exports the recording as a replay file and reads it back. */
	function exported(runner: Runner, of: ReturnType<typeof setup>['of']): Replay {
		send(runner, { type: 'export', what: 'replay' });
		const text = of('export').at(-1)?.text as string;
		const parsed = parseReplay(text);
		if (!parsed.ok) throw new Error(parsed.problems.join('; '));
		return parsed.replay;
	}

	/** Loads a replay and plays it past its end. */
	function playReplay(t: ReturnType<typeof setup>, replay: Replay) {
		send(t.runner, { type: 'loadReplay', replay });
		t.runner.loop();
		expect(t.runner.isReplaying).toBe(true);
		for (let i = 0; i < 200 && (t.runner.current?.state.clock.tick ?? 0) < replay.endTick; i++) t.run(50, 50);
	}

	it('exports a replay that imports back, plays to the end and is verified', { timeout: 60_000 }, async () => {
		const { runner, of, head, headHash } = await recorded();
		const replay = exported(runner, of);
		expect(replay.scenario).toEqual({ ...SCENARIO, speed: 1000 });
		expect(replay.endTick).toBe(head);
		expect(replay.commands.map((r) => r.command.type)).toEqual(['setSpeed', 'updateSettings', 'injectFault', 'pause']);
		expect(replay.checkpoints.at(-1)).toEqual({ tick: head, hash: headHash });
		expect(replay.checkpoints.length).toBeGreaterThan(5);
		// A fresh worker plays it: every checkpoint matches, and the end is the same state.
		const other = setup();
		playReplay(other, replay);
		const sim = other.runner.current as NonNullable<typeof other.runner.current>;
		expect(other.of('ready').at(-1)?.scenario).toEqual(replay.scenario);
		expect(other.of('notice').map((n) => n.message)).toEqual([
			`Replay verified: all ${replay.checkpoints.length} checkpoints match the recording.`
		]);
		expect(other.of('error')).toEqual([]);
		expect(sim.state.clock.tick).toBeGreaterThanOrEqual(head);
		expect(other.runner.isReplaying).toBe(false);
		// Exported again, it is the same recording up to its old end.
		const again = exported(other.runner, other.of);
		expect(again.commands.slice(0, 4)).toEqual(replay.commands);
	});

	it('keeps the head in a replay exported while scrubbed back', { timeout: 60_000 }, async () => {
		const { runner, of, sim } = await recorded();
		// A head with no snapshot of its own: a few ticks past the last one.
		send(runner, { type: 'step', ticks: 7 });
		const head = sim().state.clock.tick;
		const headHash = sim().hash();
		expect(runner.recorder.kept.some((k) => k.tick === head)).toBe(false);
		await seek(runner, 2 * MINUTE);
		const replay = exported(runner, of);
		expect(replay.endTick).toBe(head);
		expect(replay.checkpoints.at(-1)).toEqual({ tick: head, hash: headHash });
	});

	it('says where a replay that does not reproduce diverges', { timeout: 60_000 }, async () => {
		const { runner, of } = await recorded();
		const replay = exported(runner, of);
		const changed = structuredClone(replay);
		const record = changed.commands[1] as Replay['commands'][number];
		record.command = { type: 'updateSettings', settings: { ordersPerHour: 901 } };
		const other = setup();
		playReplay(other, changed);
		const notices = other.of('notice').map((n) => n.message);
		expect(notices).toHaveLength(1);
		const first = changed.checkpoints.find((c) => c.tick > record.tick) as Replay['checkpoints'][number];
		expect(notices[0]).toMatch(/^Replay diverged at Day 1 · \d\d:\d\d:\d\d: this run doesn't reproduce the recording\.$/);
		expect(notices[0]).toContain(`00:0${Math.floor(first.tick / MINUTE)}:00`);
	});

	it('stops a replay whose recorded command is refused, and carries on live from there', { timeout: 60_000 }, () => {
		const replay: Replay = {
			format: REPLAY_FORMAT,
			version: REPLAY_VERSION,
			engine: ENGINE_VERSION,
			scenario: SCENARIO,
			// Passes the format check, but there is no fault 999 to resolve at tick 600.
			commands: [{ tick: 600, seq: 0, command: { type: 'resolveFault', faultId: 999 } }],
			endTick: 1200,
			// One checkpoint at the refused record's own tick: its hash is of a state this run never reaches.
			checkpoints: [
				{ tick: 600, hash: 'abc' },
				{ tick: 1200, hash: '0' }
			]
		};
		const t = setup();
		send(t.runner, { type: 'loadReplay', replay });
		t.runner.loop();
		expect(t.of('error')).toEqual([]);
		expect(t.runner.isReplaying).toBe(true);
		send(t.runner, { type: 'step', ticks: 900 });
		const sim = t.runner.current as NonNullable<typeof t.runner.current>;
		expect(t.of('notice').map((n) => n.message)).toEqual([
			expect.stringMatching(/^Replay stopped at Day 1 · 00:01:00: its recorded resolveFault was refused \(.+\); this run/)
		]);
		expect(t.of('error')).toEqual([]);
		expect(t.runner.isReplaying).toBe(false);
		expect(sim.replayRemaining).toBe(0);
		expect(sim.state.clock.tick).toBeGreaterThanOrEqual(900);
		// The recording now ends where the replay stopped, and goes on with the live run.
		expect(t.runner.recorder.log.some((r) => r.command.type === 'resolveFault')).toBe(false);
		// From the stop the recording is this run's own, checkpoint at the stop included: exported, it verifies.
		const again = exported(t.runner, t.of);
		const at600 = again.checkpoints.find((c) => c.tick === 600)?.hash;
		expect(at600).not.toBe('abc');
		const other = setup();
		send(other.runner, { type: 'loadReplay', replay: again });
		send(other.runner, { type: 'step', ticks: again.endTick });
		expect(other.of('notice').map((n) => n.message)).toEqual([expect.stringMatching(/^Replay verified: /)]);
	});

	it('ends a seek where a refused record stops the replay', { timeout: 60_000 }, async () => {
		const replay: Replay = {
			format: REPLAY_FORMAT,
			version: REPLAY_VERSION,
			engine: ENGINE_VERSION,
			scenario: SCENARIO,
			commands: [{ tick: 600, seq: 0, command: { type: 'resolveFault', faultId: 999 } }],
			endTick: 1200,
			checkpoints: [
				{ tick: 600, hash: 'abc' },
				{ tick: 1200, hash: '0' }
			]
		};
		const t = setup();
		send(t.runner, { type: 'loadReplay', replay });
		send(t.runner, { type: 'step', ticks: 300 });
		expect(t.of('notice')).toEqual([]);
		const diffs = t.of('diff').length;
		await seek(t.runner, 1100);
		const sim = t.runner.current as NonNullable<typeof t.runner.current>;
		// The seek's target lay in the recording the stop dropped: it ends at the stop, live, not at 1100.
		expect(sim.state.clock.tick).toBe(600);
		expect(t.runner.isReplaying).toBe(false);
		expect(t.runner.recorder.head).toBe(600);
		expect(t.of('notice').map((n) => n.message)).toEqual([
			expect.stringMatching(/^Replay stopped at Day 1 · 00:01:00: .*; the seek to Day 1 · 00:01:50 stopped here\. Carrying on live/)
		]);
		expect(t.of('error')).toEqual([]);
		expect(t.of('frame').at(-1)).toMatchObject({ seekTarget: null, replaying: false, head: 600 });
		expect(t.of('diff').slice(diffs).at(-1)?.full).toBe(true);
		// Further loops don't pick the old target up again.
		t.runner.loop();
		expect(sim.state.clock.tick).toBeLessThan(1100);
		expect(t.runner.isReplaying).toBe(false);
	});

	it('carries a mismatch at the end on into a re-export', { timeout: 60_000 }, async () => {
		const { runner, of, head, headHash } = await recorded();
		const replay = exported(runner, of);
		// The recording ends paused; the importing worker plays on, so going live resumes the sim at the head.
		expect(replay.commands.at(-1)?.command.type).toBe('pause');
		const wrong = structuredClone(replay);
		(wrong.checkpoints.at(-1) as Replay['checkpoints'][number]).hash = 'bad';
		const other = setup();
		playReplay(other, wrong);
		expect(other.of('notice').map((n) => n.message)).toEqual([expect.stringMatching(/^Replay diverged at /)]);
		const again = exported(other.runner, other.of);
		// The resume landed at the head, but the recording's hash there stays: a recipient sees the mismatch too.
		expect(again.commands.slice(4).map((r) => [r.tick, r.command.type])).toContainEqual([head, 'resume']);
		expect(again.checkpoints.find((c) => c.tick === head)?.hash).toBe('bad');
		// A matching end becomes the run's own checkpoint, and follows the commands added at the head.
		const good = setup();
		playReplay(good, replay);
		const fine = exported(good.runner, good.of);
		expect(fine.commands.slice(4).map((r) => [r.tick, r.command.type])).toContainEqual([head, 'resume']);
		const end = fine.checkpoints.find((c) => c.tick === head)?.hash;
		expect(end).not.toBe(headHash);
		const check = createSim({ ...simOptions(fine.scenario), replay: fine.commands });
		check.step(head);
		check.flush();
		expect(end).toBe(check.hash());
	});

	it("refuses another engine's replay, keeping the run it has", async () => {
		const { runner, of, head } = await recorded();
		const replay = exported(runner, of);
		send(runner, { type: 'loadReplay', replay: { ...replay, engine: '0.0.1' } });
		expect(of('error').at(-1)?.message).toMatch(
			/^can't load the replay: made with engine 0\.0\.1; this is .*; replays only reproduce on the same engine$/
		);
		expect(runner.current?.state.clock.tick).toBe(head);
	});

	it('stops verifying once a replay branches', { timeout: 60_000 }, async () => {
		const { runner, of } = await recorded();
		const replay = exported(runner, of);
		const other = setup();
		send(other.runner, { type: 'loadReplay', replay });
		other.runner.loop();
		other.run(20, 20);
		send(other.runner, { type: 'updateSettings', settings: { ordersPerHour: 100 } });
		for (let i = 0; i < 50; i++) other.run(50, 50);
		const notices = other.of('notice').map((n) => n.message);
		expect(notices).toHaveLength(1);
		expect(notices[0]).toMatch(/^Branched at /);
	});
});
