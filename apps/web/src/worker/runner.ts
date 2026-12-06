/**
 * The worker's loop, without the worker: it owns the Sim, paces it against wall time, applies
 * commands from the UI, and posts frames, diffs, inspector views and overlays on their own
 * cadences. `sim.worker.ts` wires it to `postMessage`; tests drive it with a fake clock.
 *
 * Pacing: each `loop()` adds the wall time since the last one, times the speed, to the ticks
 * owed, then runs ticks one at a time until it is caught up or has used its time budget. Past
 * the budget it drops the backlog (keeping the part-tick, which places robots between ticks), so
 * a floor too busy for the asked speed runs as fast as it can, and the frame says how fast that is.
 * Pausing and speed are sim commands: they are recorded and replayable, and apply at tick boundaries.
 *
 * The runner keeps the scenario as it now stands: the one loaded, plus each `updateSettings` and
 * `setSpeed` the sim applied (read from its command log, so a refused change never shows). It
 * posts a `scenario` message whenever that changes.
 *
 * Every command arrives stamped with the run it was meant for (`Envelope`); one for an older run is
 * dropped. A `Recorder` follows the run: its command log, its head, and snapshots to go back to.
 * The event log keeps the newest `RETAIN_EVENTS` events, so memory stays bounded on long runs.
 */
import { type Command, isEnvelope, parseScenario, type Scenario, simOptions, type WorkerMessage } from '@manufact/protocol';
import { createSim, ENGINE_VERSION, type EntityRef, get, metricsSummary, rows, type Sim, type SimState } from '@manufact/sim-core';
import { metricsCsv, ordersCsv } from './csv';
import { type Codec, Recorder, type RecorderOptions } from './recorder';
import {
	droppedPods,
	entityView,
	faultView,
	orderCounts,
	orderView,
	pathSegments,
	recentTimeline,
	reservationHeat,
	robotFrames,
	staticWorld,
	stationViews,
	tallyOrders,
	technicianViews,
	touched,
	touchedOrders
} from './views';

export interface RunnerHost {
	post(message: WorkerMessage, transfer?: Transferable[]): void;
	/** Wall clock in ms (performance.now in the worker). */
	now(): number;
	/** Compresses snapshots (gzip in the worker). Plain UTF-8 when left out. */
	codec?: Codec;
}

export interface RunnerOptions {
	/** Snapshot schedule and memory budget; see `Recorder`. */
	recorder?: Omit<RecorderOptions, 'codec'>;
	/** Newest events kept in the sim's event log. */
	retainEvents?: number;
}

/** How often each kind of message goes out, in wall ms. */
export const CADENCE = { frame: 33, diff: 250, inspect: 250, overlay: 500 } as const;
/** Wall time one loop may spend running ticks before it drops the backlog. */
export const STEP_BUDGET_MS = 25;
/** Longest wall gap counted between loops; a stalled or backgrounded worker doesn't try to catch up. */
export const MAX_GAP_MS = 250;
/** How far ahead the heat overlay looks: 30 sim-seconds at the default tick. */
export const HEAT_HORIZON_TICKS = 300;
/** Refused commands reported in one flush before the runner gives up on it. */
const MAX_REFUSALS = 1000;
/** Events the worker keeps (for timelines): about 10 hours of the small floor. Older ones are forgotten. */
export const RETAIN_EVENTS = 50_000;

export class Runner {
	private sim: Sim | null = null;
	private scenario: Scenario | null = null;
	/** Sim commands already folded into `scenario`. */
	private seenCommands = 0;
	/** Ticks owed to wall time, including the part-tick robots are drawn at. */
	private owed = 0;
	private lastWall: number | null = null;
	/** Events already turned into diffs. */
	private seenEvents = 0;
	/** The last metric sample's minute sent to the page. */
	private sentMinute = 0;
	/** Orders per status, kept up to date from events (see `tallyOrders`), and the event log length they cover. */
	private counts = orderCounts(null);
	private countedEvents = 0;
	private selected: EntityRef | null = null;
	private overlays = { paths: false, heat: false };
	private due = { frame: 0, diff: 0, inspect: 0, overlay: 0 };
	/** Set when the sim threw: the loop stops until the next load. */
	private failed = false;
	/** (wall, tick) samples over the last second, for the speed reached. */
	private samples: { wall: number; tick: number }[] = [];
	/** The run commands must be stamped with: the last load's. */
	private run = -1;
	readonly recorder: Recorder;
	private readonly retainEvents: number;

	constructor(
		private readonly host: RunnerHost,
		options: RunnerOptions = {}
	) {
		this.recorder = new Recorder({ ...options.recorder, ...(host.codec ? { codec: host.codec } : {}) });
		this.retainEvents = options.retainEvents ?? RETAIN_EVENTS;
	}

	get running(): boolean {
		return this.sim !== null && !this.failed;
	}

	/** The sim, for tests. */
	get current(): Sim | null {
		return this.sim;
	}

	handle(data: unknown): void {
		// A load whose scenario fails the schema says which fields are wrong, not just "malformed".
		const inner = typeof data === 'object' && data !== null ? (data as { command?: unknown }).command : undefined;
		if (typeof inner === 'object' && inner !== null && (inner as { type?: unknown }).type === 'load') {
			const parsed = parseScenario((inner as { scenario?: unknown }).scenario);
			if (!parsed.ok) {
				this.error(`can't load the scenario: ${parsed.problems.join('; ')}`);
				return;
			}
		}
		if (!isEnvelope(data)) {
			this.error(`malformed command: ${JSON.stringify(data)}`);
			return;
		}
		const message = data.command;
		if (message.type === 'load') {
			this.load(message.scenario, data.run);
			return;
		}
		const sim = this.sim;
		if (!sim) {
			this.error(`no scenario loaded; can't apply ${message.type}`);
			return;
		}
		// Meant for a run that has since been replaced: drop it.
		if (data.run !== this.run) return;
		this.attempt(() => this.apply(sim, message));
	}

	private apply(sim: Sim, command: Exclude<Command, { type: 'load' }>): void {
		switch (command.type) {
			case 'step':
				if (this.failed) return;
				this.flush(sim);
				sim.step(command.ticks);
				this.flush(sim);
				this.owed = 0;
				this.postFrame();
				this.postDiff();
				return;
			case 'select':
				this.selected = command.ref;
				if (command.ref) this.postInspect();
				return;
			case 'overlays':
				this.overlays = { paths: command.paths, heat: command.heat };
				this.postOverlay();
				return;
			case 'export': {
				const { state } = sim;
				const csv = command.what === 'metrics' ? metricsCsv(state.metrics.series, state.clock.tickMs) : ordersCsv(state);
				this.host.post({ type: 'export', what: command.what, csv });
				const forgotten = command.what === 'orders' ? forgottenOrders(state) : 0;
				if (forgotten > 0)
					this.notice(
						`The orders file covers the newest ${state.settings.keepShippedOrders.toLocaleString('en')} shipped orders; ${forgotten.toLocaleString('en')} earlier ones aren't kept.`
					);
				return;
			}
			default:
				sim.enqueue(command);
		}
	}

	private load(scenario: Scenario, run: number): void {
		// Build the new run and its ready message before touching the current one: if either fails,
		// the old run (and the page showing it) carries on, and the page is told the load failed.
		let sim: Sim;
		let ready: WorkerMessage;
		try {
			sim = createSim({ ...simOptions(scenario), retainEvents: this.retainEvents });
			if (scenario.speed !== 1) sim.setSpeed(scenario.speed);
			sim.flush();
			ready = {
				type: 'ready',
				engineVersion: ENGINE_VERSION,
				scenario,
				tickMs: sim.state.clock.tickMs,
				world: staticWorld(sim.state)
			};
		} catch (error) {
			this.error(`can't load the scenario: ${message(error)}`);
			return;
		}
		this.sim = sim;
		this.run = run;
		this.scenario = scenario;
		this.recorder.reset();
		this.recorder.observe(sim);
		this.seenCommands = sim.state.commands.length;
		this.owed = 0;
		this.lastWall = null;
		this.seenEvents = 0;
		this.sentMinute = 0;
		this.counts = orderCounts(sim.state);
		this.countedEvents = sim.events.length;
		this.selected = null;
		this.failed = false;
		this.samples = [];
		// Once the new run is in place, a failed post stops it like any other: the page shows it stopped.
		this.attempt(() => {
			this.host.post(ready);
			this.postFrame();
			this.postDiff();
			if (this.overlays.paths || this.overlays.heat) this.postOverlay();
		});
	}

	/** One pass: run the ticks wall time calls for, then post whatever is due. */
	loop(): void {
		const sim = this.sim;
		const wall = this.host.now();
		const gap = this.lastWall === null ? 0 : Math.min(MAX_GAP_MS, Math.max(0, wall - this.lastWall));
		this.lastWall = wall;
		if (!sim || this.failed) return;
		this.attempt(() => {
			this.flush(sim);
			const { clock } = sim.state;
			if (clock.paused) {
				this.owed = 0;
				return;
			}
			this.owed += (gap * clock.speed) / clock.tickMs;
			const stop = wall + STEP_BUDGET_MS;
			while (this.owed >= 1) {
				const before = this.host.now();
				sim.step(1);
				this.recorder.addWork(this.host.now() - before);
				this.owed -= 1;
				this.flush(sim);
				if (sim.state.clock.paused) {
					this.owed = 0;
					break;
				}
				if (this.host.now() >= stop) {
					this.owed -= Math.floor(this.owed);
					break;
				}
			}
		});
		if (this.failed) return;
		// Building and posting views reads the sim too: a throw here stops the run like one in a tick.
		this.attempt(() => {
			const now = this.host.now();
			if (now >= this.due.frame) this.postFrame();
			if (now >= this.due.diff) this.postDiff();
			if (this.selected && now >= this.due.inspect) this.postInspect();
			if ((this.overlays.paths || this.overlays.heat) && now >= this.due.overlay) this.postOverlay();
		});
	}

	/** The tick robots are drawn at: ticks done plus the part-tick owed. */
	private drawTick(): number {
		const sim = this.sim as Sim;
		return sim.state.clock.tick + (sim.state.clock.paused ? 0 : Math.min(this.owed, 0.999));
	}

	private postFrame(): void {
		const sim = this.sim as Sim;
		const now = this.host.now();
		this.due.frame = next(this.due.frame, CADENCE.frame, now);
		const { clock } = sim.state;
		this.samples.push({ wall: now, tick: clock.tick });
		while (this.samples.length > 2 && (this.samples[0] as { wall: number }).wall < now - 1000) this.samples.shift();
		const first = this.samples[0] as { wall: number; tick: number };
		const span = now - first.wall;
		const actualSpeed = clock.paused ? 0 : span > 0 ? ((clock.tick - first.tick) * clock.tickMs) / span : clock.speed;
		const robots = robotFrames(sim.state, this.drawTick());
		this.host.post({ type: 'frame', tick: this.drawTick(), paused: clock.paused, speed: clock.speed, actualSpeed, robots }, [
			robots.buffer
		]);
	}

	private postDiff(): void {
		const sim = this.sim as Sim;
		this.due.diff = next(this.due.diff, CADENCE.diff, this.host.now());
		const events = sim.events.since(this.seenEvents);
		this.seenEvents = sim.events.length;
		const orders = touchedOrders(events).flatMap((id) => {
			const order = get(sim.state.world.order, id);
			return order ? [orderView(order)] : [];
		});
		// Faults named by new events, and every open one: a fault can change without an event (a
		// pick using up an item fault sets its order and start), and there are only ever a few open.
		const open = rows(sim.state.world.fault).flatMap((f) => (f.phase === 'resolved' ? [] : [f.id]));
		const faults = [...new Set([...touched(events, 'fault'), ...open])]
			.sort((a, b) => a - b)
			.flatMap((id) => {
				const fault = get(sim.state.world.fault, id);
				return fault ? [faultView(fault)] : [];
			});
		// Samples newer than the last one sent; the series is in minute order, so walk back from its end.
		const { series } = sim.state.metrics;
		let first = series.length;
		while (first > 0 && (series[first - 1] as { minute: number }).minute > this.sentMinute) first--;
		const samples = series.slice(first);
		if (samples.length > 0) this.sentMinute = (samples.at(-1) as { minute: number }).minute;
		tallyOrders(this.counts, sim.events.since(this.countedEvents));
		this.countedEvents = sim.events.length;
		this.host.post({
			type: 'diff',
			tick: sim.state.clock.tick,
			orders,
			orderCounts: { ...this.counts },
			samples,
			stations: stationViews(sim.state),
			metrics: metricsSummary(sim.state),
			faults,
			technicians: technicianViews(sim.state),
			droppedPods: droppedPods(sim.state)
		});
	}

	private postInspect(): void {
		const sim = this.sim as Sim;
		const ref = this.selected as EntityRef;
		this.due.inspect = next(this.due.inspect, CADENCE.inspect, this.host.now());
		this.host.post({ type: 'inspect', ref, view: entityView(sim.state, ref), timeline: recentTimeline(sim.events, ref) });
	}

	private postOverlay(): void {
		const sim = this.sim;
		if (!sim) return;
		this.due.overlay = next(this.due.overlay, CADENCE.overlay, this.host.now());
		const paths = this.overlays.paths ? pathSegments(sim.state, this.drawTick()) : null;
		const heat = this.overlays.heat ? reservationHeat(sim.state, HEAT_HORIZON_TICKS) : null;
		const transfer = [paths?.buffer, heat?.buffer].filter((b): b is ArrayBuffer => b instanceof ArrayBuffer);
		this.host.post({ type: 'overlay', paths, heat, horizonTicks: HEAT_HORIZON_TICKS }, transfer);
	}

	/**
	 * Applies the commands due now. The sim refuses a bad command (an out-of-range setting, say)
	 * by throwing before it changes anything and drops it, so report it and apply the rest: a
	 * refused command doesn't stop the run.
	 */
	private flush(sim: Sim): void {
		for (let refused = 0; ; refused++) {
			try {
				sim.flush();
				break;
			} catch (error) {
				// Each refusal drops a live command, so this ends; a bound guards against one that doesn't.
				if (refused >= MAX_REFUSALS) throw error;
				this.error(`command refused: ${message(error)}`);
			}
		}
		this.recorder.observe(sim);
		// Outside the refusal handling: failing to tell the page is a real failure, not a refused command.
		this.followCommands(sim);
	}

	/** Folds settings and speed changes the sim has applied into the scenario, and tells the page. */
	private followCommands(sim: Sim): void {
		const { commands } = sim.state;
		if (this.seenCommands >= commands.length || !this.scenario) return;
		let scenario = this.scenario;
		for (const { command } of commands.slice(this.seenCommands)) {
			if (command.type === 'updateSettings') scenario = { ...scenario, settings: { ...scenario.settings, ...command.settings } };
			else if (command.type === 'setSpeed') scenario = { ...scenario, speed: command.speed };
		}
		this.seenCommands = commands.length;
		if (scenario === this.scenario) return;
		this.scenario = scenario;
		this.host.post({ type: 'scenario', scenario });
	}

	/** Runs `body`; a throw is posted as an error and stops the loop until the next load. Never swallowed. */
	private attempt(body: () => void): void {
		try {
			body();
		} catch (error) {
			this.failed = true;
			this.error(`the simulation stopped: ${message(error)}`, true);
		}
	}

	private notice(text: string): void {
		this.host.post({ type: 'notice', message: text });
	}

	private error(text: string, fatal = false): void {
		this.host.post(fatal ? { type: 'error', message: text, fatal } : { type: 'error', message: text });
	}

	/** The scenario running now, for tests. */
	get loaded(): Scenario | null {
		return this.scenario;
	}
}

/** The next due time: one period after the last, so loop jitter doesn't slow the cadence, but never in the past. */
function next(due: number, period: number, now: number): number {
	const after = due + period;
	return after > now ? after : now + period;
}

/** Shipped orders the sim no longer holds (see `keepShippedOrders`). */
function forgottenOrders(state: SimState): number {
	let held = 0;
	for (const order of rows(state.world.order)) if (order.status === 'shipped') held++;
	return state.metrics.ordersShipped - held;
}

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
