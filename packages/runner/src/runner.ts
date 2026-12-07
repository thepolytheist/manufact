/**
 * The worker's loop, without the worker: it owns the Sim, paces it against wall time, applies
 * commands from the UI, and posts frames, diffs, inspector views and overlays on their own
 * cadences. Its hosts are the page's Web Worker (`apps/web/src/worker/sim.worker.ts`) and the
 * sidecar (`tools/sidecar`); tests drive it with a fake clock.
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
 *
 * Going back: `seek` restores the snapshot nearest before the target and re-runs the recorded
 * commands up to it, a budget's worth of ticks per loop so the page stays responsive. Behind the
 * head the runner is replaying: play, pause and speed are its own (`transport`), so they don't
 * change the recording, and the sim's recorded pauses are passed over. Any other command branches
 * the run: the recorded future is dropped and the command applies from here. Reaching the head
 * returns to live control, with the sim's clock set to match what the user had chosen.
 *
 * Replay files: `export {what: 'replay'}` writes the scenario as loaded, the command log, the head
 * and the recorder's checkpoints (plus the head's hash when the sim is there). `loadReplay` starts a
 * run that replays one from tick 0, and checks the state hash at each checkpoint it reaches: the
 * first mismatch says the run diverged; matching them all says it is verified.
 */
import {
	type Command,
	isEnvelope,
	parseReplay,
	parseScenario,
	REPLAY_FORMAT,
	REPLAY_VERSION,
	type Replay,
	type Scenario,
	simOptions,
	type WorkerMessage
} from '@manufact/protocol';
import {
	type CommandRecord,
	createSim,
	ENGINE_VERSION,
	type EntityRef,
	get,
	metricsSummary,
	restoreSim,
	rows,
	type Sim,
	type SimCommand,
	type SimState
} from '@manufact/sim-core';
import { metricsCsv, ordersCsv } from './csv';
import { formatClock } from './format';
import { type Codec, Recorder, type RecorderOptions, type SnapshotInfo } from './recorder';
import {
	droppedPods,
	entityView,
	faultView,
	fullDiffOrders,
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
	post(message: WorkerMessage, transfer?: ArrayBuffer[]): void;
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
/** Orders a full diff carries (the newest), matching what the page keeps. */
export const FULL_DIFF_ORDERS = 5000;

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
	/** The scenario as loaded: the recorded command log replays every change from it. */
	private loadedScenario: Scenario | null = null;
	/** Behind the head, replaying the recording; `transport` then holds play, pause and speed. */
	private replaying = false;
	private transport = { playing: true, speed: 1 };
	/** A seek in progress: `ready` once the sim to step from is in place. */
	private seeking: { target: number; id: number; ready: boolean } | null = null;
	private seeks = 0;
	/** The next diff is a full one (after a seek). */
	private fullDiff = false;
	/** An imported replay's checkpoints still to check, by tick; null when not verifying. */
	private verify: { checks: Map<number, string>; checked: Set<number>; total: number } | null = null;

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

	/** Where a seek in progress is heading, or null. */
	get seekTarget(): number | null {
		return this.seeking?.target ?? null;
	}

	/** Behind the head, replaying the recording. */
	get isReplaying(): boolean {
		return this.replaying;
	}

	handle(data: unknown): void {
		// A load whose scenario fails the schema says which fields are wrong, not just "malformed".
		const inner = typeof data === 'object' && data !== null ? (data as { command?: unknown }).command : undefined;
		const type = typeof inner === 'object' && inner !== null ? (inner as { type?: unknown }).type : undefined;
		const run = typeof data === 'object' && data !== null ? (data as { run?: unknown }).run : undefined;
		if (type === 'load') {
			const parsed = parseScenario((inner as { scenario?: unknown }).scenario);
			if (!parsed.ok) {
				this.refuseLoad(run, `can't load the scenario: ${parsed.problems.join('; ')}`);
				return;
			}
		}
		if (type === 'loadReplay') {
			const parsed = parseReplay((inner as { replay?: unknown }).replay);
			if (!parsed.ok) {
				this.refuseLoad(run, `can't load the replay: ${parsed.problems.join('; ')}`);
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
		if (message.type === 'loadReplay') {
			this.loadReplay(message.replay, data.run);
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

	/**
	 * A refused load keeps the run it had, under the refused load's number: the page has moved on to
	 * that number, so its next commands must still reach the run it shows. Anything still in flight
	 * for the old number is dropped, as after a load that worked.
	 */
	private refuseLoad(run: unknown, problem: string): void {
		if (typeof run === 'number' && Number.isSafeInteger(run) && run >= 0) this.run = run;
		this.error(problem);
	}

	private apply(sim: Sim, command: Exclude<Command, { type: 'load' | 'loadReplay' }>): void {
		switch (command.type) {
			case 'step':
				if (this.failed) return;
				if (this.seeking) {
					this.notice('Wait for the seek to finish.');
					return;
				}
				this.flush(sim);
				for (let i = 0; i < command.ticks; i++) {
					// Stop at the head so a step past it returns to live control first.
					sim.step(1);
					this.flush(sim);
					this.afterTick(sim);
				}
				this.owed = 0;
				this.postFrame();
				this.postDiff();
				return;
			case 'seek':
				this.seek(sim, command.tick);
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
				if (command.what === 'replay') {
					this.host.post({ type: 'export', what: 'replay', text: `${JSON.stringify(this.bundle(sim))}\n` });
					return;
				}
				const { state } = sim;
				const csv = command.what === 'metrics' ? metricsCsv(state.metrics.series, state.clock.tickMs) : ordersCsv(state);
				this.host.post({ type: 'export', what: command.what, text: csv });
				const forgotten = command.what === 'orders' ? forgottenOrders(state) : 0;
				if (forgotten > 0)
					this.notice(
						`The orders file covers the newest ${state.settings.keepShippedOrders.toLocaleString('en')} shipped orders; ${forgotten.toLocaleString('en')} earlier ones aren't kept.`
					);
				return;
			}
			default:
				if (this.replaying) {
					// Play, pause and speed while replaying are the runner's own: they don't change the recording.
					if (command.type === 'pause' || command.type === 'resume') {
						this.transport.playing = command.type === 'resume';
						this.owed = 0;
						this.postFrame();
						return;
					}
					if (command.type === 'setSpeed') {
						this.transport.speed = command.speed;
						this.postFrame();
						return;
					}
					if (this.seeking) {
						this.notice('Wait for the seek to finish.');
						return;
					}
					this.branchWith(sim, command);
					return;
				}
				sim.enqueue(command);
		}
	}

	/** Pause and speed as the page sees them: the transport's while replaying, else the sim clock's. */
	private play(sim: Sim): { paused: boolean; speed: number } {
		const { clock } = sim.state;
		return this.replaying ? { paused: !this.transport.playing, speed: this.transport.speed } : { paused: clock.paused, speed: clock.speed };
	}

	/** True while there is recorded run ahead of the sim. */
	private behind(sim: Sim): boolean {
		return sim.state.clock.tick < this.recorder.head || sim.replayRemaining > 0;
	}

	/** After each tick boundary while replaying: at the head, hand control back to the sim clock. */
	private afterTick(sim: Sim): void {
		if (this.replaying && !this.behind(sim)) this.goLive(sim);
	}

	/** Leaves replay: the sim clock takes over, set to the play state the user had chosen. */
	private goLive(sim: Sim): void {
		this.replaying = false;
		const { clock } = sim.state;
		if (clock.speed !== this.transport.speed) sim.setSpeed(this.transport.speed);
		if (clock.paused === this.transport.playing) {
			if (this.transport.playing) sim.resume();
			else sim.pause();
		}
		this.flush(sim);
	}

	/**
	 * A change made while replaying: apply it, and only if the sim accepts it, drop the recorded
	 * future and carry on live from here. A refused change leaves the recording as it was.
	 */
	private branchWith(sim: Sim, command: SimCommand): void {
		// The runner is at a boundary whose recorded commands are applied, so this applies only the change.
		sim.enqueue(command);
		try {
			sim.flush();
		} catch (error) {
			this.error(`command refused: ${message(error)}`);
			return;
		}
		this.branch(sim, sim.state.commands.length - 1);
		this.flush(sim);
	}

	/** Drops the recorded future after the first `kept` commands and goes live. */
	private branch(sim: Sim, kept: number): void {
		const { tick, tickMs } = sim.state.clock;
		sim.endReplay();
		this.recorder.truncate(tick, kept);
		// The run no longer follows the recording: there is nothing left to verify.
		this.verify = null;
		this.notice(`Branched at ${formatClock(tick, tickMs)}: the recorded run after this point was discarded.`);
		this.goLive(sim);
		// The cut tick's checkpoint is this run's own now; later commands at this tick keep it current.
		this.recorder.checkpoint(tick, sim.hash());
	}

	/** The recorded command due now that the sim hasn't applied, if there is one: it was refused. */
	private stuckRecord(sim: Sim): CommandRecord | null {
		if (sim.replayRemaining === 0) return null;
		const next = this.recorder.log[sim.state.commands.length];
		return next && next.tick === sim.state.clock.tick ? next : null;
	}

	/**
	 * A replayed command the sim refuses (a file whose commands don't fit its own run): the recording
	 * can't go on, so drop the rest of it and carry on live from here, like a divergence.
	 */
	private stopReplay(sim: Sim, record: CommandRecord, error: unknown): void {
		const { tick, tickMs } = sim.state.clock;
		sim.endReplay();
		this.recorder.truncate(tick, sim.state.commands.length);
		this.verify = null;
		// A seek running through the refused record ends here: its target lay in the recording just dropped.
		const seek = this.seeking;
		if (seek) {
			this.seeking = null;
			this.fullDiff = true;
			this.due.diff = 0;
		}
		const stopped = seek ? `; the seek to ${formatClock(seek.target, tickMs)} stopped here` : '';
		this.notice(
			`Replay stopped at ${formatClock(tick, tickMs)}: its recorded ${record.command.type} was refused (${message(error)}); ` +
				`this run doesn't reproduce the recording${stopped}. Carrying on live from here.`
		);
		this.goLive(sim);
		this.recorder.checkpoint(tick, sim.hash());
	}

	/** Starts going to `tick` (clamped to the recording); the loop finishes it. */
	private seek(sim: Sim, tick: number): void {
		const target = Math.min(Math.max(0, tick), this.recorder.head);
		const id = ++this.seeks;
		// Commands queued for this boundary (a pause just sent, say) apply first, or the restore would lose them.
		if (!this.seeking) this.flush(sim);
		// Leaving the head: keep its hash, so a replay exported from anywhere is checked to its end.
		if (!this.behind(sim)) this.recorder.checkpoint(sim.state.clock.tick, sim.hash());
		// Play state carries over: the transport takes over from wherever it was.
		const { paused, speed } = this.play(sim);
		this.transport = { playing: !paused, speed };
		this.replaying = true;
		this.owed = 0;
		this.seeking = { target, id, ready: false };
		// Tell the page at once, so it moves on from the target rather than from where the run was.
		this.postFrame();
		const snapshot = this.recorder.nearest(target);
		const now = sim.state.clock.tick;
		// Stepping on from here is cheaper than restoring when no snapshot is closer.
		if (now <= target && (snapshot === null || snapshot.tick <= now)) {
			this.seeking.ready = true;
			return;
		}
		if (snapshot === null) {
			this.seeking = null;
			this.error(`can't seek: no snapshot before ${formatClock(target, sim.state.clock.tickMs)}`);
			return;
		}
		this.recorder.load(snapshot.tick).then(
			(state) => {
				// Still this seek, on this sim: a load that went through replaced the sim (and cleared the
				// seek); a refused one only renumbered the run, and the seek carries on.
				if (this.seeking?.id !== id || this.sim !== sim || this.failed) return;
				this.attempt(() => this.restore(state, snapshot));
				if (this.seeking) this.seeking.ready = true;
			},
			(error) => {
				if (this.seeking?.id !== id) return;
				this.seeking = null;
				this.error(`can't seek: ${message(error)}`);
			}
		);
	}

	/** Puts a sim restored from `snapshot` in place of the current one. */
	private restore(state: Omit<SimState, 'layout'>, snapshot: SnapshotInfo): void {
		const old = this.sim as Sim;
		// Events before the snapshot, for timelines, if the current log holds them all the way up to it.
		const held = old.events.since(old.events.firstSeq).filter((e) => e.seq < snapshot.nextEventSeq);
		const events = held.at(-1)?.seq === snapshot.nextEventSeq - 1 ? held : [];
		const sim = restoreSim(
			{ ...state, layout: null },
			{
				...(old.state.layout ? { layout: old.state.layout } : {}),
				replay: this.recorder.log.slice(snapshot.commands) as CommandRecord[],
				events,
				nextEventSeq: snapshot.nextEventSeq,
				retainEvents: this.retainEvents
			}
		);
		this.sim = sim;
		this.seenEvents = sim.events.length;
		this.counts = orderCounts(sim.state);
		this.countedEvents = sim.events.length;
		this.samples = [];
		// The scenario as it stood at the snapshot: the one loaded plus the changes applied by then.
		this.seenCommands = 0;
		this.scenario = this.loadedScenario;
		this.followCommands(sim);
		if (this.scenario) this.host.post({ type: 'scenario', scenario: this.scenario });
	}

	/** Steps a seek towards its target within the loop's budget, and finishes it there. */
	private stepSeek(sim: Sim, stop: number): void {
		const seeking = this.seeking as { target: number };
		while (sim.state.clock.tick < seeking.target) {
			const before = this.host.now();
			sim.step(1);
			this.recorder.addWork(this.host.now() - before);
			this.flush(sim);
			if (this.ended()) return;
			if (this.host.now() >= stop) return;
		}
		this.flush(sim);
		if (this.ended()) return;
		this.seeking = null;
		this.fullDiff = true;
		this.replaying = true;
		this.afterTick(sim);
		this.due.diff = 0;
		this.postFrame();
		this.postDiff();
	}

	/** A refused record stopped the replay mid-seek, which ended the seek: show where the run stands. */
	private ended(): boolean {
		if (this.seeking) return false;
		this.postFrame();
		this.postDiff();
		return true;
	}

	private load(scenario: Scenario, run: number): void {
		this.start(run, scenario, null, () => {
			const sim = createSim({ ...simOptions(scenario), retainEvents: this.retainEvents });
			if (scenario.speed !== 1) sim.setSpeed(scenario.speed);
			return sim;
		});
	}

	/** Plays a recorded run from its start: the recording is the run's future, as after a seek back. */
	private loadReplay(replay: Replay, run: number): void {
		this.start(run, replay.scenario, replay, () =>
			createSim({ ...simOptions(replay.scenario), replay: replay.commands, retainEvents: this.retainEvents })
		);
	}

	private start(run: number, scenario: Scenario, replay: Replay | null, make: () => Sim): void {
		// Build the new run and its ready message before touching the current one: if either fails,
		// the old run (and the page showing it) carries on, and the page is told the load failed.
		let sim: Sim;
		let ready: WorkerMessage;
		try {
			sim = make();
			sim.flush();
			ready = {
				type: 'ready',
				engineVersion: ENGINE_VERSION,
				scenario,
				tickMs: sim.state.clock.tickMs,
				world: staticWorld(sim.state)
			};
		} catch (error) {
			this.refuseLoad(run, `can't load the ${replay ? 'replay' : 'scenario'}: ${message(error)}`);
			return;
		}
		this.sim = sim;
		this.run = run;
		this.scenario = scenario;
		this.loadedScenario = scenario;
		this.seeking = null;
		this.fullDiff = false;
		this.transport = { playing: true, speed: sim.state.clock.speed };
		this.recorder.reset(replay?.commands ?? [], replay?.endTick ?? 0, replay?.checkpoints ?? []);
		this.recorder.observe(sim);
		this.replaying = replay !== null && this.behind(sim);
		this.verify =
			replay && replay.checkpoints.length > 0
				? { checks: new Map(replay.checkpoints.map((c) => [c.tick, c.hash])), checked: new Set(), total: replay.checkpoints.length }
				: null;
		// A replay's scenario is the one it loaded; changes recorded at tick 0 are folded in below.
		this.seenCommands = replay ? 0 : sim.state.commands.length;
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
			this.followCommands(sim);
			this.check(sim);
			this.postFrame();
			this.postDiff();
			if (this.overlays.paths || this.overlays.heat) this.postOverlay();
		});
	}

	/** The run so far as a replay file: the scenario as loaded, the whole recording and its checkpoints. */
	private bundle(sim: Sim): Replay {
		const head = this.recorder.head;
		// The head's own hash, when the sim stands there, so a replay is checked to its very end.
		if (!this.behind(sim) && sim.state.clock.tick === head) this.recorder.checkpoint(head, sim.hash());
		return {
			format: REPLAY_FORMAT,
			version: REPLAY_VERSION,
			engine: ENGINE_VERSION,
			scenario: this.loadedScenario as Scenario,
			commands: this.recorder.log.map((r) => ({ tick: r.tick, seq: r.seq, command: r.command })),
			endTick: head,
			checkpoints: this.recorder.checkpoints.map(({ tick, hash }) => ({ tick, hash }))
		};
	}

	/** At a tick boundary of an imported replay: compares the hash with the recording's, if it has one here. */
	private check(sim: Sim): void {
		const verify = this.verify;
		if (!verify) return;
		const { tick, tickMs } = sim.state.clock;
		const expected = verify.checks.get(tick);
		if (expected === undefined || verify.checked.has(tick)) return;
		verify.checked.add(tick);
		if (sim.hash() === expected) this.recorder.confirm(tick);
		if (sim.hash() !== expected) {
			this.verify = null;
			this.notice(`Replay diverged at ${formatClock(tick, tickMs)}: this run doesn't reproduce the recording.`);
		} else if (verify.checked.size === verify.total) {
			this.verify = null;
			const which = verify.total === 1 ? 'its one checkpoint matches' : `all ${verify.total} checkpoints match`;
			this.notice(`Replay verified: ${which} the recording.`);
		}
	}

	/** One pass: run the ticks wall time calls for, then post whatever is due. */
	loop(): void {
		const sim = this.sim;
		const wall = this.host.now();
		const gap = this.lastWall === null ? 0 : Math.min(MAX_GAP_MS, Math.max(0, wall - this.lastWall));
		this.lastWall = wall;
		if (!sim || this.failed) return;
		const seeking = this.seeking;
		if (seeking) {
			// Waiting for the snapshot, or re-running towards the target: no pacing, just the budget.
			if (seeking.ready) this.attempt(() => this.stepSeek(this.sim as Sim, wall + STEP_BUDGET_MS));
			if (this.failed) return;
			this.attempt(() => {
				if (this.host.now() >= this.due.frame) this.postFrame();
			});
			return;
		}
		this.attempt(() => {
			this.flush(sim);
			let { paused, speed } = this.play(sim);
			if (paused) {
				this.owed = 0;
				return;
			}
			this.owed += (gap * speed) / sim.state.clock.tickMs;
			const stop = wall + STEP_BUDGET_MS;
			while (this.owed >= 1) {
				const before = this.host.now();
				sim.step(1);
				this.recorder.addWork(this.host.now() - before);
				this.owed -= 1;
				this.flush(sim);
				this.afterTick(sim);
				({ paused, speed } = this.play(sim));
				if (paused) {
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
		return sim.state.clock.tick + (this.play(sim).paused ? 0 : Math.min(this.owed, 0.999));
	}

	private postFrame(): void {
		const sim = this.sim as Sim;
		const now = this.host.now();
		this.due.frame = next(this.due.frame, CADENCE.frame, now);
		const { clock } = sim.state;
		const { paused, speed } = this.play(sim);
		this.samples.push({ wall: now, tick: clock.tick });
		while (this.samples.length > 2 && (this.samples[0] as { wall: number }).wall < now - 1000) this.samples.shift();
		const first = this.samples[0] as { wall: number; tick: number };
		const span = now - first.wall;
		const actualSpeed = paused ? 0 : span > 0 ? ((clock.tick - first.tick) * clock.tickMs) / span : speed;
		const robots = robotFrames(sim.state, this.drawTick());
		this.host.post(
			{
				type: 'frame',
				tick: this.drawTick(),
				paused,
				speed,
				actualSpeed,
				head: this.recorder.head,
				replaying: this.replaying,
				seekTarget: this.seeking?.target ?? null,
				robots
			},
			[robots.buffer as ArrayBuffer]
		);
	}

	private postDiff(): void {
		const sim = this.sim as Sim;
		this.due.diff = next(this.due.diff, CADENCE.diff, this.host.now());
		const events = sim.events.since(this.seenEvents);
		this.seenEvents = sim.events.length;
		const full = this.fullDiff;
		this.fullDiff = false;
		// A full diff (after a seek) carries the newest orders and every fault, replacing the page's.
		const orderIds = full ? fullDiffOrders(sim.state, FULL_DIFF_ORDERS) : touchedOrders(events);
		const orders = orderIds.flatMap((id) => {
			const order = get(sim.state.world.order, id);
			return order ? [orderView(order)] : [];
		});
		// Faults named by new events, and every open one: a fault can change without an event (a
		// pick using up an item fault sets its order and start), and there are only ever a few open.
		const open = rows(sim.state.world.fault).flatMap((f) => (full || f.phase !== 'resolved' ? [f.id] : []));
		const faults = [...new Set([...touched(events, 'fault'), ...open])]
			.sort((a, b) => a - b)
			.flatMap((id) => {
				const fault = get(sim.state.world.fault, id);
				return fault ? [faultView(fault)] : [];
			});
		// Samples newer than the last one sent; the series is in minute order, so walk back from its end.
		const { series } = sim.state.metrics;
		let first = series.length;
		while (!full && first > 0 && (series[first - 1] as { minute: number }).minute > this.sentMinute) first--;
		if (full) first = 0;
		const samples = series.slice(first);
		if (full) this.sentMinute = samples.at(-1)?.minute ?? 0;
		else if (samples.length > 0) this.sentMinute = (samples.at(-1) as { minute: number }).minute;
		// After a seek, count from the state it landed on: the re-run's events may not all be held any more.
		if (full) this.counts = orderCounts(sim.state);
		else tallyOrders(this.counts, sim.events.since(this.countedEvents));
		this.countedEvents = sim.events.length;
		this.host.post({
			type: 'diff',
			tick: sim.state.clock.tick,
			...(full ? { full } : {}),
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
				// A recorded command the sim refuses stays queued and would fail every boundary from here.
				const stuck = this.stuckRecord(sim);
				if (stuck) {
					this.stopReplay(sim, stuck, error);
					continue;
				}
				// Each refusal drops a live command, so this ends; a bound guards against one that doesn't.
				if (refused >= MAX_REFUSALS) throw error;
				this.error(`command refused: ${message(error)}`);
			}
		}
		this.recorder.observe(sim);
		this.check(sim);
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
