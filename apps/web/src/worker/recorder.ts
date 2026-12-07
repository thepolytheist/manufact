/**
 * Records the current branch of a run so the worker can go back in time: the full command log
 * (including a recorded future still being replayed), the furthest tick reached (the head), and
 * snapshots of the state along the way, each with its hash as a checkpoint.
 *
 * Snapshots are taken at tick boundaries once at least `minSimMs` of sim time has passed since the
 * last, and either `workMs` of wall time went into stepping since then (a heavy floor) or
 * `maxSimMs` of sim time passed (a light one). So a seek re-runs at most a few seconds of work on
 * any floor, without light floors snapshotting all the time. Where snapshots fall depends on wall
 * time; what a seek arrives at never does.
 *
 * Snapshots are stored compressed (the state without its layout, as JSON, through `codec`). When they
 * pass `budgetBytes`, every other older snapshot is dropped, always keeping the first (tick 0) and the
 * newest `keepNewest`: old times get sparser and seeking to them slower, but memory stays bounded.
 * Checkpoint hashes are tiny and are always kept.
 */
import type { CommandRecord, Sim, SimState } from '@manufact/sim-core';

/** Turns snapshot text into bytes and back. The worker uses gzip; tests use plain UTF-8. */
export interface Codec {
	encode(text: string): Promise<Uint8Array>;
	decode(bytes: Uint8Array): Promise<string>;
}

/** UTF-8 with no compression. */
export const plainCodec: Codec = {
	encode: async (text) => new TextEncoder().encode(text),
	decode: async (bytes) => new TextDecoder().decode(bytes)
};

/** gzip through the platform's CompressionStream (browsers, workers, Node 18+). */
export const gzipCodec: Codec = {
	encode: async (text) => bytesOf(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))),
	decode: async (bytes) =>
		new Response(new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('gzip'))).text()
};

async function bytesOf(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
	return new Uint8Array(await new Response(stream).arrayBuffer());
}

export interface Checkpoint {
	tick: number;
	hash: string;
}

/** Where a snapshot sits in the run: enough to restore it and carry on. */
export interface SnapshotInfo extends Checkpoint {
	/** `state.commands.length` when it was taken: the replay carries on from this record. */
	commands: number;
	/** The event log's length when it was taken: the restored sim's next event seq. */
	nextEventSeq: number;
}

interface Snapshot extends SnapshotInfo {
	data: Promise<Uint8Array>;
	/** Compressed size, once known. */
	bytes: number;
}

export interface RecorderOptions {
	codec?: Codec;
	budgetBytes?: number;
	minSimMs?: number;
	maxSimMs?: number;
	workMs?: number;
	keepNewest?: number;
}

export const RECORDER_DEFAULTS = {
	budgetBytes: 48 * 1024 * 1024,
	minSimMs: 60_000,
	maxSimMs: 600_000,
	workMs: 2000,
	keepNewest: 4
} as const;

export class Recorder {
	private readonly codec: Codec;
	private readonly opts: Required<Omit<RecorderOptions, 'codec'>>;
	private snapshots: Snapshot[] = [];
	private checkpointList: Checkpoint[] = [];
	/**
	 * Ticks of imported checkpoints this run hasn't matched yet. Their hash is the recording's
	 * evidence, so it is never replaced: a re-export carries a mismatch on instead of hiding it.
	 */
	private unconfirmed = new Set<number>();
	/** Every command record on this branch, in seq order, including any not replayed yet. */
	private records: CommandRecord[] = [];
	private headTick = 0;
	/** Wall ms spent stepping since the last snapshot. */
	private work = 0;

	constructor(options: RecorderOptions = {}) {
		this.codec = options.codec ?? plainCodec;
		this.opts = {
			budgetBytes: options.budgetBytes ?? RECORDER_DEFAULTS.budgetBytes,
			minSimMs: options.minSimMs ?? RECORDER_DEFAULTS.minSimMs,
			maxSimMs: options.maxSimMs ?? RECORDER_DEFAULTS.maxSimMs,
			workMs: options.workMs ?? RECORDER_DEFAULTS.workMs,
			keepNewest: Math.max(1, options.keepNewest ?? RECORDER_DEFAULTS.keepNewest)
		};
	}

	/** Starts a new timeline: a fresh run, or one replaying `log` (whose end is at `head`), with its checkpoints. */
	reset(log: readonly CommandRecord[] = [], head = 0, checkpoints: readonly Checkpoint[] = []): void {
		this.snapshots = [];
		this.checkpointList = checkpoints.map(({ tick, hash }) => ({ tick, hash }));
		this.unconfirmed = new Set(checkpoints.map((c) => c.tick));
		this.records = [...log];
		this.headTick = head;
		this.work = 0;
	}

	/** The furthest tick this branch has reached (or, for an imported replay, will reach). */
	get head(): number {
		return this.headTick;
	}

	/** Every command record on this branch. */
	get log(): readonly CommandRecord[] {
		return this.records;
	}

	get checkpoints(): readonly Checkpoint[] {
		return this.checkpointList;
	}

	/** The snapshots kept, oldest first (without their data). */
	get kept(): readonly SnapshotInfo[] {
		return this.snapshots.map(({ tick, hash, commands, nextEventSeq }) => ({ tick, hash, commands, nextEventSeq }));
	}

	/** Compressed bytes held by snapshots whose compression has finished. */
	get bytes(): number {
		return this.snapshots.reduce((n, s) => n + s.bytes, 0);
	}

	/** Counts wall time spent stepping, which brings the next snapshot closer on a heavy floor. */
	addWork(ms: number): void {
		if (ms > 0) this.work += ms;
	}

	/**
	 * Call at every tick boundary (after the sim applied the commands due): records commands the sim
	 * applied that the log doesn't hold yet, moves the head, and takes a snapshot when one is due.
	 */
	observe(sim: Sim): void {
		const { commands, clock } = sim.state;
		const recorded = this.records.length;
		for (let i = recorded; i < commands.length; i++) this.records.push(commands[i] as CommandRecord);
		// A checkpoint is the hash once every command of its tick is applied. Commands that arrive
		// later at the same tick (sent while paused, say) are part of it, so the hash moves with them.
		if (this.records.length > recorded) {
			const current = this.checkpointList.find((c) => c.tick === clock.tick);
			if (current && !this.unconfirmed.has(current.tick)) current.hash = sim.hash();
		}
		if (clock.tick > this.headTick) this.headTick = clock.tick;
		if (this.due(clock.tick, clock.tickMs)) this.take(sim);
	}

	private due(tick: number, tickMs: number): boolean {
		const last = this.snapshots.at(-1);
		if (!last) return true;
		if (tick <= last.tick) return false;
		const simMs = (tick - last.tick) * tickMs;
		return simMs >= this.opts.minSimMs && (this.work >= this.opts.workMs || simMs >= this.opts.maxSimMs);
	}

	/** Takes a snapshot of the sim now, whatever the schedule says. */
	take(sim: Sim): void {
		if (this.snapshots.some((s) => s.tick === sim.state.clock.tick)) return;
		const { layout: _layout, ...rest } = sim.state;
		const text = JSON.stringify(rest);
		const snapshot: Snapshot = {
			tick: sim.state.clock.tick,
			hash: sim.hash(),
			commands: sim.state.commands.length,
			nextEventSeq: sim.events.length,
			data: this.codec.encode(text),
			bytes: 0
		};
		this.snapshots.push(snapshot);
		this.snapshots.sort((a, b) => a.tick - b.tick);
		this.addCheckpoint({ tick: snapshot.tick, hash: snapshot.hash });
		this.work = 0;
		snapshot.data.then(
			(data) => {
				// Dropped meanwhile (a branch, a new run): nothing to count.
				if (!this.snapshots.includes(snapshot)) return;
				snapshot.bytes = data.byteLength;
				this.thin();
			},
			() => {
				// A snapshot that couldn't be compressed is useless: forget it, seeks use another.
				this.snapshots = this.snapshots.filter((s) => s !== snapshot);
			}
		);
	}

	private addCheckpoint(checkpoint: Checkpoint): void {
		if (this.checkpointList.some((c) => c.tick === checkpoint.tick)) return;
		this.checkpointList.push(checkpoint);
		this.checkpointList.sort((a, b) => a.tick - b.tick);
	}

	/** Over budget: drop every other snapshot between the first and the newest few, until under it. */
	private thin(): void {
		const { budgetBytes, keepNewest } = this.opts;
		while (this.bytes > budgetBytes) {
			const middle = this.snapshots.length - 1 - keepNewest;
			if (middle < 1) return;
			// Odd positions among the older ones go: 1, 3, 5, … (the first, at 0, always stays).
			this.snapshots = this.snapshots.filter((_, i) => i === 0 || i > middle || i % 2 === 0);
		}
	}

	/** The newest snapshot at or before `tick`. */
	nearest(tick: number): SnapshotInfo | null {
		let best: Snapshot | null = null;
		for (const s of this.snapshots) if (s.tick <= tick) best = s;
		return best && { tick: best.tick, hash: best.hash, commands: best.commands, nextEventSeq: best.nextEventSeq };
	}

	/** The saved state of the snapshot taken at `tick` (without its layout). */
	async load(tick: number): Promise<Omit<SimState, 'layout'>> {
		const snapshot = this.snapshots.find((s) => s.tick === tick);
		if (!snapshot) throw new Error(`no snapshot at tick ${tick}`);
		return JSON.parse(await this.codec.decode(await snapshot.data));
	}

	/**
	 * The run branches at `tick`: forget everything recorded after it (commands, snapshots,
	 * checkpoints, and an imported checkpoint at `tick` this run hasn't matched), and make it the head.
	 */
	truncate(tick: number, commandsApplied: number): CommandRecord[] {
		const dropped = this.records.slice(commandsApplied);
		this.records = this.records.slice(0, commandsApplied);
		this.snapshots = this.snapshots.filter((s) => s.tick <= tick);
		// From the cut the recording is this run's own: an imported hash at the cut tick that it
		// hasn't matched describes a state it never reached. Earlier unmatched ones stay as evidence.
		this.checkpointList = this.checkpointList.filter((c) => c.tick < tick || (c.tick === tick && !this.unconfirmed.has(tick)));
		for (const t of this.unconfirmed) if (t >= tick) this.unconfirmed.delete(t);
		this.headTick = tick;
		this.work = 0;
		return dropped;
	}

	/** Adds the hash at `tick` as a checkpoint (the head's, on export). */
	checkpoint(tick: number, hash: string): void {
		this.addCheckpoint({ tick, hash });
	}

	/** This run matched the imported checkpoint at `tick`: from now on it is the run's own, kept current. */
	confirm(tick: number): void {
		this.unconfirmed.delete(tick);
	}
}
