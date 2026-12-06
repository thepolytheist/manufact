import { describe, expect, it } from 'vitest';
import {
	crossSettingProblem,
	DEFAULT_SETTINGS,
	RUNTIME_RANGES,
	SETTING_KEYS,
	START_SETTINGS,
	settingProblem,
	startSettingProblem,
	validateSettings
} from './settings';

describe('settingProblem', () => {
	it('knows every setting: start-only ones by their own rule, the rest as runtime settings', () => {
		for (const key of SETTING_KEYS) expect(settingProblem(key, DEFAULT_SETTINGS[key])).toBeNull();
		expect(SETTING_KEYS.filter((k) => (START_SETTINGS as readonly string[]).includes(k)).sort()).toEqual([...START_SETTINGS].sort());
		expect(Object.keys(RUNTIME_RANGES).every((k) => SETTING_KEYS.includes(k as never))).toBe(true);
	});

	it('checks start-only settings against their ranges', () => {
		expect(startSettingProblem('robots', 0)).toBe('must be a whole number in [1, 10000]');
		expect(startSettingProblem('robots', 2.5)).toBe('must be a whole number in [1, 10000]');
		expect(startSettingProblem('binFill', 0.5)).toBeNull();
		expect(startSettingProblem('binFill', 1.5)).toBe('must be a number in [0, 1]');
		expect(startSettingProblem('ordersPerHour', 1)).toBe('is not a start setting');
	});
});

describe('crossSettingProblem', () => {
	it('names the setting at fault', () => {
		expect(crossSettingProblem({ ...DEFAULT_SETTINGS, chargeTarget: 0.2 })?.key).toBe('chargeTarget');
		expect(crossSettingProblem({ ...DEFAULT_SETTINGS, ordersPerHour: 40_000 }, 100)?.key).toBe('ordersPerHour');
		expect(crossSettingProblem({ ...DEFAULT_SETTINGS, ordersPerHour: 40_000 })).toBeNull();
		expect(() => validateSettings({ ...DEFAULT_SETTINGS, packers: 0 })).toThrow(/packers must be a whole number/);
	});
});
