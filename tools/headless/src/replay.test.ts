/**
 * A replay file reproduces its run: recorded on the small floor with a scripted command log and a
 * checkpoint every 10 sim-minutes, written as JSON and read back, then played by the headless
 * runner, every checkpoint and the final hash match. A replay with one command changed doesn't, and
 * the CLI says so with exit code 1.
 */
import { type Checkpoint, parseReplay, presetScenario, REPLAY_FORMAT, REPLAY_VERSION, type Replay, simOptions } from '@manufact/protocol';
import { type CommandRecord, createSim, ENGINE_VERSION } from '@manufact/sim-core';
import { describe, expect, it } from 'vitest';
import { type Io, main, parseArgs, runReplay } from './cli';

const MINUTE = 600;
const scenario = { ...presetScenario('small'), seed: 42, settings: { robotFaultsPerHour: 6, podDropsPerHour: 2 } };

/** Runs 40 minutes with live commands, as the worker would record it. */
function record(): { replay: Replay; hash: string } {
	const sim = createSim(simOptions(scenario));
	const checkpoints: Checkpoint[] = [];
	for (let minute = 0; minute <= 40; minute++) {
		if (minute === 3) sim.enqueue({ type: 'updateSettings', settings: { ordersPerHour: 500 } });
		if (minute === 7) sim.enqueue({ type: 'injectFault', fault: 'robotStall', target: { kind: 'robot', id: 3 } });
		if (minute === 10) sim.pause();
		if (minute === 12) sim.resume();
		if (minute === 20) sim.setSpeed(8);
		sim.flush();
		if (minute % 10 === 0) checkpoints.push({ tick: sim.state.clock.tick, hash: sim.hash() });
		if (minute < 40) sim.step(MINUTE);
	}
	const replay: Replay = {
		format: REPLAY_FORMAT,
		version: REPLAY_VERSION,
		engine: ENGINE_VERSION,
		scenario,
		commands: sim.state.commands as CommandRecord[],
		endTick: sim.state.clock.tick,
		checkpoints
	};
	return { replay: JSON.parse(JSON.stringify(replay)), hash: sim.hash() };
}

function io(files: Record<string, string>) {
	const out: string[] = [];
	const err: string[] = [];
	const host: Io = {
		readFile: (path) => {
			const text = files[path];
			if (text === undefined) throw new Error(`no file ${path}`);
			return text;
		},
		out: (line) => out.push(line),
		err: (line) => err.push(line)
	};
	return { host, out, err };
}

describe('replay files', { timeout: 60_000 }, () => {
	const { replay, hash } = record();

	it('survive JSON and match every checkpoint and the final hash', () => {
		const parsed = parseReplay(JSON.stringify(replay));
		expect(parsed.ok).toBe(true);
		if (!parsed.ok) return;
		expect(parsed.replay).toEqual(replay);
		expect(parsed.replay.commands.map((r) => r.command.type)).toEqual(['updateSettings', 'injectFault', 'pause', 'resume', 'setSpeed']);
		const summary = runReplay(parseArgs(['--replay', 'r.json']), parsed.replay);
		expect(summary.verified).toEqual({ checked: 5, total: 5, complete: true, mismatches: [] });
		expect(summary.ticks).toBe(40 * MINUTE);
		expect(summary.stateHash).toBe(hash);
		expect(summary.replayRemaining).toBe(0);
	});

	it('reports each checkpoint a changed replay misses, and exits with 1', () => {
		const changed = structuredClone(replay);
		changed.commands[0] = { tick: 3 * MINUTE, seq: 0, command: { type: 'updateSettings', settings: { ordersPerHour: 400 } } };
		const { host, out } = io({ 'r.json': JSON.stringify(changed) });
		expect(main(['--replay', 'r.json'], host)).toBe(1);
		const summary = JSON.parse(out[0] as string);
		expect(summary.verified.checked).toBe(5);
		// Tick 0 comes before the change; every checkpoint after it differs.
		expect(summary.verified.mismatches.map((m: { tick: number }) => m.tick)).toEqual([10, 20, 30, 40].map((m) => m * MINUTE));
		expect(summary.verified.mismatches[0].expected).toBe(replay.checkpoints[1]?.hash);
	});

	it('exits with 0 for a replay that reproduces, and plays only as long as asked', () => {
		const { host, out, err } = io({ 'r.json': JSON.stringify(replay) });
		expect(main(['--replay', 'r.json'], host)).toBe(0);
		expect(JSON.parse(out[0] as string).verified).toEqual({ checked: 5, total: 5, complete: true, mismatches: [] });
		expect(err).toEqual([]);
		// Cut short on purpose: not a failure, but the summary and stderr say the end wasn't verified.
		const short = io({ 'r.json': JSON.stringify(replay) });
		expect(main(['--replay', 'r.json', '--ticks', String(15 * MINUTE)], short.host)).toBe(0);
		expect(JSON.parse(short.out[0] as string).verified).toEqual({ checked: 2, total: 5, complete: false, mismatches: [] });
		expect(short.err).toEqual([`replay cut short at tick ${15 * MINUTE}: 2 of 5 checkpoints checked; the end was not verified`]);
	});

	it("refuses another engine's replay with exit code 1", () => {
		const { host, err } = io({ 'r.json': JSON.stringify({ ...replay, engine: '0.0.1' }) });
		expect(main(['--replay', 'r.json'], host)).toBe(1);
		expect(err[0]).toMatch(
			/r\.json can't be replayed:\n {2}made with engine 0\.0\.1; this is .*; replays only reproduce on the same engine/
		);
	});
});
