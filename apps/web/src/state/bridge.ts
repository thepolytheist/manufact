/**
 * The UI end of the worker channel. It starts the worker, sends commands, feeds messages to the
 * store, and keeps the last two pose frames for the 3D view to interpolate between. Frames stay
 * out of React: the scene reads `frames` every animation frame.
 */
import { type Command, type Envelope, type ExportKind, isWorkerMessage, type WorkerMessage } from '@manufact/protocol';
import type { EntityRef } from '@manufact/sim-core';
import { downloadText, exportFileName } from '../ui/files';
import { SocketWorker } from './socket';
import { dispatch, useApp } from './store';

export interface FrameSlot {
	robots: Float32Array;
	/** Sim tick the poses are at, fractional. */
	tick: number;
	/** When the frame arrived, in performance.now() ms. */
	at: number;
}

/** What the bridge needs of a Worker, so tests can stand in for one. */
export interface WorkerLike {
	postMessage(message: unknown): void;
	onmessage: ((event: MessageEvent) => void) | null;
	onerror: ((event: ErrorEvent) => void) | null;
	onmessageerror: ((event: MessageEvent) => void) | null;
	terminate(): void;
}

/** Store updates for the clock are throttled: the control bar doesn't need 30 renders a second. */
const CLOCK_EVERY_MS = 100;

export class Bridge {
	/** The two newest frames; the scene draws between them. */
	readonly frames: { prev: FrameSlot | null; curr: FrameSlot | null } = { prev: null, curr: null };
	private lastClock = Number.NEGATIVE_INFINITY;
	/** The run commands are meant for: each load starts the next one. */
	private run = 0;
	/** Exports asked for and not yet saved, by kind: only these become downloads. */
	private readonly pendingExports = new Map<ExportKind, number>();

	constructor(
		private readonly worker: WorkerLike,
		private readonly now: () => number = () => performance.now(),
		/** Saves a file for the user; a download in the browser. */
		private readonly save: (filename: string, text: string, type: string) => void = downloadText
	) {
		worker.onmessage = (event) => this.receive(event.data);
		// A worker that fails to load or crashes can't send an error message itself: report it here,
		// or the app would look as if it were still loading.
		worker.onerror = (event) =>
			dispatch({
				type: 'error',
				message: `the simulation worker failed to start or crashed${event.message ? `: ${event.message}` : ''}. Reload the page to try again.`,
				fatal: true
			});
		worker.onmessageerror = () => dispatch({ type: 'error', message: 'a message from the simulation worker could not be read' });
	}

	/**
	 * Sends a command stamped with the run it is meant for. A load starts a new run, so anything sent
	 * for the old one and still in flight is dropped by the worker instead of landing in the new run.
	 */
	send(command: Command): void {
		if (command.type === 'load' || command.type === 'loadReplay') this.run++;
		const envelope: Envelope = { run: this.run, command };
		this.worker.postMessage(envelope);
	}

	/** The run commands go to now. An import notes it before it waits for a file; see `loadIfStill`. */
	get currentRun(): number {
		return this.run;
	}

	/**
	 * Sends a load, unless another load went out since `run` was noted: a file that took long to read
	 * mustn't replace a run the user started after picking it. Returns whether it was sent.
	 */
	loadIfStill(run: number, command: Extract<Command, { type: 'load' | 'loadReplay' }>): boolean {
		if (this.run !== run) return false;
		this.send(command);
		return true;
	}

	select(ref: EntityRef | null): void {
		// Selecting something shows it in the inspector, which shares the settings panel's place.
		useApp.setState({ selection: ref, inspect: null, ...(ref ? { settingsOpen: false } : {}) });
		this.send({ type: 'select', ref });
	}

	/** Asks the worker for a file of the run (a CSV or a replay); it arrives as an `export` message and is saved. */
	exportFile(what: ExportKind): void {
		this.pendingExports.set(what, (this.pendingExports.get(what) ?? 0) + 1);
		this.send({ type: 'export', what });
	}

	setOverlays(overlays: { paths: boolean; heat: boolean }): void {
		useApp.setState({ overlays });
		this.send({ type: 'overlays', ...overlays });
	}

	receive(data: unknown): void {
		if (!isWorkerMessage(data)) {
			dispatch({ type: 'error', message: 'the worker sent a malformed message' });
			return;
		}
		const message: WorkerMessage = data;
		if (message.type === 'frame') {
			const at = this.now();
			this.frames.prev = this.frames.curr;
			this.frames.curr = { robots: message.robots, tick: message.tick, at };
			const clock = useApp.getState().clock;
			// Throttle clock renders, but never sit on a pause, speed or replay change.
			const same =
				clock.paused === message.paused &&
				clock.speed === message.speed &&
				clock.replaying === message.replaying &&
				clock.seekTarget === message.seekTarget;
			if (at - this.lastClock < CLOCK_EVERY_MS && same) return;
			this.lastClock = at;
		}
		if (message.type === 'export') {
			// A file is saved only in answer to the user's request: whatever is on the other end of a
			// sidecar socket can't start a download by itself.
			const pending = this.pendingExports.get(message.what) ?? 0;
			if (pending === 0) return;
			this.pendingExports.set(message.what, pending - 1);
			const { scenario } = useApp.getState();
			const replay = message.what === 'replay';
			const name = scenario ? exportFileName(scenario, message.what) : `manufact-${message.what}.${replay ? 'json' : 'csv'}`;
			this.save(name, message.text, replay ? 'application/json' : 'text/csv;charset=utf-8');
		}
		if (message.type === 'ready') {
			this.frames.prev = null;
			this.frames.curr = null;
			// The store clears the selection on ready. A click on the old floor while the load was in
			// flight reached the worker after the load, so it selected something in the new run: clear it there too.
			this.send({ type: 'select', ref: null });
		}
		dispatch(message);
	}

	dispose(): void {
		this.worker.terminate();
	}
}

/** The app's one bridge, set when the app starts. */
let current: Bridge | null = null;

/** Starts the sim: in a Web Worker, or in the sidecar at `sidecar` (a checked ws:// address, see `simTarget`). */
export function startBridge(sidecar: string | null = null): Bridge {
	current?.dispose();
	const worker = sidecar ? new SocketWorker(sidecar) : new Worker(new URL('../worker/sim.worker.ts', import.meta.url), { type: 'module' });
	current = new Bridge(worker);
	return current;
}

export function bridge(): Bridge {
	if (!current) throw new Error('the simulation worker has not started');
	return current;
}
