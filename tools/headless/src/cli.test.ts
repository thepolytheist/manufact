import { palletPresetScenario, presetScenario } from '@manufact/protocol';
import { describe, expect, it } from 'vitest';
import { inputPath, parseArgs, parseCommandLog, readScenario, run, scenarioFromFlags } from './cli';

describe('parseArgs', () => {
	it('has defaults', () => {
		expect(parseArgs([])).toEqual({ preset: 'small', seed: 1, ticks: 600 });
	});

	it('parses flags', () => {
		expect(parseArgs(['--preset', 'large', '--ticks', '10', '--seed', '-7'])).toEqual({
			preset: 'large',
			seed: -7,
			ticks: 10,
			duration: 'ticks'
		});
		expect(parseArgs(['--ticks', '0']).ticks).toBe(0);
		expect(parseArgs(['--commands', 'log.jsonl']).commands).toBe('log.jsonl');
		expect(parseArgs(['--robots', '200', '--orders-per-hour', '1000']).settings).toEqual({ robots: 200, ordersPerHour: 1000 });
	});

	it('converts hours to ticks', () => {
		expect(parseArgs(['--hours', '1']).ticks).toBe(36_000);
		expect(parseArgs(['--hours', '0.5']).ticks).toBe(18_000);
	});

	it('rejects bad input', () => {
		expect(() => parseArgs(['--preset', 'huge'])).toThrow(/Unknown preset/);
		expect(() => parseArgs(['--ticks', '-3'])).toThrow(/non-negative/);
		expect(() => parseArgs(['--ticks', ''])).toThrow(/non-negative/);
		expect(() => parseArgs(['--ticks', '  '])).toThrow(/non-negative/);
		expect(() => parseArgs(['--hours', 'x'])).toThrow(/non-negative/);
		expect(() => parseArgs(['--seed', '1.5'])).toThrow(/integer/);
		expect(() => parseArgs(['--ticks', '5', '--hours', '1'])).toThrow(/not both/);
		expect(() => parseArgs(['--ticks', '9007199254740993'])).toThrow(/2\^53/);
		expect(() => parseArgs(['--hours', '1e300'])).toThrow(/too long/);
		expect(() => parseArgs(['--ticks'])).toThrow(/Unexpected argument/);
		expect(() => parseArgs(['--commands', ''])).toThrow(/needs a file path/);
		expect(() => parseArgs(['--commands', '  '])).toThrow(/needs a file path/);
		expect(() => parseArgs(['--wat', '1'])).toThrow(/Unexpected argument/);
		expect(() => parseArgs(['--robots', '2.5'])).toThrow(/--robots must be a positive integer/);
		expect(() => parseArgs(['--robots', '0'])).toThrow(/--robots must be a positive integer/);
		expect(parseArgs(['--orders-per-hour', '0']).settings).toEqual({ ordersPerHour: 0 });
		expect(parseArgs(['--facility', 'toteG2P']).facility).toBe('toteG2P');
		expect(() => parseArgs(['--facility', 'moonBase'])).toThrow(/Unknown facility "moonBase"/);
		expect(() => parseArgs(['--scenario', 's.json', '--facility', 'toteG2P'])).toThrow(/drop --facility/);
		// Naming tote runs the same scenario as leaving it out, so its exported files and hashes stay as they were.
		expect(scenarioFromFlags(parseArgs(['--facility', 'toteG2P']))).toEqual(scenarioFromFlags(parseArgs([])));
		expect(() => parseArgs(['--orders-per-hour', '-1'])).toThrow(/--orders-per-hour must be/);
	});

	it('reads a pallet floor preset, in either flag order', () => {
		const scenario = scenarioFromFlags(parseArgs(['--preset', 'medium', '--facility', 'palletShip', '--seed', '3']));
		expect(scenario).toEqual({ ...palletPresetScenario('medium'), seed: 3 });
		expect(() => parseArgs(['--facility', 'palletShip', '--preset', 'large'])).toThrow(
			/Unknown preset "large" for this facility; use small, medium/
		);
		expect(() => parseArgs(['--preset', 'huge'])).toThrow(/Unknown preset "huge"/);
	});

	it("runs a congestion floor, with its planning figures and the planner's wall-clock time", () => {
		const summary = run(parseArgs(['--facility', 'congestion', '--ticks', '300']));
		expect(summary.preset).toBe('small');
		expect(summary.entities.robot).toBe(48);
		expect(summary.metrics.planning?.totals.planner.calls).toBeGreaterThan(0);
		expect(summary.planningWall?.calls).toBe(summary.metrics.planning?.totals.planner.calls);
		expect(summary.planningWall?.runMs).toBeGreaterThanOrEqual(summary.planningWall?.ms ?? 0);
		// Timing the planner leaves the run as it would be without.
		const again = run(parseArgs(['--facility', 'congestion', '--ticks', '300']));
		expect(again.stateHash).toBe(summary.stateHash);
		expect(run(parseArgs(['--ticks', '50'])).planningWall).toBeUndefined();
	});

	it('runs a pallet floor and counts its own tables and pallet moves', () => {
		const summary = run(parseArgs(['--facility', 'palletShip', '--ticks', '6000']));
		expect(Object.keys(summary.entities)).toContain('trailer');
		expect(Object.keys(summary.entities)).not.toContain('tote');
		expect(summary.tasksDone).toBeGreaterThan(0);
		expect(summary.metrics.pallet?.trailersIn).toBeGreaterThan(0);
	});
});

describe('--replay', () => {
	it('takes a replay file, with or without a duration', () => {
		expect(parseArgs(['--replay', 'r.json'])).toEqual({ preset: 'small', seed: 1, ticks: 600, replay: 'r.json' });
		expect(parseArgs(['--replay', 'r.json', '--hours', '1']).duration).toBe('hours');
	});

	it('refuses the flags a replay sets itself', () => {
		for (const flags of [
			['--scenario', 's.json'],
			['--commands', 'log.jsonl'],
			['--preset', 'large'],
			['--seed', '3'],
			['--robots', '5'],
			['--orders-per-hour', '100']
		]) {
			expect(() => parseArgs(['--replay', 'r.json', ...flags])).toThrow(
				`--replay holds its own scenario and command log; drop ${flags[0]}`
			);
		}
		expect(() => parseArgs(['--replay', ' '])).toThrow(/--replay needs a file path/);
	});
});

describe('parseCommandLog', () => {
	it('reads one record per line, skipping blank lines', () => {
		const text = '{"tick":0,"seq":0,"command":{"type":"pause"}}\n\n{"tick":4,"seq":1,"command":{"type":"setSpeed","speed":2}}\n';
		expect(parseCommandLog(text)).toEqual([
			{ tick: 0, seq: 0, command: { type: 'pause' } },
			{ tick: 4, seq: 1, command: { type: 'setSpeed', speed: 2 } }
		]);
	});

	it('names the first bad line', () => {
		expect(() => parseCommandLog('{"tick":0,"seq":0,"command":{"type":"pause"}}\nnope')).toThrow(/line 2 is not JSON/);
		expect(() => parseCommandLog('{"tick":0,"seq":0,"command":{"type":"boom"}}')).toThrow(/line 1 is not a/);
		expect(() => parseCommandLog('null')).toThrow(/line 1 is not a/);
		expect(() => parseCommandLog('42')).toThrow(/line 1 is not a/);
	});
});

describe('run', () => {
	it('rejects a tick count that is not a non-negative safe integer', () => {
		for (const ticks of [-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
			expect(() => run({ preset: 'small', seed: 1, ticks }), String(ticks)).toThrow(RangeError);
		}
	});

	it('summarises the run', () => {
		const summary = run({ preset: 'small', seed: 3, ticks: 50 });
		expect(summary).toMatchObject({ preset: 'small', seed: 3, ticks: 50, simSeconds: 5, commands: 0 });
		// SimStarted, then robots heading off to park.
		expect(summary.events).toBeGreaterThan(1);
		expect(summary.entities.robot).toBe(10);
		expect(summary.stateHash).toMatch(/^[0-9a-f]{14}$/);
		expect(summary.metrics).toMatchObject({ simHours: 0.001, ordersShipped: 0, cycleMinutes: null, faultMttrMinutes: null });
	});

	it('applies --robots and --orders-per-hour', () => {
		const summary = run({ preset: 'small', seed: 3, ticks: 10, settings: { robots: 4, ordersPerHour: 0 } });
		expect(summary.entities.robot).toBe(4);
		expect(summary.metrics.ordersCreated).toBe(0);
	});

	it('replays a command log, including commands at the final tick', () => {
		const summary = run({ preset: 'small', seed: 3, ticks: 10 }, [
			{ tick: 2, seq: 0, command: { type: 'setSpeed', speed: 2 } },
			{ tick: 10, seq: 1, command: { type: 'pause' } }
		]);
		expect(summary).toMatchObject({ ticks: 10, commands: 2, replaySupplied: 2, replayRemaining: 0 });
	});

	it('reports a partial replay', () => {
		const summary = run({ preset: 'small', seed: 3, ticks: 10 }, [{ tick: 50, seq: 0, command: { type: 'pause' } }]);
		expect(summary).toMatchObject({ commands: 0, replaySupplied: 1, replayRemaining: 1 });
	});
});

describe('scenario files', () => {
	it('takes --scenario instead of the flags a scenario sets', () => {
		expect(parseArgs(['--scenario', 'peak.json', '--hours', '1'])).toEqual({
			preset: 'small',
			seed: 1,
			ticks: 36_000,
			hours: 1,
			duration: 'hours',
			scenario: 'peak.json'
		});
		for (const flag of ['--preset', '--seed', '--robots', '--orders-per-hour']) {
			const value = flag === '--preset' ? 'large' : '3';
			expect(() => parseArgs(['--scenario', 'peak.json', flag, value])).toThrow(new RegExp(`drop ${flag}`));
		}
		expect(() => parseArgs(['--scenario', ' '])).toThrow(/needs a file path/);
	});

	it("counts --hours in the scenario's own tick length", () => {
		const scenario = { ...presetScenario('small'), tickMs: 200 };
		const summary = run(parseArgs(['--scenario', 'slow.json', '--hours', '0.01']), [], scenario);
		expect(summary.ticks).toBe(180);
		expect(summary.simSeconds).toBe(36);
		// --ticks stays a tick count, whatever the tick length.
		expect(run(parseArgs(['--scenario', 'slow.json', '--ticks', '50']), [], scenario).ticks).toBe(50);
	});

	it('runs a scenario file exactly as the same flags', () => {
		const opts = parseArgs(['--preset', 'small', '--seed', '42', '--robots', '6', '--ticks', '300']);
		const file = JSON.stringify(scenarioFromFlags(opts));
		const fromFile = run({ ...opts, preset: 'large', seed: 0 }, [], readScenario(file));
		expect(fromFile.stateHash).toBe(run(opts).stateHash);
		expect(fromFile.seed).toBe(42);
		expect(fromFile.preset).toBe('small');
	});

	it('names the scenario and a floor of its own', () => {
		const floor = { ...presetScenario('small').floor, width: 30 };
		delete floor.preset;
		const summary = run({ preset: 'small', seed: 1, ticks: 1 }, [], { ...presetScenario('small'), name: 'Wide', floor });
		expect(summary.preset).toBe('custom');
		expect(summary.scenario).toBe('Wide');
	});

	it('refuses a bad file, listing every problem by field', () => {
		expect(() => readScenario('{"format":"manufact-scenario","version":1,"seed":1.5}', 'bad.json')).toThrow(
			/bad\.json is not a valid scenario:\n {2}seed: must be a whole number\n/
		);
		expect(() => readScenario('nope')).toThrow(/not JSON/);
	});
});

describe('inputPath', () => {
	it('takes a relative path from where pnpm was started, not from tools/headless', () => {
		expect(inputPath('my-replay.json', '/repo', '/repo/tools/headless')).toBe('/repo/my-replay.json');
		expect(inputPath('my-replay.json', undefined, '/work')).toBe('/work/my-replay.json');
		expect(inputPath('/abs/r.json', '/repo', '/repo/tools/headless')).toBe('/abs/r.json');
	});
});
