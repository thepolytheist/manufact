import { presetScenario, ROBOT_STRIDE } from '@manufact/protocol';
import { beforeEach, describe, expect, it } from 'vitest';
import { Bridge, type WorkerLike } from './bridge';
import { initialState, useApp } from './store';

function fakeWorker() {
	const sent: unknown[] = [];
	const worker: WorkerLike = {
		postMessage: (m) => sent.push(m),
		onmessage: null,
		onerror: null,
		onmessageerror: null,
		terminate: () => {}
	};
	return { worker, sent, emit: (data: unknown) => worker.onmessage?.({ data } as MessageEvent) };
}

const frame = (tick: number, paused = false) => ({
	type: 'frame',
	tick,
	paused,
	speed: 1,
	actualSpeed: 1,
	head: 0,
	replaying: false,
	seekTarget: null,
	robots: new Float32Array(ROBOT_STRIDE)
});

describe('Bridge', () => {
	beforeEach(() => useApp.setState(initialState()));

	it('keeps the last two frames for interpolation', () => {
		let now = 0;
		const { worker, emit } = fakeWorker();
		const bridge = new Bridge(worker, () => now);
		emit(frame(1));
		now = 33;
		emit(frame(2));
		now = 66;
		emit(frame(3));
		expect(bridge.frames.prev).toMatchObject({ tick: 2, at: 33 });
		expect(bridge.frames.curr).toMatchObject({ tick: 3, at: 66 });
	});

	it('throttles clock updates, except for a pause', () => {
		let now = 0;
		const { worker, emit } = fakeWorker();
		new Bridge(worker, () => now);
		emit(frame(1));
		now = 30;
		emit(frame(2));
		expect(useApp.getState().clock.tick).toBe(1);
		now = 40;
		emit(frame(3, true));
		expect(useApp.getState().clock).toMatchObject({ tick: 3, paused: true });
		now = 200;
		emit(frame(4, true));
		expect(useApp.getState().clock.tick).toBe(4);
	});

	it('sends selections and overlays, and records them', () => {
		const { worker, sent } = fakeWorker();
		const bridge = new Bridge(worker);
		bridge.select({ kind: 'pod', id: 3 });
		bridge.setOverlays({ paths: true, heat: false });
		expect(sent).toEqual([
			{ run: 0, command: { type: 'select', ref: { kind: 'pod', id: 3 } } },
			{ run: 0, command: { type: 'overlays', paths: true, heat: false } }
		]);
		expect(useApp.getState()).toMatchObject({ selection: { kind: 'pod', id: 3 }, overlays: { paths: true, heat: false } });
	});

	it('stamps every command with its run, and each load starts the next run', () => {
		const { worker, sent } = fakeWorker();
		const bridge = new Bridge(worker);
		bridge.send({ type: 'load', scenario: presetScenario('small') });
		bridge.send({ type: 'pause' });
		bridge.send({ type: 'load', scenario: presetScenario('medium') });
		bridge.send({ type: 'resume' });
		expect((sent as { run: number; command: { type: string } }[]).map((e) => [e.run, e.command.type])).toEqual([
			[1, 'load'],
			[1, 'pause'],
			[2, 'load'],
			[2, 'resume']
		]);
	});

	it("drops an import's load when another load went out while its file was being read", () => {
		const { worker, sent } = fakeWorker();
		const bridge = new Bridge(worker);
		const slow = bridge.currentRun;
		// While the slow file is read, the user picks another scenario, and a second import starts.
		bridge.send({ type: 'load', scenario: presetScenario('medium') });
		const quick = bridge.currentRun;
		expect(bridge.loadIfStill(quick, { type: 'load', scenario: presetScenario('large') })).toBe(true);
		expect(bridge.loadIfStill(slow, { type: 'load', scenario: presetScenario('small') })).toBe(false);
		expect((sent as { run: number; command: { type: string } }[]).map((e) => e.run)).toEqual([1, 2]);
		expect(bridge.currentRun).toBe(2);
	});

	it('reports a malformed message instead of applying it', () => {
		const { worker, emit } = fakeWorker();
		new Bridge(worker);
		emit({ type: 'frame', robots: 'nope' });
		expect(useApp.getState().errors).toEqual([expect.stringContaining('malformed')]);
	});

	it('reports a worker that fails to start', () => {
		const { worker } = fakeWorker();
		new Bridge(worker);
		worker.onerror?.({ message: 'SyntaxError: bad module' } as ErrorEvent);
		expect(useApp.getState().errors).toEqual([expect.stringMatching(/failed to start or crashed: SyntaxError: bad module\. Reload/)]);
		expect(useApp.getState().stopped).toBe(true);
	});

	it("clears the worker's selection when a new floor is ready", () => {
		const { worker, sent, emit } = fakeWorker();
		const bridge = new Bridge(worker);
		// A click on the old floor while the load is in flight.
		bridge.select({ kind: 'robot', id: 3 });
		sent.length = 0;
		emit({
			type: 'ready',
			engineVersion: '0',
			scenario: presetScenario('small'),
			tickMs: 100,
			world: { facility: 'toteG2P', layout: { width: 1, depth: 1, cellSize: 1, cells: [], ways: [] }, stations: [], chargers: [], pods: [] }
		});
		expect(useApp.getState().selection).toBeNull();
		expect(sent).toEqual([{ run: 0, command: { type: 'select', ref: null } }]);
	});

	it('saves an exported CSV under a name from the running scenario', () => {
		const { worker, emit } = fakeWorker();
		const saved: [string, string, string][] = [];
		const bridge = new Bridge(
			worker,
			() => 0,
			(...file) => saved.push(file)
		);
		useApp.setState({ scenario: { ...presetScenario('small'), seed: 9 } });
		bridge.exportFile('orders');
		emit({ type: 'export', what: 'orders', text: 'order_id\r\n' });
		expect(saved).toEqual([['manufact-small-seed9-orders.csv', 'order_id\r\n', 'text/csv;charset=utf-8']]);
	});

	it('saves only exports it asked for, once each', () => {
		const { worker, emit } = fakeWorker();
		const saved: string[] = [];
		const bridge = new Bridge(
			worker,
			() => 0,
			(name) => saved.push(name)
		);
		useApp.setState({ scenario: { ...presetScenario('small'), seed: 9 } });
		emit({ type: 'export', what: 'replay', text: '{}' });
		expect(saved).toEqual([]);
		bridge.exportFile('metrics');
		emit({ type: 'export', what: 'orders', text: 'x' });
		emit({ type: 'export', what: 'metrics', text: 'x' });
		emit({ type: 'export', what: 'metrics', text: 'x' });
		expect(saved).toEqual(['manufact-small-seed9-metrics.csv']);
	});

	it('saves an exported replay as JSON, and starts a new run for an imported one', () => {
		const { worker, sent, emit } = fakeWorker();
		const saved: [string, string, string][] = [];
		const bridge = new Bridge(
			worker,
			() => 0,
			(...file) => saved.push(file)
		);
		useApp.setState({ scenario: { ...presetScenario('small'), seed: 9 } });
		bridge.exportFile('replay');
		emit({ type: 'export', what: 'replay', text: '{}\n' });
		expect(saved).toEqual([['manufact-small-seed9-replay.json', '{}\n', 'application/json']]);
		bridge.send({ type: 'pause' });
		bridge.send({ type: 'loadReplay', replay: {} as never });
		bridge.send({ type: 'pause' });
		const runs = (sent as { run: number }[]).map((e) => e.run).slice(-3);
		expect(runs).toEqual([runs[0], (runs[0] as number) + 1, (runs[0] as number) + 1]);
	});
});
