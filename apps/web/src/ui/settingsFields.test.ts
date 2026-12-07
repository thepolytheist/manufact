import { FLOOR_LIMITS, maxStations } from '@manufact/layouts';
import { FLOOR_KEYS, floorKeys, palletPresetScenario, parseScenario, presetScenario } from '@manufact/protocol';
import { FACILITIES, FACILITY_KINDS, PALLET_DEFAULTS, SETTING_KEYS } from '@manufact/sim-core';
import { describe, expect, it } from 'vitest';
import {
	changes,
	FIELDS,
	fieldId,
	fieldsFor,
	fromDisplay,
	needsRestart,
	pickerSlots,
	pickersFrom,
	readField,
	rebase,
	stationLimit,
	toDisplay,
	writeField
} from './settingsFields';

const base = presetScenario('small');
const field = (id: string) => FIELDS.find((f) => fieldId(f.ref) === id) as (typeof FIELDS)[number];

describe('FIELDS', () => {
	it('covers every setting, floor field and run field exactly once', () => {
		const ids = FIELDS.map((f) => fieldId(f.ref));
		expect(new Set(ids).size).toBe(ids.length);
		for (const kind of FACILITY_KINDS) {
			const own = fieldsFor(kind).map((f) => fieldId(f.ref));
			expect(own.sort()).toEqual(
				[
					...FACILITIES[kind].settingKeys.map((k) => `settings.${k}`),
					...floorKeys(kind).map((k) => `floor.${k}`),
					'run.seed',
					'run.speed',
					'run.tickMs'
				].sort()
			);
		}
		expect(fieldsFor('toteG2P').map((f) => fieldId(f.ref))).toEqual(
			expect.arrayContaining([...SETTING_KEYS.map((k) => `settings.${k}`), ...FLOOR_KEYS.map((k) => `floor.${k}`)])
		);
	});

	it('reads and writes a pallet scenario against the pallet floor defaults', () => {
		const pallet = palletPresetScenario('small');
		const robots = { at: 'settings', key: 'robots' } as const;
		expect(readField(pallet, robots)).toBe(PALLET_DEFAULTS.robots);
		expect(readField(pallet, { at: 'floor', key: 'palletizers' })).toBe(3);
		expect(writeField(pallet, robots, PALLET_DEFAULTS.robots)).toEqual(pallet);
		expect(writeField(pallet, robots, 9).settings).toEqual({ robots: 9 });
		expect(changes(pallet, writeField(pallet, robots, 9)).restart.map((f) => f.label)).toEqual(['Robots']);
	});

	it('marks the floor, seed, tick and start-only settings as needing a restart', () => {
		expect(needsRestart({ at: 'settings', key: 'robots' })).toBe(true);
		expect(needsRestart({ at: 'settings', key: 'ordersPerHour' })).toBe(false);
		expect(needsRestart({ at: 'floor', key: 'width' })).toBe(true);
		expect(needsRestart({ at: 'run', key: 'seed' })).toBe(true);
		expect(needsRestart({ at: 'run', key: 'speed' })).toBe(false);
	});
});

describe('display units', () => {
	it('round-trips through the displayed unit without float noise', () => {
		const drain = field('settings.drainPerMeter');
		expect(toDisplay(drain, 0.00008)).toBe(0.008);
		expect(fromDisplay(drain, 0.008)).toBe(0.00008);
		const cutoff = field('settings.cutoffMs');
		expect(toDisplay(cutoff, 14_400_000)).toBe(4);
		expect(fromDisplay(cutoff, 4)).toBe(14_400_000);
	});

	it('keeps exact values for fields with no unit conversion', () => {
		const seed = field('run.seed');
		expect(toDisplay(seed, 1234567890123)).toBe(1234567890123);
		expect(fromDisplay(seed, 1234567890123)).toBe(1234567890123);
	});
});

describe('draft logic', () => {
	it('reads defaults, and leaves a setting out once it is set back to its default', () => {
		expect(readField(base, { at: 'settings', key: 'ordersPerHour' })).toBe(240);
		const changed = writeField(base, { at: 'settings', key: 'ordersPerHour' }, 90);
		expect(changed.settings).toEqual({ ordersPerHour: 90 });
		expect(writeField(changed, { at: 'settings', key: 'ordersPerHour' }, 240).settings).toEqual({});
	});

	it('splits a draft into what applies now and what needs a restart', () => {
		let draft = writeField(base, { at: 'settings', key: 'ordersPerHour' }, 90);
		draft = writeField(draft, { at: 'run', key: 'speed' }, 4);
		expect(changes(base, draft)).toEqual({ settings: { ordersPerHour: 90 }, speed: 4, restart: [], any: true });
		draft = writeField(draft, { at: 'settings', key: 'robots' }, 5);
		expect(changes(base, draft).restart.map((f) => f.label)).toEqual(['Robots']);
		expect(changes(base, base).any).toBe(false);
	});

	it('keeps the user’s edits when the run changes under the panel', () => {
		const draft = writeField(base, { at: 'settings', key: 'robots' }, 5);
		const after = writeField(base, { at: 'settings', key: 'ordersPerHour' }, 90);
		expect(rebase(base, draft, after).settings).toEqual({ robots: 5, ordersPerHour: 90 });
	});

	it('carries over only the fields the new run’s floor has', () => {
		const draft = writeField(base, { at: 'floor', key: 'stations' }, 3);
		const pallet = palletPresetScenario('small');
		const next = rebase(base, draft, pallet);
		expect('stations' in next.floor).toBe(false);
		expect(parseScenario(next).ok).toBe(true);
	});

	it('maps per-station pickers to and from the settings list', () => {
		expect(pickerSlots(['arm'], 3, 8)).toEqual(['arm', '', '']);
		expect(pickersFrom(['', 'arm', ''], 'human')).toEqual(['human', 'arm']);
		expect(pickersFrom(['', ''], 'human')).toEqual([]);
	});

	it('gives no picker slots for a station count the floor cannot take', () => {
		expect(pickerSlots([], 4294967296, 8)).toEqual([]);
		expect(pickerSlots([], 9, 8)).toEqual([]);
		expect(pickerSlots([], 0, 8)).toEqual([]);
		expect(pickerSlots([], 2.5, 8)).toEqual([]);
		expect(stationLimit(24)).toBe(maxStations(24));
		expect(stationLimit(1e9)).toBe(maxStations(FLOOR_LIMITS.maxCells));
	});
});
