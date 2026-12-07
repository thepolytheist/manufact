import { presetScenario, SCENARIO_PRESETS } from '@manufact/protocol';
import { ENGINE_VERSION } from '@manufact/sim-core';
import { describe, expect, it } from 'vitest';
import { exportFileName, readFileText, readReplayFile, readScenarioFile, scenarioFile, scenarioFileName, startImport } from './files';

describe('scenario files', () => {
	it('names the file after the scenario and its seed', () => {
		const faults = SCENARIO_PRESETS.find((p) => p.id === 'faults')?.scenario;
		expect(faults && scenarioFileName(faults)).toBe('manufact-faults-on-seed42.json');
		expect(scenarioFileName({ ...presetScenario('medium'), seed: -3 })).toBe('manufact-medium-seed-3.json');
		const { preset: _, ...floor } = presetScenario('small').floor;
		expect(scenarioFileName({ ...presetScenario('small'), floor, name: '!!' })).toBe('manufact-scenario-seed42.json');
	});

	it('reads back what it writes, stamped with this engine', () => {
		const scenario = { ...presetScenario('small'), settings: { ordersPerHour: 90 } };
		const { text } = scenarioFile(scenario);
		expect(JSON.parse(text).engine).toBe(ENGINE_VERSION);
		expect(readScenarioFile(text, 'a.json')).toEqual({ ok: true, scenario: { ...scenario, engine: ENGINE_VERSION }, notice: null });
	});

	it('loads a file from another engine version, with a notice', () => {
		const text = JSON.stringify({ ...presetScenario('small'), engine: '0.1.0' });
		const read = readScenarioFile(text, 'old.json');
		expect(read.ok && read.notice).toMatch(/old\.json was made with engine 0\.1\.0; this is .*results may differ/);
	});

	it('refuses a bad file, listing its problems', () => {
		const read = readScenarioFile(JSON.stringify({ ...presetScenario('small'), settings: { robots: 0, chargeTarget: 2 } }), 'bad.json');
		expect(read).toEqual({
			ok: false,
			message: expect.stringMatching(/^Can't import bad\.json: settings\.robots: .*; settings\.chargeTarget: /)
		});
	});
});

describe('replay files', () => {
	it('are named after the scenario, like the CSV exports', () => {
		const small = { ...presetScenario('small'), seed: 5 };
		expect(exportFileName(small, 'replay')).toBe('manufact-small-seed5-replay.json');
		expect(exportFileName(small, 'orders')).toBe('manufact-small-seed5-orders.csv');
	});

	it("refuses another engine's replay, naming the file", () => {
		const replay = {
			format: 'manufact-replay',
			version: 1,
			engine: '0.0.1',
			scenario: presetScenario('small'),
			commands: [],
			endTick: 0,
			checkpoints: [{ tick: 0, hash: '0' }]
		};
		expect(readReplayFile(JSON.stringify(replay), 'old.json')).toEqual({
			ok: false,
			message: `Can't import old.json: made with engine 0.0.1; this is ${ENGINE_VERSION}; replays only reproduce on the same engine`
		});
		const read = readReplayFile(JSON.stringify({ ...replay, engine: ENGINE_VERSION }), 'new.json');
		expect(read.ok).toBe(true);
	});
});

describe('readFileText', () => {
	it("reads a file's text, and names the file when it can't", async () => {
		expect(await readFileText({ name: 'a.json', text: async () => '{}' })).toEqual({ ok: true, text: '{}' });
		const gone = { name: 'gone.json', text: () => Promise.reject(new Error('the file was removed')) };
		expect(await readFileText(gone)).toEqual({ ok: false, message: "Can't read gone.json: the file was removed" });
	});
});

describe('startImport', () => {
	it('lets the newest pick win, whichever file finishes reading first', () => {
		const slow = startImport();
		const quick = startImport();
		// The second file was picked later: it is the one to load, and the first is dropped when it arrives.
		expect(quick()).toBe(true);
		expect(slow()).toBe(false);
		expect(startImport()()).toBe(true);
		expect(quick()).toBe(false);
	});
});
