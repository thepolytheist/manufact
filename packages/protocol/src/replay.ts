/**
 * Replay files: a recorded run as one JSON file. It holds the scenario as it was loaded, every
 * command the run applied with the tick it was applied at, how far the run went, and state hashes
 * taken along the way. Loading the scenario and replaying the commands reproduces the run exactly,
 * and the hashes prove it did, at each checkpoint.
 *
 * Unlike a scenario file, a replay made with a different engine version is refused: the engine
 * decides what each tick does, so another version's run can't be reproduced.
 */
import { type CommandRecord, ENGINE_VERSION, isSimCommand } from '@manufact/sim-core';
import { z } from 'zod';
import { formatIssue, type Scenario, ScenarioSchema } from './scenario';

export const REPLAY_FORMAT = 'manufact-replay';
export const REPLAY_VERSION = 1;

/** The state hash a run had at a tick boundary, once every command recorded at that tick was applied. */
export interface Checkpoint {
	tick: number;
	hash: string;
}

export interface Replay {
	format: typeof REPLAY_FORMAT;
	version: typeof REPLAY_VERSION;
	/** The engine version that recorded the run; only the same one reproduces it. */
	engine: string;
	/** The scenario as loaded. The commands replay every change made after that. */
	scenario: Scenario;
	/** Every command the run applied, in order. */
	commands: CommandRecord[];
	/** The furthest tick the run reached. */
	endTick: number;
	/** Hashes along the way, by tick. */
	checkpoints: Checkpoint[];
}

const tick = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

const RecordSchema = z
	.object({
		tick,
		seq: tick,
		command: z.custom<CommandRecord['command']>((v) => isSimCommand(v), 'not a valid sim command')
	})
	.strict();

const ReplayShape = z
	.object({
		format: z.literal(REPLAY_FORMAT),
		version: z.literal(REPLAY_VERSION),
		engine: z.string().max(50),
		scenario: ScenarioSchema,
		commands: z.array(RecordSchema),
		endTick: tick,
		checkpoints: z.array(z.object({ tick, hash: z.string().regex(/^[0-9a-f]{1,32}$/, 'must be a hex state hash') }).strict())
	})
	.strict()
	.superRefine((replay, ctx) => {
		replay.commands.forEach((r, i) => {
			if (r.seq !== i)
				ctx.addIssue({ code: 'custom', path: ['commands', i, 'seq'], message: `must be ${i}: records run 0, 1, 2, … in order` });
			const before = replay.commands[i - 1];
			if (before && r.tick < before.tick)
				ctx.addIssue({ code: 'custom', path: ['commands', i, 'tick'], message: `goes back in time (${r.tick} after ${before.tick})` });
			if (r.tick > replay.endTick)
				ctx.addIssue({ code: 'custom', path: ['commands', i, 'tick'], message: `is after endTick (${replay.endTick})` });
		});
		replay.checkpoints.forEach((c, i) => {
			const before = replay.checkpoints[i - 1];
			if (before && c.tick <= before.tick)
				ctx.addIssue({ code: 'custom', path: ['checkpoints', i, 'tick'], message: 'checkpoints must be in increasing tick order' });
			if (c.tick > replay.endTick)
				ctx.addIssue({ code: 'custom', path: ['checkpoints', i, 'tick'], message: `is after endTick (${replay.endTick})` });
		});
		// A replay that plays to its end checks its end: without this, a run could "pass" unchecked.
		if (replay.checkpoints.at(-1)?.tick !== replay.endTick)
			ctx.addIssue({ code: 'custom', path: ['checkpoints'], message: `must end with a checkpoint at endTick (${replay.endTick})` });
	});

export type ReplayResult = { ok: true; replay: Replay } | { ok: false; problems: string[] };

/**
 * Validates a replay: a parsed JSON value or JSON text (a replay file). `engine` is the engine that
 * would play it, this one by default; a replay recorded by any other is refused.
 */
export function parseReplay(input: unknown, engine: string = ENGINE_VERSION): ReplayResult {
	let value = input;
	if (typeof input === 'string') {
		try {
			value = JSON.parse(input);
		} catch (error) {
			return { ok: false, problems: [`not JSON: ${error instanceof Error ? error.message : String(error)}`] };
		}
	}
	const v = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
	if (v.format !== REPLAY_FORMAT) return { ok: false, problems: [`not a replay file (format should be "${REPLAY_FORMAT}")`] };
	if (typeof v.engine === 'string' && v.engine !== engine)
		return { ok: false, problems: [`made with engine ${v.engine}; this is ${engine}; replays only reproduce on the same engine`] };
	const result = ReplayShape.safeParse(value);
	if (result.success) return { ok: true, replay: result.data as Replay };
	return { ok: false, problems: result.error.issues.map((i) => formatIssue({ path: i.path, message: i.message })) };
}

/** True if `value` is a valid replay object for this engine. JSON text isn't one: parse it with `parseReplay`. */
export function isReplay(value: unknown): value is Replay {
	return typeof value === 'object' && value !== null && parseReplay(value).ok;
}
