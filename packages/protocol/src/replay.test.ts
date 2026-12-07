import { ENGINE_VERSION } from '@manufact/sim-core';
import { describe, expect, it } from 'vitest';
import { isEnvelope } from './index';
import { isReplay, parseReplay, REPLAY_FORMAT, REPLAY_VERSION, type Replay } from './replay';
import { presetScenario } from './scenario';

const replay = (): Replay => ({
	format: REPLAY_FORMAT,
	version: REPLAY_VERSION,
	engine: ENGINE_VERSION,
	scenario: presetScenario('small'),
	commands: [
		{ tick: 0, seq: 0, command: { type: 'setSpeed', speed: 4 } },
		{ tick: 600, seq: 1, command: { type: 'updateSettings', settings: { ordersPerHour: 500 } } },
		{ tick: 900, seq: 2, command: { type: 'pause' } }
	],
	endTick: 1200,
	checkpoints: [
		{ tick: 0, hash: '0c9c481e568252' },
		{ tick: 1200, hash: '05a3b9d861f612' }
	]
});

const problems = (value: unknown) => {
	const result = parseReplay(value);
	return result.ok ? [] : result.problems;
};

describe('parseReplay', () => {
	it('reads a replay back from its JSON', () => {
		const result = parseReplay(JSON.stringify(replay()));
		expect(result).toEqual({ ok: true, replay: replay() });
	});

	it("refuses another engine's replay before anything else", () => {
		expect(problems({ ...replay(), engine: '0.5.0' })).toEqual([
			`made with engine 0.5.0; this is ${ENGINE_VERSION}; replays only reproduce on the same engine`
		]);
		expect(parseReplay({ ...replay(), engine: '9.9.9' }, '9.9.9').ok).toBe(true);
	});

	it('says when a file is not JSON or not a replay', () => {
		expect(problems('{oops')[0]).toMatch(/^not JSON/);
		expect(problems(presetScenario('small'))).toEqual(['not a replay file (format should be "manufact-replay")']);
		expect(problems(null)).toHaveLength(1);
	});

	it('names each problem by its field', () => {
		const r = replay();
		expect(problems({ ...r, scenario: { ...r.scenario, seed: 1.5 } })).toEqual([expect.stringMatching(/^scenario\.seed: /)]);
		expect(problems({ ...r, scenario: { ...r.scenario, settings: { robots: 10_000 } } })).toEqual([
			expect.stringMatching(/^scenario\.settings\.robots: /)
		]);
		const badCommand = { ...r, commands: [{ tick: 0, seq: 0, command: { type: 'setSpeed', speed: -1 } }] };
		expect(problems(badCommand)).toEqual(['commands.0.command: not a valid sim command']);
		expect(problems({ ...r, version: 2 })).toEqual([expect.stringMatching(/^version: /)]);
		expect(problems({ ...r, extra: true })).toEqual([expect.stringMatching(/extra/)]);
	});

	it('checks the command log runs in order and within the run', () => {
		const r = replay();
		const swap = (commands: Replay['commands']) => problems({ ...r, commands });
		expect(swap([{ ...(r.commands[0] as Replay['commands'][0]), seq: 1 }])).toEqual([
			'commands.0.seq: must be 0: records run 0, 1, 2, … in order'
		]);
		expect(
			swap([
				{ tick: 600, seq: 0, command: { type: 'pause' } },
				{ tick: 500, seq: 1, command: { type: 'resume' } }
			])
		).toEqual(['commands.1.tick: goes back in time (500 after 600)']);
		expect(swap([{ tick: 1201, seq: 0, command: { type: 'pause' } }])).toEqual(['commands.0.tick: is after endTick (1200)']);
	});

	it('checks the checkpoints are in order, within the run, and hashes', () => {
		const r = replay();
		const with_ = (checkpoints: Replay['checkpoints']) => problems({ ...r, checkpoints });
		const end = { tick: 1200, hash: 'ef' };
		expect(with_([{ tick: 600, hash: 'ab' }, { tick: 600, hash: 'cd' }, end])).toEqual([
			'checkpoints.1.tick: checkpoints must be in increasing tick order'
		]);
		expect(with_([{ tick: 0, hash: 'not a hash' }, end])).toEqual(['checkpoints.0.hash: must be a hex state hash']);
	});

	it('needs a checkpoint at the end, so playing it to the end checks something', () => {
		const r = replay();
		const with_ = (checkpoints: Replay['checkpoints']) => problems({ ...r, checkpoints });
		const missing = 'checkpoints: must end with a checkpoint at endTick (1200)';
		expect(with_([])).toEqual([missing]);
		expect(with_([{ tick: 0, hash: 'ab' }])).toEqual([missing]);
		expect(with_([{ tick: 5000, hash: 'ab' }])).toEqual(['checkpoints.0.tick: is after endTick (1200)', missing]);
		expect(with_([{ tick: 1200, hash: 'ab' }])).toEqual([]);
	});

	it('takes JSON text, but the isReplay guard takes only the object', () => {
		expect(isReplay(replay())).toBe(true);
		expect(isReplay(JSON.stringify(replay()))).toBe(false);
		expect(isEnvelope({ run: 1, command: { type: 'loadReplay', replay: JSON.stringify(replay()) } })).toBe(false);
		expect(isEnvelope({ run: 1, command: { type: 'loadReplay', replay: replay() } })).toBe(true);
	});
});
